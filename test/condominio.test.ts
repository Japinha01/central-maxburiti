import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// Liga o modo condomínio antes de carregar o config (o vitest.config.ts usa PERFIL=crm para o resto).
vi.hoisted(() => {
  process.env.PERFIL = 'condominio';
  process.env.WA_FLOW_CHAMADO_ID = '1234567890';
  process.env.WA_FLOW_VAGA_ID = '2222222222';
  process.env.WA_FLOW_CADASTRO_ID = '3333333333';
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

// ---- Etapa 3: chamados ----
import { processWebhook } from '../src/server.js';
import { lerChamado, lerOpcao, protocoloDe, textoAviso } from '../src/crm/chamados.js';

const flowFetch = (async () => new Response('ok')) as unknown as typeof fetch;
let typebotChamadas = 0;
const typebotFetch = (async () => {
  typebotChamadas++;
  return new Response(JSON.stringify({ sessionId: 's1', messages: [{ type: 'text', content: { richText: [{ type: 'p', children: [{ text: 'Toque em Abrir formulário acima.' }] }] } }], input: { type: 'choice input', items: [{ content: 'Voltar ao Menu' }] } }), { status: 200 });
}) as unknown as typeof fetch;

async function receber(from: string, message: Record<string, unknown>) {
  const body = { entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'Carla' } }], messages: [{ id: `wamid.${Math.random().toString(36).slice(2)}`, from, timestamp: String(Math.floor(Date.now() / 1000)), ...message }] } }] }] };
  const ev = await one<{ id: number }>('INSERT INTO eventos_webhook (payload) VALUES ($1) RETURNING id', [JSON.stringify(body)]);
  await processWebhook(ev!.id, body, Buffer.from(JSON.stringify(body)), undefined, { fetchImpl: flowFetch, retryDelaysMs: [] }, typebotFetch);
}
const formulario = (dados: Record<string, unknown>) => ({
  type: 'interactive',
  interactive: { type: 'nfm_reply', nfm_reply: { name: 'flow', body: 'Sent', response_json: JSON.stringify(dados) } },
});
const saidas = (wa: string) =>
  query<{ texto: string; tipo: string; direcao: string }>("SELECT m.texto, m.tipo, m.direcao FROM mensagens m JOIN leads l ON l.id = m.lead_id WHERE l.wa_id = $1 AND m.direcao <> 'entrada' ORDER BY m.id", [wa]);

describe('chamados', () => {
  it('entende as opções do formulário e gera o protocolo no horário de Brasília', () => {
    expect(lerOpcao('2_Hidraulica', ['Elétrica', 'Hidráulica'])).toBe('Hidráulica');
    expect(lerOpcao('portao_portaria', ['Portão/portaria'])).toBe('Portão/portaria');
    expect(lerOpcao('minha_unidade')).toBe('Minha unidade');
    expect(protocoloDe(new Date('2026-12-05T13:07:00Z'))).toBe('2612051007');
    const c = lerChamado({ token: 'chamado', dados: { categoria: 'Infiltração', local: 'Minha unidade', unidade: 'B 101', descricao: 'Mancha no teto', urgencia: '3_Alta', nome: 'Carla' } });
    expect(c).toMatchObject({ categoria: 'Infiltração', area: 'unidade', urgencia: 'alta', unidade: 'B 101' });
    expect(textoAviso({ protocolo: '1', categoria: 'Elevador' }, 'concluido')).toContain('foi concluído');
  });

  it('formulário do WhatsApp vira chamado, com confirmação ao morador e sem passar pelo bot', async () => {
    typebotChamadas = 0;
    await receber('5562955554444', formulario({ flow_token: 'unused', categoria: '0_Eletrica', local: 'Hall da Torre A', unidade: 'A 302', descricao: 'Lâmpada queimada', urgencia: 'media', nome: 'Carla Dias' }));
    const c = await one<{ id: number; protocolo: string; categoria: string; area: string; status: string; apto: string; origem: string }>(
      "SELECT c.id, c.protocolo, c.categoria, c.area, c.status, u.torre || ' ' || u.numero AS apto, c.origem FROM chamados c JOIN leads l ON l.id = c.lead_id LEFT JOIN unidades u ON u.id = c.unidade_id WHERE l.wa_id = '5562955554444'",
    );
    expect(c).toMatchObject({ categoria: 'Elétrica', area: 'comum', status: 'aberto', apto: 'A 302', origem: 'whatsapp' });
    expect(c!.protocolo).toMatch(/^\d{10}(-\d+)?$/);
    const entrada = await one<{ texto: string }>("SELECT m.texto FROM mensagens m JOIN leads l ON l.id = m.lead_id WHERE l.wa_id = '5562955554444' AND m.direcao = 'entrada'");
    expect(entrada!.texto).toContain('📝 Chamado: Elétrica · Hall da Torre A');
    const out = await saidas('5562955554444');
    expect(out).toHaveLength(1);
    expect(out[0].texto).toContain(`*Protocolo:* ${c!.protocolo}`);
    expect(out[0].texto).not.toContain('vegatrinus');
    expect(typebotChamadas).toBe(0);
    expect((await one('SELECT tipo, texto FROM chamado_eventos WHERE chamado_id = $1', [c!.id]))).toEqual({ tipo: 'aberto', texto: 'Aberto pelo morador no WhatsApp' });
    const quadro = await get('/painel/chamados');
    expect(quadro.body).toContain(`/painel/chamados/${c!.id}`);
  });

  it('chamado dentro do apartamento manda o portal da construtora; formulário de vaga não vira chamado', async () => {
    await receber('5562933332222', formulario({ categoria: 'Infiltração', local: 'Minha unidade', descricao: 'Mancha', urgencia: 'alta' }));
    expect((await saidas('5562933332222'))[0].texto).toContain('https://vegatrinus.cvcrm.com.br/cliente/');
    expect(await one("SELECT area, urgencia FROM chamados WHERE descricao = 'Mancha'")).toEqual({ area: 'unidade', urgencia: 'alta' });
    const antes = (await one<{ n: number }>('SELECT count(*)::int AS n FROM chamados'))!.n;
    typebotChamadas = 0;
    await receber('5562933332222', formulario({ flow_token: 'vaga-5562933332222', torre: 'A', apto: '302' }));
    expect((await one<{ n: number }>('SELECT count(*)::int AS n FROM chamados'))!.n).toBe(antes);
    expect(typebotChamadas).toBe(0);
  });

  it('botão "Abrir Chamado" manda o formulário antes da resposta do bot', async () => {
    typebotChamadas = 0;
    await receber('5562922221111', { type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: 'op0', title: 'Abrir Chamado' } } });
    await vi.waitFor(async () => expect((await saidas('5562922221111')).length).toBe(2));
    const out = await saidas('5562922221111');
    expect(out[0]).toMatchObject({ tipo: 'interactive', direcao: 'automacao' });
    expect(out[0].texto).toContain('[formulário: Abrir formulário]');
    expect(out[1].texto).toContain('Toque em Abrir formulário');
    expect(typebotChamadas).toBe(1);
  });

  it('fotos mandadas na conversa depois de abrir o chamado aparecem no chamado', async () => {
    const c = await one<{ id: number }>("SELECT c.id FROM chamados c JOIN leads l ON l.id = c.lead_id WHERE l.wa_id = '5562955554444'");
    await receber('5562955554444', { type: 'image', image: { id: 'MIDIA-FOTO-1', mime_type: 'image/jpeg' } });
    const m = await one<{ id: number }>("SELECT m.id FROM mensagens m WHERE m.midia_id = 'MIDIA-FOTO-1'");
    const pag = await get(`/painel/chamados/${c!.id}`);
    expect(pag.body).toContain('Fotos do morador');
    expect(pag.body).toContain(`/painel/midia/${m!.id}`);
  });

  it('detalhe: muda a situação avisando o morador, por texto na janela e por template fora dela', async () => {
    const c = await one<{ id: number; protocolo: string; lead_id: number }>("SELECT c.id, c.protocolo, c.lead_id FROM chamados c JOIN leads l ON l.id = c.lead_id WHERE l.wa_id = '5562955554444'");
    let pag = await get(`/painel/chamados/${c!.id}`);
    expect(pag.statusCode).toBe(200);
    for (const t of ['Elétrica', 'Carla Dias', 'A 302', 'Hall da Torre A', 'Lâmpada queimada', 'Aberto pelo morador no WhatsApp', 'Avisar o morador no WhatsApp']) expect(pag.body).toContain(t);
    expect(pag.body).not.toContain('Enviar para a construtora');

    let res = await app.inject({ method: 'POST', url: `/painel/chamados/${c!.id}/status`, headers, payload: 'status=andamento&avisar=1&recado=O+eletricista+vem+amanh%C3%A3' });
    expect(msg(res)).toContain('Agora: Em andamento. Morador avisado no WhatsApp.');
    let out = await saidas('5562955554444');
    expect(out.at(-1)).toMatchObject({ tipo: 'text', direcao: 'saida' });
    expect(out.at(-1)!.texto).toBe(`Seu chamado *${c!.protocolo}* (Elétrica) está em andamento: a equipe já está cuidando.\n\nO eletricista vem amanhã`);
    expect(await one('SELECT tipo, texto, avisou_morador FROM chamado_eventos WHERE chamado_id = $1 ORDER BY id DESC LIMIT 1', [c!.id])).toEqual({
      tipo: 'status', texto: 'Aberto → Em andamento · Recado: O eletricista vem amanhã', avisou_morador: true,
    });

    await query("UPDATE leads SET ultima_entrada_em = now() - interval '3 days' WHERE id = $1", [c!.lead_id]);
    res = await app.inject({ method: 'POST', url: `/painel/chamados/${c!.id}/status`, headers, payload: 'status=concluido&avisar=1' });
    expect(msg(res)).toContain('Morador avisado');
    out = await saidas('5562955554444');
    expect(out.at(-1)!.tipo).toBe('template');
    expect(out.at(-1)!.texto).toContain('[template chamado_atualizado]');
    expect((await one<{ concluido_em: Date | null }>('SELECT concluido_em FROM chamados WHERE id = $1', [c!.id]))!.concluido_em).not.toBeNull();

    res = await app.inject({ method: 'POST', url: `/painel/chamados/${c!.id}/status`, headers, payload: 'status=concluido' });
    expect(msg(res)).toContain('Nada mudou');
    res = await app.inject({ method: 'POST', url: `/painel/chamados/${c!.id}/status`, headers, payload: 'status=andamento' });
    expect(msg(res)).toBe(`/painel/chamados/${c!.id}?ok=Agora: Em andamento.`);
    expect((await one<{ concluido_em: Date | null }>('SELECT concluido_em FROM chamados WHERE id = $1', [c!.id]))!.concluido_em).toBeNull();
    pag = await get(`/painel/chamados/${c!.id}`);
    expect(pag.body).toContain('✓ morador avisado');
  });

  it('responsável, nota interna, construtora e chamado aberto pela equipe', async () => {
    const unid = await one<{ id: number }>("SELECT id FROM chamados WHERE descricao = 'Mancha'");
    let pag = await get(`/painel/chamados/${unid!.id}`);
    expect(pag.body).toContain('Enviar para a construtora');
    let res = await app.inject({ method: 'POST', url: `/painel/chamados/${unid!.id}/status`, headers, payload: 'status=construtora' });
    expect(await one('SELECT status, responsavel_externo FROM chamados WHERE id = $1', [unid!.id])).toEqual({ status: 'construtora', responsavel_externo: 'Construtora' });

    const admin = await one<{ id: number }>("SELECT id FROM usuarios WHERE usuario = 'admin'");
    res = await app.inject({ method: 'POST', url: `/painel/chamados/${unid!.id}/responsavel`, headers, payload: `usuario=${admin!.id}&externo=` });
    expect(msg(res)).toContain('Responsável salvo');
    expect(await one('SELECT responsavel_id, responsavel_externo FROM chamados WHERE id = $1', [unid!.id])).toEqual({ responsavel_id: admin!.id, responsavel_externo: null });
    res = await app.inject({ method: 'POST', url: `/painel/chamados/${unid!.id}/nota`, headers, payload: 'texto=Liguei+para+a+construtora' });
    expect(msg(res)).toContain('Nota salva');
    pag = await get(`/painel/chamados/${unid!.id}`);
    for (const t of ['Liguei para a construtora', 'nota interna', 'Responsável: ']) expect(pag.body).toContain(t);

    const lead = await one<{ id: number }>("SELECT id FROM leads WHERE wa_id = '5562911112222'");
    expect((await get(`/painel/chamados/novo?lead=${lead!.id}`)).body).toContain('value="A 302"');
    res = await app.inject({ method: 'POST', url: '/painel/chamados', headers, payload: `lead=${lead!.id}&categoria=Elevador&local=Elevador+social&unidade=A+302&descricao=Parado+no+5%C2%BA&urgencia=alta` });
    expect(res.headers.location).toMatch(/^\/painel\/chamados\/\d+\?ok=/);
    expect(await one("SELECT origem, urgencia, area, lead_id FROM chamados WHERE descricao = 'Parado no 5º'")).toEqual({ origem: 'painel', urgencia: 'alta', area: 'comum', lead_id: lead!.id });
    const conv = await get(`/painel/conversas?lead=${lead!.id}`);
    expect(conv.body).toContain('<b>Elevador</b> <small class="muted">Aberto');
    expect(conv.body).toContain(`/painel/chamados/novo?lead=${lead!.id}`);
    res = await app.inject({ method: 'POST', url: '/painel/chamados', headers, payload: 'categoria=Elevador&descricao=' });
    expect(msg(res)).toContain('Conte o que aconteceu');
    expect((await get('/painel/chamados/99999')).statusCode).toBe(404);
  });
});

// ---- Etapa 4: vaga pelo WhatsApp e cadastro do morador ----
import { lerCadastro, lerVaga, tipoFormulario } from '../src/crm/moradores.js';

const texto = (body: string) => ({ type: 'text', text: { body } });
const contaTypebot = async (n: number) => vi.waitFor(() => expect(typebotChamadas).toBe(n));

describe('vaga pelo WhatsApp', () => {
  it('separa os formulários e entende torre e apartamento', () => {
    expect(tipoFormulario({ token: 'vaga-5562900000000', dados: { torre: 'A', apto: '302' } })).toBe('vaga');
    expect(tipoFormulario({ token: '', dados: { torre: 'A', apto: '302' } })).toBe('vaga');
    expect(tipoFormulario({ token: 'cadastro-1', dados: { nome: 'x' } })).toBe('cadastro');
    expect(tipoFormulario({ token: '', dados: { categoria: 'Elevador' } })).toBe('chamado');
    expect(lerVaga({ token: 'vaga', dados: { torre: '1_Torre_B', apto: '1203' } })).toEqual({ torre: 'B', numero: '1203' });
    expect(lerVaga({ token: 'vaga', dados: { torre: 'A', apto: 'apto 302' } })).toEqual({ torre: 'A', numero: '302' });
    expect(lerCadastro({ token: 'cadastro', dados: { nome: ' Ana ', torre: 'B', andar: '12', final: '8', vinculo: '1_Inquilino' } })).toEqual({
      nome: 'Ana',
      apto: { torre: 'B', numero: '1208' },
      vinculo: 'inquilino',
    });
  });

  it('responde a vaga do apartamento com o que está em Moradores, sem bot nem cadastro', async () => {
    await query("UPDATE unidades SET vaga = '42', vaga_pavimento = 'Subsolo', vaga_tipo = 'Coberta' WHERE torre = 'A' AND numero = '302'");
    typebotChamadas = 0;
    await receber('5562944443333', formulario({ flow_token: 'vaga-5562944443333', torre: 'A', apto: '302' }));
    let out = await saidas('5562944443333');
    expect(out).toHaveLength(1);
    expect(out[0].texto).toContain('Torre A · Apto 302');
    expect(out[0].texto).toContain('*Vaga:* 42\n*Pavimento:* Subsolo\n*Tipo:* Coberta');
    const entrada = await one<{ texto: string }>("SELECT m.texto FROM mensagens m JOIN leads l ON l.id = m.lead_id WHERE l.wa_id = '5562944443333' AND m.direcao = 'entrada'");
    expect(entrada!.texto).toBe('🚗 Consulta de vaga: Torre A · Apto 302');

    await receber('5562944443333', formulario({ flow_token: 'vaga-5562944443333', torre: 'B', apto: '1305' }));
    out = await saidas('5562944443333');
    expect(out[1].texto).toContain('Não encontrei o apartamento 1305 na Torre B');
    await query("UPDATE unidades SET vaga = NULL WHERE torre = 'B' AND numero = '101'");
    await receber('5562944443333', formulario({ flow_token: 'vaga-5562944443333', torre: 'B', apto: '101' }));
    expect((await saidas('5562944443333'))[2].texto).toContain('ainda não está cadastrada');
    expect(typebotChamadas).toBe(0);
  });

  it('sem apartamento no perfil, botão "Vaga de Garagem" manda o formulário antes da resposta do bot', async () => {
    await query("UPDATE leads SET unidade_id = NULL WHERE wa_id = '5562944443333'");
    typebotChamadas = 0;
    await receber('5562944443333', { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b1', title: 'Vaga de Garagem' } } });
    await contaTypebot(1);
    await vi.waitFor(async () => expect((await saidas('5562944443333')).length).toBe(5));
    const out = (await saidas('5562944443333')).slice(3);
    expect(out[0]).toMatchObject({ tipo: 'interactive', direcao: 'automacao' });
    expect(out[0].texto).toContain('[formulário: Consultar vaga]');
    expect(out.some((o) => o.texto.includes('Fazer cadastro'))).toBe(false);
  });

  it('consulta grava o apartamento (a confirmar) de quem não tem e o botão passa a responder direto', async () => {
    const WA = '5562944442222';
    const tocar = (title: string) => receber(WA, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b1', title } } });
    const perfil = () =>
      one<{ apto: string | null; vinculo: string | null; unidade_confirmada_em: Date | null }>(
        "SELECT u.torre || ' ' || u.numero AS apto, l.vinculo, l.unidade_confirmada_em FROM leads l LEFT JOIN unidades u ON u.id = l.unidade_id WHERE l.wa_id = $1",
        [WA],
      );
    typebotChamadas = 0;
    await receber(WA, formulario({ flow_token: `vaga-${WA}`, torre: 'B', apto: '1305' }));
    expect(await perfil()).toMatchObject({ apto: null });

    await receber(WA, formulario({ flow_token: `vaga-${WA}`, torre: 'A', apto: '302' }));
    expect(await perfil()).toEqual({ apto: 'A 302', vinculo: 'morador', unidade_confirmada_em: null });
    expect((await saidas(WA)).at(-1)!.texto).toContain('Guardei este apartamento no seu cadastro');

    await tocar('Vaga de Garagem');
    let out = await saidas(WA);
    expect(out).toHaveLength(3);
    expect(out[2].texto).toContain('*Vaga:* 42');
    expect(out[2].texto).toContain('[opções: Consultar outro | Corrigir cadastro | Voltar ao menu]');

    // Consultar outro apartamento responde, mas não troca o do perfil.
    await tocar('Consultar outro');
    await receber(WA, formulario({ flow_token: `vaga-${WA}`, torre: 'B', apto: '101' }));
    await tocar('Corrigir cadastro');
    out = await saidas(WA);
    expect(out[3].texto).toContain('[formulário: Consultar vaga]');
    expect(out[4].texto).toContain('Torre B · Apto 101');
    expect(out[4].texto).not.toContain('Guardei');
    expect(out[5].texto).toContain('[formulário: Corrigir cadastro]');
    expect(await perfil()).toMatchObject({ apto: 'A 302' });
    expect(typebotChamadas).toBe(0);
  });
});

describe('cadastro do morador', () => {
  const WA = '5562977776666';
  const pedidos = async () => (await saidas(WA)).filter((o) => /\[formulário: (Fazer|Corrigir) cadastro\]/.test(o.texto));

  it('primeira conversa: cadastro antes do menu, uma vez só, e lembrete depois de 7 dias (no máximo 3)', async () => {
    typebotChamadas = 0;
    await receber(WA, texto('Oi'));
    await contaTypebot(1);
    await vi.waitFor(async () => expect((await saidas(WA)).length).toBe(2));
    let out = await saidas(WA);
    expect(out[0]).toMatchObject({ tipo: 'interactive', direcao: 'automacao' });
    expect(out[0].texto).toContain('cadastro rápido');
    expect(out[0].texto).toContain('o menu vem logo abaixo');
    expect(out[1].texto).toContain('Toque em Abrir formulário');

    await receber(WA, texto('Boa tarde'));
    await contaTypebot(2);
    expect(await pedidos()).toHaveLength(1);

    await query("UPDATE leads SET cadastro_pedido_em = now() - interval '8 days' WHERE wa_id = $1", [WA]);
    await receber(WA, texto('Olá'));
    await contaTypebot(3);
    out = await pedidos();
    expect(out).toHaveLength(2);
    expect(out[1].texto).toContain('Lembrete');

    await query("UPDATE leads SET cadastro_pedido_em = now() - interval '8 days' WHERE wa_id = $1", [WA]);
    await receber(WA, texto('Olá'));
    await contaTypebot(4);
    await query("UPDATE leads SET cadastro_pedido_em = now() - interval '8 days' WHERE wa_id = $1", [WA]);
    await receber(WA, texto('Olá'));
    await contaTypebot(5);
    expect(await pedidos()).toHaveLength(3);
  });

  it('conversa com dono não recebe cadastro', async () => {
    const admin = await one<{ id: number }>("SELECT id FROM usuarios WHERE usuario = 'admin'");
    await query("INSERT INTO leads (wa_id, responsavel_id) VALUES ('5562966665555', $1)", [admin!.id]);
    await receber('5562966665555', texto('Oi'));
    expect(await saidas('5562966665555')).toHaveLength(0);
  });

  it('formulário de cadastro liga ao apartamento como "a confirmar"; apartamento errado pede para corrigir', async () => {
    typebotChamadas = 0;
    await receber(WA, formulario({ flow_token: `cadastro-${WA}`, nome: 'Carla', torre: 'A', andar: '13', final: '2', vinculo: 'inquilino' }));
    let out = await saidas(WA);
    expect(out.at(-1)!.texto).toContain('Não encontrei o apartamento 1302 na Torre A');
    expect(out.at(-1)!.texto).toContain('[formulário: Corrigir cadastro]');
    expect((await one<{ unidade_id: number | null }>('SELECT unidade_id FROM leads WHERE wa_id = $1', [WA]))!.unidade_id).toBeNull();

    await receber(WA, formulario({ flow_token: `cadastro-${WA}`, nome: 'Carla Dias', torre: 'A', andar: '3', final: '2', vinculo: 'inquilino' }));
    out = await saidas(WA);
    expect(out.at(-1)!.texto).toBe('Obrigado, Carla! Cadastro recebido: Torre A · Apto 302 (Inquilino). A administração vai conferir e confirmar.');
    expect(typebotChamadas).toBe(0);
    const lead = await one<{ id: number; nome: string; apto: string; vinculo: string; unidade_confirmada_em: Date | null }>(
      "SELECT l.id, l.nome, u.torre || ' ' || u.numero AS apto, l.vinculo, l.unidade_confirmada_em FROM leads l JOIN unidades u ON u.id = l.unidade_id WHERE l.wa_id = $1",
      [WA],
    );
    expect(lead).toMatchObject({ nome: 'Carla Dias', apto: 'A 302', vinculo: 'inquilino', unidade_confirmada_em: null });
    const entrada = await one<{ texto: string }>("SELECT m.texto FROM mensagens m WHERE m.lead_id = $1 AND m.direcao = 'entrada' ORDER BY id DESC LIMIT 1", [lead!.id]);
    expect(entrada!.texto).toBe('🪪 Cadastro: Carla Dias · Torre A · Apto 302 · Inquilino');

    // Já tem apartamento: não pede mais cadastro.
    await query("UPDATE leads SET cadastro_pedido_em = now() - interval '30 days', cadastro_pedidos = 0 WHERE id = $1", [lead!.id]);
    const antes = (await pedidos()).length;
    await receber(WA, texto('Oi de novo'));
    await contaTypebot(1);
    expect(await pedidos()).toHaveLength(antes);
  });

  it('a equipe confirma em Moradores e pela ficha; a equipe ligando já fica confirmado', async () => {
    const lead = await one<{ id: number }>('SELECT id FROM leads WHERE wa_id = $1', [WA]);
    let pag = await get('/painel/moradores');
    expect(pag.body).toContain('Cadastros para confirmar');
    expect(pag.body).toContain('a confirmar');
    expect(pag.body).toContain(`/painel/leads/${lead!.id}/confirmar`);
    expect((await get(`/painel/conversas?lead=${lead!.id}`)).body).toContain('falta confirmar');

    const res = await app.inject({ method: 'POST', url: `/painel/leads/${lead!.id}/confirmar`, headers, payload: 'voltar=/painel/moradores' });
    expect(decodeURIComponent(String(res.headers.location))).toContain('Apartamento confirmado');
    expect((await one<{ c: Date | null }>('SELECT unidade_confirmada_em AS c FROM leads WHERE id = $1', [lead!.id]))!.c).not.toBeNull();
    expect(await one("SELECT texto FROM atividades WHERE lead_id = $1 ORDER BY id DESC LIMIT 1", [lead!.id])).toEqual({ texto: 'Apartamento confirmado: A 302' });
    pag = await get('/painel/moradores');
    expect(pag.body).not.toContain(`/painel/leads/${lead!.id}/confirmar`);

    // Cadastro de novo, para outro apartamento: volta a ficar a confirmar. A equipe salvando pela ficha confirma.
    await receber(WA, formulario({ flow_token: `cadastro-${WA}`, nome: 'Carla Dias', torre: 'B', andar: '1', final: '1', vinculo: 'proprietario' }));
    expect((await one<{ c: Date | null }>('SELECT unidade_confirmada_em AS c FROM leads WHERE id = $1', [lead!.id]))!.c).toBeNull();
    await app.inject({ method: 'POST', url: `/painel/leads/${lead!.id}/unidade`, headers, payload: 'unidade=B+101&vinculo=proprietario' });
    expect((await one<{ c: Date | null }>('SELECT unidade_confirmada_em AS c FROM leads WHERE id = $1', [lead!.id]))!.c).not.toBeNull();
  });
});

// ---- Etapa 5: avisos por torre e lista de telefones ----
import { importarTelefones, telefoneDaLista } from '../src/crm/moradores.js';
import { contarPublico, descreverPublico } from '../src/crm/transmissoes.js';

describe('etapa 5: avisos', () => {
  it('lê telefones como a Meta grava, inclusive os de fora do Brasil', () => {
    expect(telefoneDaLista('(62) 99999-0001')).toBe('5562999990001');
    expect(telefoneDaLista('6288880001')).toBe('556288880001');
    expect(telefoneDaLista('556288880001')).toBe('556288880001');
    expect(telefoneDaLista('5562999990001')).toBe('5562999990001');
    expect(telefoneDaLista('+1 201 000 0001')).toBe('12010000001');
    expect(telefoneDaLista('12010000001')).toBe('12010000001'); // EUA, 11 dígitos sem 9 depois do "DDD"
    expect(telefoneDaLista('34600000001')).toBe('34600000001'); // Espanha
    expect(telefoneDaLista('Empty')).toBeNull();
    expect(telefoneDaLista('123')).toBeNull();
  });

  it('importa a lista colada (formato do export do Make) sem mandar mensagem e sem duplicar', async () => {
    const make = [
      '556200000001', 'Empty', '556200000001', 'Empty', '',
      '556200000002', 'abc1def2ghi3jkl4', '556200000002', '3', '',
      '34600000009', 'Empty', '34600000009', 'Empty', '',
      '12345678', // curto demais para ser telefone
    ].join('\n');
    const res = await app.inject({ method: 'POST', url: '/painel/moradores/telefones', headers, payload: `telefones=${encodeURIComponent(make)}` });
    const msg = decodeURIComponent(String(res.headers.location));
    expect(msg).toContain('3 contato(s) novo(s)');
    expect(msg).toContain('1 não parece(m) telefone');
    const l = await one<{ origem: string; ultima_msg_em: Date | null }>("SELECT origem, ultima_msg_em FROM leads WHERE wa_id = '556200000002'");
    expect(l).toEqual({ origem: 'Lista de telefones (bot antigo)', ultima_msg_em: null });
    expect(await one("SELECT count(*)::int AS n FROM mensagens m JOIN leads l ON l.id = m.lead_id WHERE l.wa_id LIKE '5562000000%'")).toEqual({ n: 0 });

    const r = await importarTelefones('556200000001\n(62) 99999-0003');
    expect(r).toEqual({ novos: 1, existentes: 1, invalidos: [] });

    // Não enche Conversas de conversas vazias; aparece na busca e em "Contatos sem apartamento".
    expect((await get('/painel/conversas')).body).not.toContain('(62) 0000-0002');
    expect((await get('/painel/conversas?q=556200000002')).body).toContain('(62) 0000-0002');
    expect((await get('/painel/moradores')).body).toContain('(62) 0000-0002');
    expect((await get('/painel/moradores')).body).toContain('Importar telefones');
  });

  it('público do aviso por torre, vínculo e cadastro', async () => {
    const c = await one<{ id: number }>("INSERT INTO unidades (torre, numero) VALUES ('C', '101') RETURNING id");
    const d = await one<{ id: number }>("INSERT INTO unidades (torre, numero) VALUES ('C', '102') RETURNING id");
    await query("INSERT INTO leads (wa_id, unidade_id, vinculo, unidade_confirmada_em) VALUES ('5562777770001', $1, 'proprietario', now())", [c!.id]);
    await query("INSERT INTO leads (wa_id, unidade_id, vinculo) VALUES ('5562777770002', $1, 'inquilino')", [d!.id]);
    await query("INSERT INTO leads (wa_id, unidade_id, vinculo, optout_em) VALUES ('5562777770003', $1, 'inquilino', now())", [d!.id]);
    expect(await contarPublico({ torre: 'C' })).toEqual({ total: 2, sairam: 1 });
    expect((await contarPublico({ torre: 'C', vinculo: 'inquilino' })).total).toBe(1);
    expect((await contarPublico({ torre: 'C', cadastro: 'confirmado' })).total).toBe(1);
    const todos = (await contarPublico({})).total;
    const sem = (await contarPublico({ cadastro: 'sem' })).total;
    const com = (await contarPublico({ cadastro: 'com' })).total;
    expect(sem + com).toBe(todos);
    expect(sem).toBeGreaterThanOrEqual(4); // os importados da lista entram no aviso
    expect(descreverPublico({ torre: 'C', vinculo: 'proprietario', cadastro: 'confirmado' })).toBe('Torre C · proprietários · com apartamento confirmado');
    expect(descreverPublico({})).toBe('Todos');
  });
});

import { config } from '../src/config.js';
import { limparCacheTemplates, linkDownloadDrive } from '../src/whatsapp/client.js';

describe('etapa 5: aviso para uma torre', () => {
  it('filtra por torre na tela, envia só para ela e mostra para quem foi', async () => {
    const enviados: { to: string }[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).includes('/message_templates')) {
        return new Response(JSON.stringify({ data: [{ id: '1', name: 'aviso_geral', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Aviso do condomínio: {{1}}' }] }] }), { status: 200 });
      }
      enviados.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ messages: [{ id: `wamid.av${enviados.length}` }] }), { status: 200 });
    });
    const antes = { waba: config.WA_WABA_ID, token: config.WA_ACCESS_TOKEN, phone: config.WA_PHONE_NUMBER_ID };
    Object.assign(config, { WA_WABA_ID: '999', WA_ACCESS_TOKEN: 'tok', WA_PHONE_NUMBER_ID: '123' });
    limparCacheTemplates();
    try {
      let res = await get('/painel/transmissoes?torre=C');
      expect(res.body).toContain('Todas as torres');
      expect(res.body).toContain('<option value="C" selected>Torre C</option>');
      expect(res.body).toContain('<b>2</b> morador(es)');
      expect(res.body).toContain('<input type="hidden" name="torre" value="C">');
      expect(res.body).not.toContain('Qualquer etiqueta');
      res = await app.inject({ method: 'POST', url: '/painel/transmissoes', headers, payload: 'torre=C&nome=Faxina+da+Torre+C&template=aviso_geral%7Cpt_BR&p1=faxina+da+garagem+amanh%C3%A3' });
      const tx = await one<{ id: number }>('SELECT id FROM transmissoes ORDER BY id DESC LIMIT 1');
      expect(res.headers.location).toContain(`/painel/transmissoes/${tx!.id}`);
      await vi.waitFor(async () => expect((await one<{ status: string }>('SELECT status FROM transmissoes WHERE id = $1', [tx!.id]))!.status).toBe('concluida'));
      expect(enviados.map((e) => e.to).sort()).toEqual(['5562777770001', '5562777770002']);
      res = await get(`/painel/transmissoes/${tx!.id}`);
      expect(res.body).toContain('Para: Torre C');
    } finally {
      Object.assign(config, { WA_WABA_ID: antes.waba, WA_ACCESS_TOKEN: antes.token, WA_PHONE_NUMBER_ID: antes.phone });
      limparCacheTemplates();
      vi.stubGlobal('fetch', real);
    }
  });
});

// ---- Etapa 6: assistente ----
import { agenteTempos, atender, setAgenteClient } from '../src/crm/agente.js';
import { CONHECIMENTO_PADRAO, destinoCartao, lerCartaoTypebot, nomeSetor } from '../src/crm/assistente.js';
import { consertarLinksNoTexto, ehDocumento, limparUrl, nomeDocumento, textoLink, typebotPadrao } from '../src/crm/typebot.js';
import { devolverAoAssistente } from '../src/crm/retorno.js';

describe('etapa 6: assistente', () => {
  // Claude falso: cada teste define o roteiro (uma resposta por chamada).
  const claudeCalls: any[] = [];
  let roteiro: any[] = [];
  setAgenteClient({
    beta: {
      messages: {
        create: async (params: any) => {
          claudeCalls.push(structuredClone(params));
          const r = roteiro.shift();
          if (!r) throw new Error('roteiro do Claude acabou');
          return r;
        },
      },
    },
  });
  // Typebot falso com resposta trocável.
  let tbResposta: any = {};
  const tbCalls: any[] = [];
  const tbFetch = (async (url: string, init: RequestInit) => {
    tbCalls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(tbResposta), { status: 200 });
  }) as unknown as typeof fetch;
  typebotPadrao.fetch = tbFetch;
  const menu = { sessionId: 'menu1', messages: [{ type: 'text', content: { richText: [{ type: 'p', children: [{ text: 'Olá, Seja Bem Vindo!' }] }] } }], input: { type: 'choice input', items: [{ content: 'Abrir Chamado' }, { content: 'Comunicação e Suporte' }] } };

  async function receberTb(from: string, message: Record<string, unknown>) {
    const body = { entry: [{ changes: [{ value: { contacts: [{ wa_id: from, profile: { name: 'Bia' } }], messages: [{ id: `wamid.${Math.random().toString(36).slice(2)}`, from, timestamp: String(Math.floor(Date.now() / 1000)), ...message }] } }] }] };
    const ev = await one<{ id: number }>('INSERT INTO eventos_webhook (payload) VALUES ($1) RETURNING id', [JSON.stringify(body)]);
    await processWebhook(ev!.id, body, Buffer.from(JSON.stringify(body)), undefined, { fetchImpl: flowFetch, retryDelaysMs: [] }, tbFetch);
  }
  const texto = (t: string) => ({ type: 'text', text: { body: t } });
  const botao = (t: string) => ({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'b', title: t } } });
  const leadDe = (wa: string) => one<any>('SELECT * FROM leads WHERE wa_id = $1', [wa]);
  const resp = (content: any[], stop = 'end_turn') => ({ stop_reason: stop, content, usage: { input_tokens: 10, output_tokens: 5 } });

  it('tela Assistente mostra a base do condomínio e guarda a senha do Wi-Fi sem mostrá-la', async () => {
    let res = await get('/painel/bot');
    expect(res.body).toContain('O que o assistente sabe');
    expect(res.body).toContain('7.500 W');
    expect(res.body).not.toContain('Organizar as conversas da equipe');
    expect(res.body).not.toContain('Salvar e publicar no Typebot');
    const post = await app.inject({ method: 'POST', url: '/painel/bot/base', headers, payload: `acao=salvar&conhecimento=${encodeURIComponent('Piscina: 8h às 22h.')}&wifiRede=MAX+BURITI&wifiSenha=segredo123` });
    expect(decodeURIComponent(String(post.headers.location))).toContain('Salvo');
    res = await get('/painel/bot');
    expect(res.body).toContain('Piscina: 8h às 22h.');
    expect(res.body).not.toContain('segredo123');
    expect(res.body).toContain('cadastrada');
    // senha vazia mantém a atual; "Voltar ao texto inicial" volta para o padrão
    await app.inject({ method: 'POST', url: '/painel/bot/base', headers, payload: 'acao=padrao' });
    await app.inject({ method: 'POST', url: '/painel/bot/base', headers, payload: `acao=salvar&conhecimento=${encodeURIComponent(CONHECIMENTO_PADRAO)}&wifiRede=MAX+BURITI&wifiSenha=` });
    res = await get('/painel/bot');
    expect(res.body).toContain('Este é o texto inicial');
  });

  it('botão Wi-Fi: senha só para morador confirmado e nunca gravada na conversa', async () => {
    tbCalls.length = 0;
    // sem apartamento: recebe o formulário de cadastro, não a senha (e só um formulário)
    await receberTb('5562933330001', botao('Wi-Fi do Condomínio'));
    let out = await saidas('5562933330001');
    expect(out).toHaveLength(1);
    expect(out[0].texto).toContain('só para moradores cadastrados');
    expect(out[0].texto).toContain('[formulário: Fazer cadastro]');
    // cadastro a confirmar
    const u = await one<{ id: number }>("INSERT INTO unidades (torre, numero) VALUES ('B', '705') ON CONFLICT (torre, numero) DO UPDATE SET numero = EXCLUDED.numero RETURNING id");
    await query("UPDATE leads SET unidade_id = $1, unidade_confirmada_em = NULL WHERE wa_id = '5562933330001'", [u!.id]);
    await receberTb('5562933330001', botao('Wi-Fi do Condomínio'));
    out = await saidas('5562933330001');
    expect(out[out.length - 1].texto).toContain('esperando a administração confirmar');
    // confirmado: recebe rede e senha com botão de voltar ao menu; o painel guarda só "senha enviada"
    await query("UPDATE leads SET unidade_confirmada_em = now() WHERE wa_id = '5562933330001'");
    await receberTb('5562933330001', botao('Wi-Fi do Condomínio'));
    out = await saidas('5562933330001');
    expect(out[out.length - 1]).toMatchObject({ tipo: 'interactive' });
    expect(out[out.length - 1].texto).toContain('senha enviada');
    expect(JSON.stringify(out)).not.toContain('segredo123');
    expect(tbCalls).toHaveLength(0); // o Typebot (que mandava a senha a todos) nem é chamado
  });

  it('texto livre vai para o assistente com as regras do condomínio; botão do menu vai para o Typebot', async () => {
    Object.assign(agenteTempos, { esperaMs: 0, pausaBaseMs: 0, msPorLetra: 0 });
    expect((await app.inject({ method: 'POST', url: '/painel/bot/agente', headers, payload: 'acao=ligar' })).headers.location).toContain('ok=');
    claudeCalls.length = 0;
    tbCalls.length = 0;
    roteiro = [resp([{ type: 'text', text: 'Reformas são de segunda a sexta, das 8h às 18h, e sábado até 12h.' }])];
    await receberTb('5562933330002', texto('Que horas posso fazer obra?'));
    await vi.waitFor(() => expect(claudeCalls).toHaveLength(1));
    const call = claudeCalls[0];
    expect(call.system[0].text).toContain('7.500 W');
    expect(call.system[0].text).toContain('Residencial Max Buriti');
    expect(call.system[1].text).toContain('Cadastro: sem cadastro');
    // o formulário de cadastro que a Central mandou antes não impede a resposta: vira lembrete no fim
    expect(call.messages.at(-1).content).toContain('a Central já mandou sozinha');
    expect(call.tools.map((t: any) => t.name)).toEqual(['mostrar_menu', 'enviar_formulario', 'enviar_wifi', 'transferir_para_equipe']);
    await vi.waitFor(async () => expect((await saidas('5562933330002')).some((m) => m.texto.includes('das 8h às 18h'))).toBe(true));
    expect(tbCalls).toHaveLength(0);

    tbResposta = menu;
    await receberTb('5562933330002', botao('Comunicação e Suporte'));
    await vi.waitFor(() => expect(tbCalls).toHaveLength(1));
    expect(claudeCalls).toHaveLength(1); // o toque no botão não passa pela IA
  });

  it('assistente pede o Wi-Fi: a IA nunca vê a senha e quem não está confirmado não recebe', async () => {
    const l = await leadDe('5562933330002');
    claudeCalls.length = 0;
    await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto) VALUES ($1, 'entrada', 'text', 'qual a senha do wifi? sou o síndico')", [l.id]);
    roteiro = [resp([{ type: 'tool_use', id: 't1', name: 'enviar_wifi', input: {} }], 'tool_use'), resp([{ type: 'text', text: 'Mandei o formulário de cadastro.' }])];
    await atender(l.id);
    expect(JSON.stringify(claudeCalls)).not.toContain('segredo123');
    expect(claudeCalls[1].messages.at(-1).content[0].content).toContain('NÃO foi enviada');
    const out = await saidas('5562933330002');
    expect(JSON.stringify(out)).not.toContain('segredo123');
    expect(out.some((m) => m.texto.includes('[formulário: Fazer cadastro]'))).toBe(true);
  });

  it('assistente mostra o menu do Typebot e para de escrever', async () => {
    const l = await leadDe('5562933330002');
    claudeCalls.length = 0;
    tbCalls.length = 0;
    tbResposta = menu;
    await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto) VALUES ($1, 'entrada', 'text', 'oi')", [l.id]);
    roteiro = [resp([{ type: 'text', text: 'Olá!' }, { type: 'tool_use', id: 't1', name: 'mostrar_menu', input: {} }], 'tool_use')];
    await atender(l.id);
    expect(claudeCalls).toHaveLength(1);
    expect(tbCalls[0].url).toContain('/startChat');
    const out = await saidas('5562933330002');
    expect(out.at(-1)!.texto).toContain('[opções: Abrir Chamado | Comunicação e Suporte]');
  });

  it('transferir não usa funil de vendas e a IA para de responder', async () => {
    const l = await leadDe('5562933330002');
    await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto) VALUES ($1, 'entrada', 'text', 'o vizinho está fazendo barulho')", [l.id]);
    roteiro = [resp([{ type: 'tool_use', id: 't1', name: 'transferir_para_equipe', input: { motivo: 'Reclamação de barulho' } }], 'tool_use'), resp([{ type: 'text', text: 'Já chamei a equipe.' }])];
    await atender(l.id);
    const depois = await leadDe('5562933330002');
    expect(depois).toMatchObject({ repasse_pausado: true, projeto_id: null });
    expect((await saidas('5562933330002')).at(-1)!.texto).toContain('O síndico já foi avisado');
    expect((await saidas('5562933330002')).at(-1)!.texto).toContain('[opções: Voltar ao menu]');
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers, payload: 'acao=desligar' });
  });

  it('morador sem resposta da equipe em 20 min volta para o assistente (uma vez só)', async () => {
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers, payload: 'acao=ligar' });
    const l = await leadDe('5562933330002');
    const u = await one<{ id: number }>("SELECT id FROM usuarios WHERE papel = 'admin' LIMIT 1");
    await query('UPDATE leads SET repasse_pausado = true, responsavel_id = $2 WHERE id = $1', [l.id, u!.id]);
    // escreveu há 10 min: ainda é da equipe
    await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto, criado_em) VALUES ($1, 'entrada', 'text', 'alguém aí?', now() - interval '10 minutes')", [l.id]);
    expect(await devolverAoAssistente()).toBe(0);
    // 25 min sem resposta: volta para a fila e o assistente responde
    await query("UPDATE mensagens SET criado_em = now() - interval '25 minutes' WHERE lead_id = $1 AND texto = 'alguém aí?'", [l.id]);
    claudeCalls.length = 0;
    roteiro = [resp([{ type: 'text', text: 'Oi! A equipe ainda não respondeu, posso ajudar?' }])];
    expect(await devolverAoAssistente()).toBe(1);
    await vi.waitFor(() => expect(claudeCalls).toHaveLength(1));
    await vi.waitFor(async () => expect((await saidas('5562933330002')).at(-1)!.texto).toContain('posso ajudar'));
    expect(await leadDe('5562933330002')).toMatchObject({ repasse_pausado: false, responsavel_id: null });
    expect(await devolverAoAssistente()).toBe(0); // a última mensagem agora é do assistente
    // conversa antiga (mais de 6 h) não é retomada
    await query('UPDATE leads SET repasse_pausado = true WHERE id = $1', [l.id]);
    await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto, criado_em) VALUES ($1, 'entrada', 'text', 'antiga', now() - interval '7 hours')", [l.id]);
    await query("UPDATE mensagens SET criado_em = now() - interval '7 hours' WHERE lead_id = $1 AND texto = 'antiga'", [l.id]);
    expect(await devolverAoAssistente()).toBe(0);
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers, payload: 'acao=desligar' });
  });

  it('conversa pausada em que a equipe não fala há mais de 2 h: a IA responde na hora', async () => {
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers, payload: 'acao=ligar' });
    const l = await leadDe('5562933330002');
    await query('UPDATE leads SET repasse_pausado = true WHERE id = $1', [l.id]);
    await query("UPDATE mensagens SET criado_em = now() - interval '3 hours' WHERE lead_id = $1 AND direcao <> 'entrada'", [l.id]);
    claudeCalls.length = 0;
    roteiro = [resp([{ type: 'text', text: 'Oi de novo! Em que posso ajudar?' }])];
    await receberTb('5562933330002', texto('bom dia, outra dúvida'));
    await vi.waitFor(() => expect(claudeCalls).toHaveLength(1));
    expect(await leadDe('5562933330002')).toMatchObject({ repasse_pausado: false, responsavel_id: null });
    // equipe falou há pouco: continua só com a equipe
    await query('UPDATE leads SET repasse_pausado = true WHERE id = $1', [l.id]);
    await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto) VALUES ($1, 'saida', 'text', 'Oi, aqui é a administração')", [l.id]);
    claudeCalls.length = 0;
    await receberTb('5562933330002', texto('obrigado'));
    expect((await leadDe('5562933330002')).repasse_pausado).toBe(true);
    expect(claudeCalls).toHaveLength(0);
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers, payload: 'acao=desligar' });
  });

  it('"Falar com…" do Typebot vira transferência na mesma conversa (sem cartão de contato) e links do Typebot chegam', () => {
    expect(lerCartaoTypebot('{"type":"contact","name":"SubSindico","phone":""}')).toEqual({ nome: 'SubSindico', telefone: '' });
    expect(lerCartaoTypebot('Olá {nome}')).toBeNull();
    expect(nomeSetor('SubSindico')).toBe('Subsíndico');
    expect(nomeSetor('PortariaRemota')).toBe('Portaria remota');
    expect(nomeSetor('Caio')).toBe('Caio');
  });

  it('só o Síndico atende: outro setor avisa e não trava a conversa; Síndico e assistente vão para ele', async () => {
    const { getBase, saveBase } = await import('../src/crm/assistente.js');
    const base = await getBase();
    expect(base.soSindico).toBe(true); // padrão
    // Zelador pelo botão; Subsíndico pelo cartão do Typebot: aviso com opções, sem pausar nem criar pedido
    await receberTb('5562933330020', botao('Falar com o Zelador'));
    expect((await saidas('5562933330020')).at(-1)!.texto).toContain('*Zelador* não está atendendo por aqui');
    tbResposta = { sessionId: 's20', messages: [{ type: 'text', content: { richText: [{ type: 'p', children: [{ text: '{"type":"contact","name":"SubSindico","phone":""}' }] }] } }], input: { type: 'choice input', items: [{ content: 'Voltar' }] } };
    await receberTb('5562933330020', botao('Falar c/ Sub Sindico'));
    await vi.waitFor(async () => expect((await saidas('5562933330020')).at(-1)!.texto).toContain('*Subsíndico* não está atendendo por aqui'));
    expect((await saidas('5562933330020')).at(-1)!.texto).toContain('[opções: Falar com o Síndico | Voltar ao menu]');
    expect(await leadDe('5562933330020')).toMatchObject({ repasse_pausado: false, responsavel_id: null, pedido_setor: null });
    tbResposta = menu;
    await receberTb('5562933330020', botao('Voltar ao menu'));
    await vi.waitFor(async () => expect((await saidas('5562933330020')).at(-1)!.texto).toContain('[opções: Abrir Chamado | Comunicação e Suporte]'));
    // links continuam; não cadastrado e sem telefone também não trava
    expect(await destinoCartao({ nome: 'PortariaRemota', telefone: '556200000001' })).toMatchObject({ destino: 'link' });
    expect(await destinoCartao({ nome: 'Faxineiro', telefone: '' })).toMatchObject({ destino: 'indisponivel' });

    // Síndico: vai para a pessoa escolhida na linha dele
    expect((await get('/painel/bot')).body).toContain('Na linha Síndico, escolha o nome dele');
    const w = await one<{ id: number }>("INSERT INTO usuarios (usuario, nome, senha_hash, papel) VALUES ('sindico', 'Wellington Síndico', 'x', 'atendente') RETURNING id");
    await saveBase({ ...base, contatos: base.contatos.map((c) => (c.nome === 'Síndico' ? { ...c, responsavelId: w!.id } : c)) });
    expect((await get('/painel/bot')).body).not.toContain('Na linha Síndico, escolha o nome dele');
    await receberTb('5562933330020', botao('Falar com o Síndico'));
    expect(await leadDe('5562933330020')).toMatchObject({ repasse_pausado: true, responsavel_id: w!.id });

    expect((await saidas('5562933330020')).at(-1)!.texto).toContain('Já chamei o síndico (Wellington)');
    // sem telefone o painel avisa; com "Equipe + WhatsApp" e telefone, o botão também manda o contato dele
    expect((await get('/painel/bot')).body).toContain('ainda não recebe o WhatsApp do síndico');
    await saveBase({ ...base, contatos: base.contatos.map((c) => (c.nome === 'Síndico' ? { ...c, responsavelId: w!.id, destino: 'ambos' as const, telefone: '5562900000004' } : c)) });
    expect((await get('/painel/bot')).body).not.toContain('ainda não recebe o WhatsApp do síndico');
    await receberTb('5562933330022', botao('Falar com o Síndico'));
    expect((await saidas('5562933330022')).find((m) => m.tipo === 'contacts')?.texto).toContain('https://wa.me/5562900000004');
    // campo do telefone vazio: vale o último número enviado
    await saveBase({ ...base, contatos: base.contatos.map((c) => (c.nome === 'Síndico' ? { ...c, responsavelId: w!.id, destino: 'ambos' as const } : c)) });
    expect(await destinoCartao({ nome: 'Síndico', telefone: '' })).toMatchObject({ destino: 'ambos', telefone: '5562900000004' });

    // assistente: a transferência também vai para o síndico
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers, payload: 'acao=ligar' });
    claudeCalls.length = 0;
    roteiro = [resp([{ type: 'tool_use', id: 't1', name: 'transferir_para_equipe', input: { motivo: 'barulho' } }], 'tool_use'), resp([{ type: 'text', text: 'Vou chamar o síndico.' }])];
    await receberTb('5562933330021', texto('barulho no vizinho'));
    await vi.waitFor(async () => expect((await saidas('5562933330021')).at(-1)!.texto).toContain('O síndico já foi avisado'));
    expect(claudeCalls[0].system[0].text).toContain('só o síndico atende por aqui');
    const l = await leadDe('5562933330021');
    expect(l).toMatchObject({ repasse_pausado: true, responsavel_id: w!.id, pedido_setor: 'Síndico (pelo assistente)' });
    expect(await one('SELECT count(*)::int AS n FROM avisos WHERE lead_id = $1 AND usuario_id = $2', [l.id, w!.id])).toEqual({ n: 1 });
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers, payload: 'acao=desligar' });

    // IA desligada: conversa parada há mais de 2 h volta para o menu quando o morador escreve
    await query("UPDATE mensagens SET criado_em = now() - interval '3 hours' WHERE lead_id = $1 AND direcao <> 'entrada'", [l.id]);
    tbResposta = menu;
    await receberTb('5562933330021', texto('alguém?'));
    await vi.waitFor(async () => expect((await saidas('5562933330021')).at(-1)!.texto).toContain('[opções: Abrir Chamado | Comunicação e Suporte]'));
    expect(await leadDe('5562933330021')).toMatchObject({ repasse_pausado: false, responsavel_id: null });

    // salvar a base não mexe no modo; desmarcar no painel reativa as equipes (os próximos testes usam assim)
    await app.inject({ method: 'POST', url: '/painel/bot/base', headers, payload: 'acao=salvar' });
    expect((await getBase()).soSindico).toBe(true);
    const campos = base.contatos.map((c, i) => `nome_${i}=${encodeURIComponent(c.nome)}&destino_${i}=${c.destino}${c.alertar ? `&alertar_${i}=1` : ''}`);
    await app.inject({ method: 'POST', url: '/painel/bot/contatos', headers, payload: [`n=${base.contatos.length}`, 'modo=1', ...campos].join('&') });
    expect((await getBase()).soSindico).toBe(false);
    expect(await destinoCartao({ nome: 'Zelador', telefone: '' })).toMatchObject({ destino: 'equipe' });
  });

  it('"Falar com…": contatos alteráveis no painel, equipe ou link, com opção de alertar', async () => {
    expect(await destinoCartao({ nome: 'Sindico', telefone: '556200000000' })).toMatchObject({ destino: 'equipe', nome: 'Síndico', alertar: true });
    expect(await destinoCartao({ nome: 'SubSindico', telefone: '' })).toMatchObject({ destino: 'equipe' });
    expect(await destinoCartao({ nome: 'PortariaRemota', telefone: '556200000001' })).toMatchObject({ destino: 'link', telefone: '556200000001', alertar: false });
    expect(await destinoCartao({ nome: 'Caio', telefone: '' })).toMatchObject({ destino: 'equipe' }); // link sem telefone vai para a equipe
    expect(await destinoCartao({ nome: 'Fulano', telefone: '556200000009' })).toMatchObject({ destino: 'link', alertar: true }); // não cadastrado
    let res = await get('/painel/bot');
    expect(res.body).toContain('Contatos do menu');
    expect(res.body).toContain('value="Walisson"');
    // altera: Caio ganha telefone e alerta; Zelador vira link; Portaria remota sai da lista
    const atual = (await import('../src/crm/assistente.js')).CONTATOS_PADRAO.filter((c) => c.nome !== 'Portaria remota');
    const campos = atual.flatMap((c, i) => {
      const caio = c.nome === 'Caio';
      const zel = c.nome === 'Zelador';
      return [`nome_${i}=${encodeURIComponent(c.nome)}`, `telefone_${i}=${caio ? encodeURIComponent('(62) 90000-0002') : zel ? '62900000003' : ''}`, `destino_${i}=${zel ? 'link' : c.destino}`, ...((c.alertar || caio) ? [`alertar_${i}=1`] : [])];
    });
    const post = await app.inject({ method: 'POST', url: '/painel/bot/contatos', headers, payload: [`n=${atual.length}`, ...campos].join('&') });
    expect(decodeURIComponent(String(post.headers.location))).toContain('Contatos do menu salvos');
    expect(await destinoCartao({ nome: 'Caio', telefone: '' })).toMatchObject({ destino: 'link', telefone: '5562900000002', alertar: true });
    expect(await destinoCartao({ nome: 'Zelador', telefone: '' })).toMatchObject({ destino: 'link', telefone: '5562900000003' });
    expect(await destinoCartao({ nome: 'PortariaRemota', telefone: '556200000001' })).toMatchObject({ destino: 'link', alertar: true });
    res = await app.inject({ method: 'POST', url: '/painel/bot/contatos', headers, payload: 'n=1&nome_0=X&telefone_0=123&destino_0=link' });
    expect(decodeURIComponent(String(res.headers.location))).toContain('use DDD');

    // no WhatsApp: Caio vai como link com o telefone do painel, a conversa segue no menu e a equipe é alertada
    tbResposta = { sessionId: 's11', messages: [{ type: 'text', content: { richText: [{ type: 'p', children: [{ text: '{"type":"contact","name":"Caio","phone":"556200000000"}' }] }] } }], input: { type: 'choice input', items: [{ content: 'Voltar' }] } };
    await receberTb('5562933330005', botao('Falar c/ Caio'));
    await vi.waitFor(async () => expect((await saidas('5562933330005')).at(-1)!.texto).toContain('Toque no contato acima para conversar no WhatsApp ou salvar o número.\n[opções: Voltar]'));
    const cartaoCaio = (await saidas('5562933330005')).find((m) => m.tipo === 'contacts');
    expect(cartaoCaio?.texto).toContain('https://wa.me/5562900000002');
    const l = await leadDe('5562933330005');
    expect(l.repasse_pausado).toBe(false);
    expect(await one('SELECT texto FROM avisos WHERE lead_id = $1 ORDER BY id DESC LIMIT 1', [l.id])).toEqual({ texto: 'Recebeu pelo menu o contato de: Caio' });

    // equipe sem alerta: transfere, mas não gera aviso
    const cs = (await import('../src/crm/assistente.js')).CONTATOS_PADRAO;
    await app.inject({ method: 'POST', url: '/painel/bot/contatos', headers, payload: cs.map((c, i) => `nome_${i}=${encodeURIComponent(c.nome)}&destino_${i}=${c.destino}${c.nome !== 'Jurídico' && c.alertar ? `&alertar_${i}=1` : ''}`).concat(`n=${cs.length}`).join('&') });
    tbResposta = { messages: [{ type: 'text', content: { richText: [{ type: 'p', children: [{ text: '{"type":"contact","name":"Juridico","phone":"556200000000"}' }] }] } }], input: { type: 'choice input', items: [{ content: 'Voltar' }] } };
    await receberTb('5562933330006', botao('Falar com o Jurídico'));
    await vi.waitFor(async () => expect((await leadDe('5562933330006')).repasse_pausado).toBe(true));
    const l6 = await leadDe('5562933330006');
    expect(await one('SELECT count(*)::int AS n FROM avisos WHERE lead_id = $1', [l6.id])).toEqual({ n: 0 });
  });

  it('Typebot: cartão de contato transfere para a equipe; redirecionamento manda o link', async () => {
    tbResposta = { sessionId: 's9', messages: [], input: { type: 'choice input', items: [{ content: 'Falar c/ Sindico' }, { content: 'Voltar ao Menu' }] } };
    await receberTb('5562933330003', botao('Comunicação e Suporte'));
    await vi.waitFor(async () => expect((await saidas('5562933330003')).at(-1)!.texto).toContain('Falar c/ Sindico'));
    tbResposta = { messages: [{ type: 'text', content: { richText: [{ type: 'p', children: [{ text: '{"type":"contact","name":"Sindico","phone":"556200000000"}' }] }] } }], input: { type: 'choice input', items: [{ content: 'Voltar' }] } };
    await receberTb('5562933330003', botao('Falar c/ Sindico'));
    await vi.waitFor(async () => expect((await leadDe('5562933330003')).repasse_pausado).toBe(true));
    const out = await saidas('5562933330003');
    expect(out.at(-1)!.texto).toContain('Já chamei a equipe (Síndico)');
    expect(JSON.stringify(out)).not.toContain('"type":"contact"');
    expect(await one("SELECT texto FROM atividades WHERE tipo = 'transferencia' ORDER BY id DESC LIMIT 1")).toEqual({ texto: 'Pediu pelo menu para falar com: Síndico' });

    tbResposta = { sessionId: 's10', messages: [], clientSideActions: [{ type: 'redirect', redirect: { url: ' https://drive.google.com/uc?id=abc ' } }], input: { type: 'choice input', items: [{ content: 'Voltar' }] } };
    await receberTb('5562933330004', botao('PDF REGULAMENTO'));
    await vi.waitFor(async () => expect((await saidas('5562933330004')).at(-1)!.texto).toContain('O arquivo está acima: toque para abrir.\n[opções: Voltar]'));
    const doc = (await saidas('5562933330004')).find((m) => m.tipo === 'document');
    expect(doc?.texto).toBe('📄 Regulamento de Obras e Reformas.pdf\nhttps://drive.google.com/uc?id=abc');
  });

  it('Síndico em "Equipe + WhatsApp": passa para a equipe e o morador também recebe o contato do WhatsApp', async () => {
    const cs = (await import('../src/crm/assistente.js')).CONTATOS_PADRAO;
    const campos = cs.map((c, i) => `nome_${i}=${encodeURIComponent(c.nome)}&destino_${i}=${c.nome === 'Síndico' || c.nome === 'Subsíndico' ? 'ambos' : c.destino}${c.nome === 'Síndico' ? `&telefone_${i}=62900000004` : ''}${c.alertar ? `&alertar_${i}=1` : ''}`);
    await app.inject({ method: 'POST', url: '/painel/bot/contatos', headers, payload: [`n=${cs.length}`, ...campos].join('&') });
    expect(await destinoCartao({ nome: 'Sindico', telefone: '' })).toMatchObject({ destino: 'ambos', telefone: '5562900000004' });
    expect(await destinoCartao({ nome: 'SubSindico', telefone: '' })).toMatchObject({ destino: 'equipe' }); // sem telefone: só equipe
    expect((await get('/painel/bot')).body).toContain('<option value="ambos" selected>Equipe + WhatsApp</option>');

    tbResposta = { messages: [{ type: 'text', content: { richText: [{ type: 'p', children: [{ text: '{"type":"contact","name":"Sindico","phone":""}' }] }] } }], input: { type: 'choice input', items: [{ content: 'Voltar' }] } };
    await receberTb('5562933330011', botao('Falar c/ Sindico'));
    await vi.waitFor(async () => expect((await leadDe('5562933330011')).repasse_pausado).toBe(true));
    const out = await saidas('5562933330011');
    expect(out.find((m) => m.tipo === 'contacts')?.texto).toContain('https://wa.me/5562900000004');
    expect(out.at(-1)!.texto).toContain('Já chamei a equipe (Síndico)');
    expect(out.at(-1)!.texto).toContain('toque no contato acima para chamar o síndico direto no WhatsApp');
    expect(out.at(-1)!.texto).toContain('[opções: Voltar ao menu]');
    expect(await one("SELECT texto FROM atividades WHERE tipo = 'transferencia' ORDER BY id DESC LIMIT 1")).toEqual({ texto: 'Pediu pelo menu para falar com: Síndico e recebeu o contato do WhatsApp' });
  });

  it('links do fluxo: conserta "https://https://" e diz o que é cada link', async () => {
    expect(limparUrl(' https:// https://chat.whatsapp.com/ABC ')).toBe('https://chat.whatsapp.com/ABC');
    expect(limparUrl('https://https://chat.whatsapp.com/ABC')).toBe('https://chat.whatsapp.com/ABC');
    expect(limparUrl('https://vegatrinus.cvcrm.com.br/cliente/')).toBe('https://vegatrinus.cvcrm.com.br/cliente/');
    expect(consertarLinksNoTexto('Acesse https:// https://x.com/a')).toBe('Acesse https://x.com/a');
    expect(ehDocumento('https://drive.google.com/uc?export=download&id=1uXe')).toBe(true);
    expect(ehDocumento('https://drive.google.com/file/d/1uXefegJsGv9YNXal3gp1iofpTbFCD-KE/view')).toBe(true);
    expect(ehDocumento('https://cliente.fastbuilt.com.br/0Z9')).toBe(false);
    expect(nomeDocumento('PASSO A PASSO (PDF)')).toBe('Passo a passo do gás.pdf');
    expect(nomeDocumento('Manual')).toBe('Manual.pdf');
    expect(linkDownloadDrive('https://drive.google.com/file/d/1uXefegJsGv9YNXal3gp1iofpTbFCD-KE/view?usp=sharing')).toBe('https://drive.google.com/uc?export=download&id=1uXefegJsGv9YNXal3gp1iofpTbFCD-KE');
    expect(textoLink('https://play.google.com/store/apps/details?id=x', 'Baixar app (android)')).toContain('Google Play');

    tbResposta = { sessionId: 's12', messages: [], input: { type: 'choice input', items: [{ content: 'GP Aberto | Morador' }, { content: 'GP Oficial | Avisos' }, { content: 'Voltar ao Menu' }] } };
    await receberTb('5562933330007', botao('Grupos do Condomínio'));
    await vi.waitFor(async () => expect((await saidas('5562933330007')).at(-1)?.texto).toContain('GP Oficial | Avisos'));
    tbResposta = { sessionId: 's12', messages: [], clientSideActions: [{ type: 'redirect', redirect: { url: 'https:// https://chat.whatsapp.com/ABC' } }], input: { type: 'choice input', items: [{ content: 'Voltar' }] } };
    await receberTb('5562933330007', botao('GP Aberto | Morador'));
    await vi.waitFor(async () => expect((await saidas('5562933330007')).at(-1)!.texto).toBe('👆 Toque no convite acima para entrar no grupo.\n[opções: Voltar]'));
    const conv = await saidas('5562933330007');
    expect(conv.at(-2)).toMatchObject({ tipo: 'text', texto: '👥 *GP Aberto | Morador*\nToque no link para entrar no grupo:\nhttps://chat.whatsapp.com/ABC' });
  });

  it('transferência tem "Voltar ao menu", que tira da fila e reabre o menu na hora', async () => {
    tbCalls.length = 0;
    await receberTb('5562933330008', botao('Falar com o Zelador'));
    await vi.waitFor(async () => expect((await leadDe('5562933330008')).repasse_pausado).toBe(true));
    expect(tbCalls).toHaveLength(0); // a Central responde: no Typebot o botão leva ao contato errado
    const out = await saidas('5562933330008');
    expect(out.at(-1)!.texto).toContain('Já chamei a equipe (Zelador)');
    expect(out.at(-1)!.texto).toContain('Voltar ao menu*');
    expect(out.at(-1)!.texto).toContain('[opções: Voltar ao menu]');
    // texto escrito na fila não reativa o bot
    await receberTb('5562933330008', texto('alguém?'));
    expect((await leadDe('5562933330008')).repasse_pausado).toBe(true);
    // o botão reativa e manda o menu inicial
    const u = await one<{ id: number }>("SELECT id FROM usuarios WHERE papel = 'admin' LIMIT 1");
    await query("UPDATE leads SET responsavel_id = $1 WHERE wa_id = '5562933330008'", [u!.id]);
    tbResposta = menu;
    await receberTb('5562933330008', botao('Voltar ao menu'));
    await vi.waitFor(async () => expect((await saidas('5562933330008')).at(-1)!.texto).toContain('[opções: Abrir Chamado | Comunicação e Suporte]'));
    expect(await leadDe('5562933330008')).toMatchObject({ repasse_pausado: false, responsavel_id: null });
    expect(tbCalls.at(-1).url).toContain('/startChat');
    expect(await one("SELECT texto FROM atividades WHERE tipo = 'repasse' ORDER BY id DESC LIMIT 1")).toEqual({ texto: 'Morador tocou em "Voltar ao menu": saiu da fila e o bot voltou' });
  });

  it('"Falar com…" ligado a uma pessoa: a conversa vai direto para ela e fica em destaque até alguém responder', async () => {
    const w = await one<{ id: number }>("INSERT INTO usuarios (usuario, nome, senha_hash, papel) VALUES ('wellington', 'Wellington Souza', 'x', 'atendente') RETURNING id");
    const cs = (await import('../src/crm/assistente.js')).CONTATOS_PADRAO;
    const campos = cs.map((c, i) => `nome_${i}=${encodeURIComponent(c.nome)}&destino_${i}=${c.destino}${c.alertar ? `&alertar_${i}=1` : ''}${c.nome === 'Zelador' ? `&resp_${i}=${w!.id}` : ''}`);
    await app.inject({ method: 'POST', url: '/painel/bot/contatos', headers, payload: [`n=${cs.length}`, ...campos].join('&') });
    expect(await destinoCartao({ nome: 'Zelador', telefone: '' })).toMatchObject({ destino: 'equipe', responsavelId: w!.id });
    expect((await get('/painel/bot')).body).toContain(`<option value="${w!.id}" selected>Wellington Souza</option>`);

    await receberTb('5562933330010', botao('Falar com o Zelador'));
    await vi.waitFor(async () => expect((await leadDe('5562933330010')).repasse_pausado).toBe(true));
    const l = await leadDe('5562933330010');
    expect(l).toMatchObject({ responsavel_id: w!.id, pedido_setor: 'Zelador · Wellington' });
    expect((await saidas('5562933330010')).at(-1)!.texto).toContain('Já chamei a equipe (Zelador · Wellington)');
    expect(await one('SELECT texto FROM avisos WHERE lead_id = $1 AND usuario_id = $2', [l.id, w!.id])).toEqual({ texto: 'Pediu pelo menu para falar com: Zelador (foi direto para Wellington Souza)' });

    // destaque na lista e faixa na conversa
    let res = await get('/painel/conversas');
    expect(res.body).toContain('class="chip pedido">🙋 Pediu Zelador · Wellington');
    res = await get(`/painel/conversas?lead=${l.id}`);
    expect(res.body).toContain('class="pedidobar"');
    expect(res.body).toContain('Está com <b>Wellington Souza</b>');

    // alguém da equipe respondeu: sai do destaque
    await query("UPDATE leads SET ultima_entrada_em = now() WHERE id = $1", [l.id]);
    await app.inject({ method: 'POST', url: `/painel/leads/${l.id}/enviar`, headers, payload: 'texto=Oi, aqui é o zelador' });
    expect((await leadDe('5562933330010')).pedido_setor).toBeNull();
    expect((await get(`/painel/conversas?lead=${l.id}`)).body).not.toContain('class="pedidobar"');
  });
});
