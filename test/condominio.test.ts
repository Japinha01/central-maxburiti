import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Liga o modo condomínio antes de carregar o config (o vitest.config.ts usa PERFIL=crm para o resto).
vi.hoisted(() => {
  process.env.PERFIL = 'condominio';
});

import { pool, query, one } from '../src/db.js';
import { migrate } from '../src/scripts/migrate.js';
import { buildServer } from '../src/server.js';
import { CSS } from '../src/painel/static.js';

const app = buildServer({ forward: { fetchImpl: (async () => new Response('ok')) as unknown as typeof fetch, retryDelaysMs: [] } });
const headers: Record<string, string> = { cookie: '', 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:80' };
const get = (url: string) => app.inject({ url, headers: { cookie: headers.cookie } });

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate();
  await app.ready();
  const res = await app.inject({ method: 'POST', url: '/entrar', headers, payload: 'usuario=admin&senha=teste' });
  headers.cookie = String(res.headers['set-cookie'] ?? '').split(';')[0];
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

describe('modo condomínio', () => {
  it('menu só com o que o condomínio usa, marca e cores do Max', async () => {
    const res = await get('/painel/inicio');
    expect(res.statusCode).toBe(200);
    const side = res.body.slice(res.body.indexOf('<nav class="nav">'), res.body.indexOf('</nav>'));
    const itens = [...side.matchAll(/<span class="nm">([^<]+)<\/span>/g)].map((m) => m[1]);
    expect(itens).toEqual(['Início', 'Conversas', 'Chamados', 'Avisos', 'Moradores', 'Assistente', 'Equipe', 'Minha conta']);
    expect(res.body).toContain('Central Max Buriti');
    expect(res.body).toContain('Residencial Max Buriti');
    expect(res.body).toContain('Chamados abertos');
    for (const palavra of ['Funil', 'No funil', 'Projetos', 'Leads novos', 'JapaX CRM', 'R$']) expect(res.body).not.toContain(palavra);
    expect(CSS).toContain('#1d7a3e');
  });

  it('funil e projetos levam para Chamados', async () => {
    const res = await get('/painel/funil');
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/painel/chamados');
    expect((await get('/painel/projetos/1')).headers.location).toBe('/painel/chamados');
  });

  it('Chamados mostra o quadro por status', async () => {
    let res = await get('/painel/chamados');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Nenhum chamado ainda');
    const u = await one<{ id: number }>("INSERT INTO unidades (torre, numero, vaga) VALUES ('A', '302', '42') RETURNING id");
    await query("INSERT INTO chamados (protocolo, unidade_id, categoria, local, urgencia, status) VALUES ('2612051200', $1, 'Elevador', 'Torre A', 'alta', 'andamento')", [u!.id]);
    res = await get('/painel/chamados');
    for (const t of ['Aberto', 'Em andamento', 'Com a construtora', 'Concluído', 'Elevador', 'Apto A 302', 'Protocolo 2612051200']) expect(res.body).toContain(t);
    expect((await get('/painel/inicio')).body).toMatch(/Em andamento<\/div><div class="v">1</);
  });

  it('Moradores lista unidades, vagas e quem fala pelo WhatsApp', async () => {
    const u = await one<{ id: number }>("SELECT id FROM unidades WHERE torre = 'A' AND numero = '302'");
    const l = await one<{ id: number }>("INSERT INTO leads (wa_id, nome, unidade_id, vinculo) VALUES ('5562911112222', 'Maria Souza', $1, 'proprietario') RETURNING id", [u!.id]);
    let res = await get('/painel/moradores');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Maria Souza');
    expect(res.body).toContain(`/painel/conversas?lead=${l!.id}`);
    res = await get('/painel/moradores?q=302');
    expect(res.body).toContain('Maria Souza');
    res = await get('/painel/moradores?q=zzz');
    expect(res.body).toContain('Nada encontrado');
  });

  it('conversa sem palavras de vendas e ficha sem apagar campos escondidos', async () => {
    const l = await one<{ id: number }>("SELECT id FROM leads WHERE wa_id = '5562911112222'");
    await query("UPDATE leads SET empresa = 'Antiga', valor_centavos = 500 WHERE id = $1", [l!.id]);
    const res = await get(`/painel/conversas?lead=${l!.id}`);
    expect(res.body).toContain('Dados do morador');
    expect(res.body).toContain('Apto A 302');
    for (const palavra of ['Não é lead', 'Projeto e etapa', 'Valor estimado', 'Todos os projetos', 'transmissões']) expect(res.body).not.toContain(palavra);
    const post = await app.inject({ method: 'POST', url: `/painel/leads/${l!.id}/ficha`, headers, payload: 'nome=Maria+S.&email=&etiquetas=&observacoes=' });
    expect(post.statusCode).toBe(303);
    expect(await one('SELECT nome, empresa, valor_centavos FROM leads WHERE id = $1', [l!.id])).toEqual({ nome: 'Maria S.', empresa: 'Antiga', valor_centavos: 500 });
  });

  it('Avisos, Assistente e Equipe com nomes do condomínio; menu do Typebot não é sobrescrito', async () => {
    let res = await get('/painel/transmissoes');
    expect(res.body).toContain('<title>Avisos · Central Max Buriti</title>');
    res = await get('/painel/bot');
    expect(res.body).toContain('Menu do WhatsApp');
    expect(res.body).not.toContain('Salvar e publicar no Typebot');
    const post = await app.inject({ method: 'POST', url: '/painel/bot', headers, payload: 'acao=publicar&boasVindas=oi&textoMenu=menu&mensagemFinal=tchau&n=0' });
    expect(decodeURIComponent(String(post.headers.location))).toContain('editado no Typebot');
    res = await get('/painel/configuracoes?aba=usuarios');
    expect(res.body).toContain('<title>Equipe · Central Max Buriti</title>');
    res = await get('/painel/configuracoes');
    expect(res.body).toContain('<title>Minha conta · Central Max Buriti</title>');
    expect(res.body).not.toContain('Projetos e etapas');
  });
});

// ---- Etapa 2: planilha de vagas e morador ↔ apartamento ----
import { deflateRawSync, crc32 } from 'node:zlib';
import { lerCsv, lerPlanilha } from '../src/crm/planilha.js';
import { lerUnidade } from '../src/crm/unidades.js';

/** Monta um .xlsx mínimo (ZIP com o XML da primeira aba e strings compartilhadas). */
function xlsx(linhas: (string | number)[][]): Buffer {
  const strings: string[] = [];
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const col = (i: number) => String.fromCharCode(65 + i);
  const rows = linhas
    .map((l, r) => `<row r="${r + 1}">${l.map((v, c) => {
      if (typeof v === 'number') return `<c r="${col(c)}${r + 1}"><v>${v}</v></c>`;
      strings.push(v);
      return `<c r="${col(c)}${r + 1}" t="s"><v>${strings.length - 1}</v></c>`;
    }).join('')}</row>`)
    .join('');
  const files: [string, string][] = [
    ['xl/workbook.xml', '<workbook xmlns:r="x"><sheets><sheet name="Vagas" sheetId="1" r:id="rId1"/></sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/></Relationships>'],
    ['xl/sharedStrings.xml', `<sst>${strings.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`],
    ['xl/worksheets/sheet1.xml', `<worksheet><sheetData>${rows}</sheetData></worksheet>`],
  ];
  const locais: Buffer[] = [];
  const central: Buffer[] = [];
  let off = 0;
  for (const [nome, xml] of files) {
    const raw = Buffer.from(xml);
    const comp = deflateRawSync(raw);
    const n = Buffer.from(nome);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8);
    h.writeUInt32LE(crc32(raw), 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10);
    c.writeUInt32LE(crc32(raw), 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
    locais.push(h, n, comp);
    central.push(c, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0); fim.writeUInt16LE(files.length, 8); fim.writeUInt16LE(files.length, 10); fim.writeUInt32LE(cd.length, 12); fim.writeUInt32LE(off, 16);
  return Buffer.concat([...locais, cd, fim]);
}

function multipart(nome: string, data: Buffer) {
  const b = '----teste' + Date.now();
  const payload = Buffer.concat([
    Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="planilha"; filename="${nome}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
    data,
    Buffer.from(`\r\n--${b}--\r\n`),
  ]);
  return { headers: { cookie: headers.cookie, origin: headers.origin, 'content-type': `multipart/form-data; boundary=${b}` }, payload };
}
const importar = (nome: string, data: Buffer) => app.inject({ method: 'POST', url: '/painel/moradores/importar', ...multipart(nome, data) });
const msg = (res: { headers: Record<string, unknown> }) => decodeURIComponent(String(res.headers.location));

describe('planilha de vagas e moradores', () => {
  it('entende o apartamento escrito de vários jeitos', () => {
    expect(lerUnidade('A 302')).toEqual({ torre: 'A', numero: '302' });
    expect(lerUnidade('B-1203')).toEqual({ torre: 'B', numero: '1203' });
    expect(lerUnidade('Torre A apto 0804')).toEqual({ torre: 'A', numero: '804' });
    expect(lerUnidade('302b')).toEqual({ torre: 'B', numero: '302' });
    expect(lerUnidade('302', 'Torre B')).toEqual({ torre: 'B', numero: '302' });
    expect(lerUnidade('Apto 302')).toBeNull();
    expect(lerUnidade('A')).toBeNull();
  });

  it('lê CSV do Excel (ponto e vírgula, aspas, BOM)', () => {
    expect(lerCsv('﻿Torre;Apto;Obs\r\nA;302;"tem ""duas"" vagas; ok"\r\n\r\n')).toEqual([['Torre', 'Apto', 'Obs'], ['A', '302', 'tem "duas" vagas; ok']]);
    expect(lerCsv('apto,vaga\nA 101,7\n')).toEqual([['apto', 'vaga'], ['A 101', '7']]);
    expect(() => lerPlanilha(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0]), 'vagas.xls')).toThrow(/xlsx ou .csv/);
  });

  it('importa o quadro de vagas em .xlsx, com vaga dupla e sem apagar o que não está na planilha', async () => {
    await query("INSERT INTO unidades (torre, numero, vaga) VALUES ('B', '1208', '300') ON CONFLICT DO NOTHING");
    const planilha = xlsx([
      ['Quadro de vagas Max Buriti'],
      ['Torre', 'Unidade', 'Nº Vaga', 'Pavimento', 'Tipo', 'Área (m²)'],
      ['A', 302, 42, 'SS1', 'coberta', 11.52],
      ['A', '804', '93', 'Térreo', 'Coberta', '11,52'],
      ['B', '101', '169', 'PG1', 'semidescoberta', '11,05'],
      ['B', '101', '169A', 'PG1', 'semidescoberta', '11,05'],
      ['', 'sala', '1', '', '', ''],
    ]);
    const res = await importar('vagas.xlsx', planilha);
    expect(res.statusCode).toBe(303);
    expect(msg(res)).toContain('3 apartamento(s) importado(s), 2 novo(s)');
    expect(msg(res)).toContain('linha 7: apartamento "sala" não reconhecido');
    expect(await one("SELECT vaga, vaga_pavimento, vaga_tipo, vaga_area::float AS area FROM unidades WHERE torre = 'A' AND numero = '302'")).toEqual({ vaga: '42', vaga_pavimento: 'SS1', vaga_tipo: 'Coberta', area: 11.52 });
    expect(await one("SELECT vaga, vaga_area::float AS area FROM unidades WHERE torre = 'B' AND numero = '101'")).toEqual({ vaga: '169 + 169A', area: 22.1 });
    expect((await one<{ vaga: string }>("SELECT vaga FROM unidades WHERE torre = 'B' AND numero = '1208'"))!.vaga).toBe('300');
    const pag = await get('/painel/moradores');
    for (const t of ['169 + 169A', 'Semidescoberta', 'Importar planilha de vagas']) expect(pag.body).toContain(t);
  });

  it('CSV com telefone liga o morador ao apartamento; coluna que falta não apaga a vaga', async () => {
    const csv = 'Apto;Nome;Telefone;Vínculo\nA-302;João Lima;(62) 98888-7777;Inquilino\nA 804;Ana;123;Proprietária\n';
    const res = await importar('moradores.csv', Buffer.from(csv));
    expect(msg(res)).toContain('2 apartamento(s) importado(s) · 1 morador(es) ligado(s)');
    expect(msg(res)).toContain('telefone "123" inválido');
    const joao = await one<{ id: number; nome: string; vinculo: string; vaga: string }>(
      "SELECT l.id, l.nome, l.vinculo, u.vaga FROM leads l JOIN unidades u ON u.id = l.unidade_id WHERE l.wa_id = '5562988887777'",
    );
    expect(joao).toMatchObject({ nome: 'João Lima', vinculo: 'inquilino', vaga: '42' });
    expect((await one<{ texto: string }>('SELECT texto FROM atividades WHERE lead_id = $1 ORDER BY id DESC LIMIT 1', [joao!.id]))!.texto).toBe('Apartamento: A 302 (Inquilino)');
    expect((await get('/painel/moradores')).body).toMatch(/João Lima<\/a> <small class="muted">Inquilino/);
  });

  it('planilha do Apps Script: apartamento "101.0", pavimento e tipo em maiúsculas', async () => {
    const res = await importar('Vagas MB.xlsx', xlsx([['torre', 'apartamento', 'vaga', 'pavimento', 'tipo'], ['B', '1205.0', '163-PCD', 'LAZER', 'SEMI DESCOBERTA'], ['B', 1207, '21/21A', 'SUBSOLO', 'COBERTA']]));
    expect(msg(res)).toContain('2 apartamento(s) importado(s)');
    expect(await one("SELECT vaga, vaga_pavimento, vaga_tipo FROM unidades WHERE torre = 'B' AND numero = '1205'")).toEqual({ vaga: '163-PCD', vaga_pavimento: 'Lazer', vaga_tipo: 'Semidescoberta' });
    expect(await one("SELECT vaga_pavimento FROM unidades WHERE torre = 'B' AND numero = '1207'")).toEqual({ vaga_pavimento: 'Subsolo' });
  });

  it('planilha sem coluna de apartamento dá erro claro', async () => {
    const res = await importar('x.csv', Buffer.from('nome;telefone\nAna;62999998888\n'));
    expect(msg(res)).toContain('Não achei a coluna do apartamento');
  });

  it('liga e desliga o contato pela ficha e pela lista de contatos sem apartamento', async () => {
    const l = await one<{ id: number }>("INSERT INTO leads (wa_id, nome_perfil) VALUES ('5562977776666', 'Pedro') RETURNING id");
    let pag = await get('/painel/moradores');
    expect(pag.body).toContain('Contatos sem apartamento');
    expect(pag.body).toContain(`/painel/leads/${l!.id}/unidade`);
    let res = await app.inject({ method: 'POST', url: `/painel/leads/${l!.id}/unidade`, headers, payload: 'unidade=b+101&vinculo=proprietario&voltar=/painel/moradores' });
    expect(res.headers.location).toMatch(/^\/painel\/moradores\?ok=/);
    expect(msg(res)).toContain('Ligado ao apartamento B 101');
    const conv = await get(`/painel/conversas?lead=${l!.id}`);
    expect(conv.body).toContain('value="B 101"');
    expect(conv.body).toContain('Vaga 169 + 169A');
    res = await app.inject({ method: 'POST', url: `/painel/leads/${l!.id}/unidade`, headers, payload: 'unidade=C+999&vinculo=morador' });
    expect(msg(res)).toContain('não encontrado');
    res = await app.inject({ method: 'POST', url: `/painel/leads/${l!.id}/unidade`, headers, payload: 'unidade=&vinculo=morador' });
    expect(res.headers.location).toMatch(new RegExp(`^/painel/conversas\\?lead=${l!.id}&ok=`));
    expect(await one('SELECT unidade_id, vinculo FROM leads WHERE id = $1', [l!.id])).toEqual({ unidade_id: null, vinculo: null });
  });

  it('cria a lista de apartamentos sem planilha (2 torres × 12 andares × 8)', async () => {
    const res = await app.inject({ method: 'POST', url: '/painel/moradores/gerar', headers, payload: '' });
    expect(res.statusCode).toBe(303);
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM unidades'))!.n).toBe(192);
    expect(await one("SELECT vaga FROM unidades WHERE torre = 'A' AND numero = '302'")).toEqual({ vaga: '42' });
    expect(await one("SELECT count(*)::int AS n FROM unidades WHERE numero IN ('101', '1208', '1201', '108')")).toEqual({ n: 8 });
  });
});
