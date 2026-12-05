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
