import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pool, query, one } from '../src/db.js';
import { migrate } from '../src/scripts/migrate.js';
import { buildServer, processWebhook } from '../src/server.js';
import { normalizePhone, windowOpen } from '../src/crm/leads.js';
import { parseBrl } from '../src/painel/ui.js';
import { config } from '../src/config.js';
import { limparCacheTemplates } from '../src/whatsapp/client.js';
import { fluxoToTypebot, toRichText } from '../src/crm/fluxo.js';
import { agenteTempos, getAgente, organizarPendentes, saveAgente, organizarTempos, partes, type AgenteClient } from '../src/crm/agente.js';

let auth = ''; // cookie de sessão do admin (preenchido no beforeAll)
const form: Record<string, string> = { cookie: '', 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:80' };

async function login(usuario: string, senha: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/entrar', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:80' }, payload: `usuario=${usuario}&senha=${encodeURIComponent(senha)}` });
  const c = String(res.headers['set-cookie'] ?? '');
  return c.split(';')[0];
}
const sign = (raw: string) => 'sha256=' + createHmac('sha256', 'segredo').update(raw).digest('hex');

function waPayload(from: string, text: string, id = 'wamid.' + Math.random().toString(36).slice(2)) {
  return {
    object: 'whatsapp_business_account',
    entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', contacts: [{ wa_id: from, profile: { name: 'Fulano' } }], messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }],
  };
}

const fetchCalls: { url: string; body: string; sig?: string }[] = [];
const fakeFetch = (async (url: string, init: any) => {
  fetchCalls.push({ url, body: Buffer.from(init.body).toString('utf8'), sig: init.headers['X-Hub-Signature-256'] });
  return new Response('Accepted', { status: 200 });
}) as unknown as typeof fetch;

// Typebot falso: por padrão não responde nada e fica esperando texto; os testes do bot trocam o roteiro.
const typebotCalls: { url: string; body: any }[] = [];
let typebotScript: (url: string, body: any) => any = () => ({ sessionId: 'sess-padrao', messages: [], input: { type: 'text input' } });
const typebotFetch = (async (url: string, init: any) => {
  const body = JSON.parse(init.body);
  typebotCalls.push({ url, body });
  const r = typebotScript(url, body);
  return new Response(JSON.stringify(r.__status ? { message: 'erro' } : r), { status: r.__status ?? 200 });
}) as unknown as typeof fetch;

const emails: { url: string; body: any; auth: string }[] = [];
let emailFalha = false;
const emailFetch = (async (url: string, init: RequestInit) => {
  emails.push({ url: String(url), body: JSON.parse(String(init.body)), auth: String((init.headers as Record<string, string>).authorization) });
  return emailFalha ? new Response(JSON.stringify({ message: 'domínio não verificado' }), { status: 403 }) : new Response(JSON.stringify({ id: 'em_1' }), { status: 200 });
}) as unknown as typeof fetch;
// Claude falso: cada teste define o roteiro (lista de respostas, uma por chamada).
const claudeCalls: any[] = [];
let claudeRoteiro: any[] = [];
const agenteClient: AgenteClient = {
  beta: {
    messages: {
      create: async (params: any) => {
        claudeCalls.push(structuredClone(params));
        const r = claudeRoteiro.shift();
        if (!r) throw new Error('roteiro do Claude acabou');
        if (r instanceof Error) throw r;
        return r;
      },
    },
  },
};
const app = buildServer({ forward: { fetchImpl: fakeFetch, retryDelaysMs: [] }, typebotFetch, emailFetch, agenteClient });

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate();
  await app.ready();
  auth = await login('admin', 'teste');
  form.cookie = auth;
});
beforeEach(async () => {
  fetchCalls.length = 0;
  typebotCalls.length = 0;
  typebotScript = () => ({ sessionId: 'sess-padrao', messages: [], input: { type: 'text input' } });
  await query('TRUNCATE leads, eventos_webhook RESTART IDENTITY CASCADE');
});
afterAll(async () => {
  await app.close();
  await pool.end();
});

async function receive(payload: any) {
  const raw = JSON.stringify(payload);
  const res = await app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload: raw, headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw) } });
  expect(res.statusCode).toBe(200);
  await vi.waitFor(async () => expect((await one('SELECT repasse FROM eventos_webhook ORDER BY id DESC LIMIT 1'))?.repasse).toBeTruthy());
  return raw;
}

describe('utilitários', () => {
  it('normaliza telefone e valor', () => {
    expect(normalizePhone('(62) 99999-8888')).toBe('5562999998888');
    expect(normalizePhone('+55 62 3333-4444')).toBe('556233334444');
    expect(normalizePhone('123')).toBeNull();
    expect(parseBrl('1.500,50')).toBe(150050);
    expect(parseBrl('R$ 2.000')).toBe(200000);
    expect(parseBrl('99.9')).toBe(9990);
    expect(parseBrl('')).toBeNull();
  });
  it('janela de 24h', () => {
    expect(windowOpen({ ultima_entrada_em: new Date(Date.now() - 3600e3) })).toBe(true);
    expect(windowOpen({ ultima_entrada_em: new Date(Date.now() - 25 * 3600e3) })).toBe(false);
    expect(windowOpen({ ultima_entrada_em: null })).toBe(false);
  });
});

describe('webhook da Meta', () => {
  it('recusa assinatura inválida', async () => {
    const res = await app.inject({ method: 'POST', url: '/webhooks/whatsapp', payload: waPayload('5562999998888', 'oi'), headers: { 'x-hub-signature-256': 'sha256=00' } });
    expect(res.statusCode).toBe(401);
  });

  it('cria o lead, guarda a mensagem e repassa os mesmos bytes ao Make', async () => {
    const raw = await receive(waPayload('5562999998888', 'Quero um orçamento'));
    const lead = await one('SELECT * FROM leads');
    expect(lead).toMatchObject({ wa_id: '5562999998888', nome_perfil: 'Fulano', nao_lidas: 1, ultima_msg_texto: 'Quero um orçamento' });
    expect(fetchCalls).toEqual([{ url: 'https://hook.make.test/abc', body: raw, sig: sign(raw) }]);
    expect((await one('SELECT repasse, processado FROM eventos_webhook')).repasse).toBe('ok');
  });

  it('não duplica mensagem reenviada pela Meta', async () => {
    const p = waPayload('5562999998888', 'oi', 'wamid.X');
    await receive(p);
    await receive(p);
    expect((await query('SELECT * FROM mensagens')).length).toBe(1);
  });

  it('não repassa ao Make quando o bot do lead está pausado', async () => {
    await receive(waPayload('5562999998888', 'oi'));
    await query('UPDATE leads SET repasse_pausado = true');
    fetchCalls.length = 0;
    await receive(waPayload('5562999998888', 'falar com humano'));
    expect(fetchCalls).toHaveLength(0);
    expect((await one('SELECT repasse FROM eventos_webhook ORDER BY id DESC LIMIT 1')).repasse).toBe('pausado');
  });

  it('status de mensagem enviada pela automação vira registro na conversa e o Make completa o texto', async () => {
    const status = { entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.BOT1', recipient_id: '5562999998888', status: 'sent' }] } }] }] };
    await receive(status);
    let msg = await one('SELECT * FROM mensagens');
    expect(msg).toMatchObject({ direcao: 'automacao', texto: null, status: 'sent' });
    const res = await app.inject({ method: 'POST', url: '/api/mensagens', headers: { authorization: 'Bearer token-teste' }, payload: { telefone: '5562999998888', texto: 'Olá! Sou o assistente.', wa_message_id: 'wamid.BOT1' } });
    expect(res.statusCode).toBe(200);
    msg = await one('SELECT * FROM mensagens');
    expect(msg).toMatchObject({ direcao: 'automacao', texto: 'Olá! Sou o assistente.', status: 'sent' });
    expect((await query('SELECT * FROM mensagens')).length).toBe(1);
  });
});

describe('API para o Make', () => {
  it('exige token', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/leads', payload: { telefone: '62999998888' } });
    expect(res.statusCode).toBe(401);
  });

  it('coloca o lead no projeto e etapa pelo nome', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/leads',
      headers: { authorization: 'Bearer token-teste' },
      payload: { telefone: '(62) 99999-8888', nome: 'Maria', projeto: 'guilda', etapa: 'Em conversa', etiquetas: 'quente, site' },
    });
    expect(res.statusCode).toBe(200);
    const l = await one('SELECT l.*, p.nome AS p, e.nome AS e FROM leads l JOIN projetos p ON p.id = l.projeto_id JOIN etapas e ON e.id = l.etapa_id');
    expect(l).toMatchObject({ nome: 'Maria', p: 'Guilda', e: 'Em conversa', etiquetas: ['quente', 'site'] });
  });

  it('avisa quando o projeto não existe', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/leads', headers: { authorization: 'Bearer token-teste' }, payload: { telefone: '62999998888', projeto: 'Nada' } });
    expect(res.statusCode).toBe(404);
  });
});

describe('painel', () => {
  it('pede login e manda para a tela de entrada', async () => {
    const res = await app.inject({ url: '/painel/conversas' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe('/entrar?volta=%2Fpainel%2Fconversas');
    expect((await app.inject({ url: '/painel/conversas/atualizar', headers: { accept: 'application/json' } })).statusCode).toBe(401);
    expect((await app.inject({ url: '/entrar' })).body).toContain('Entrar');
  });

  it('recusa senha errada', async () => {
    expect(await login('admin', 'errada')).toBe('');
  });

  it('bloqueia POST de outro site', async () => {
    const res = await app.inject({ method: 'POST', url: '/painel/leads/novo', headers: { ...form, origin: 'https://malicioso.com' }, payload: 'telefone=62999998888' });
    expect(res.statusCode).toBe(403);
  });

  it('fluxo: lead novo, mensagem simulada, envio, ficha, mover no kanban', async () => {
    const H = { ...form, host: 'localhost:80' };
    let res = await app.inject({ method: 'POST', url: '/painel/demo/receber', headers: H, payload: 'telefone=62988887777&nome=Jo%C3%A3o&texto=Oi%2C+quero+entrar+na+guilda' });
    expect(res.statusCode).toBe(303);
    const lead = await one('SELECT * FROM leads');
    expect(lead.nao_lidas).toBe(1);

    res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: auth } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Oi, quero entrar na guilda');
    expect((await one('SELECT nao_lidas FROM leads')).nao_lidas).toBe(0);

    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/enviar`, headers: H, payload: 'texto=Bem-vindo%21' });
    expect(res.statusCode).toBe(303);
    expect(await one("SELECT direcao, texto, status FROM mensagens WHERE direcao = 'saida'")).toEqual({ direcao: 'saida', texto: 'Bem-vindo!', status: 'simulado' });

    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/ficha`, headers: H, payload: 'nome=Jo%C3%A3o+Silva&valor=1.200%2C00&etiquetas=vip%2C+%23guilda&empresa=&email=&origem=Instagram&observacoes=' });
    expect(res.statusCode).toBe(303);
    expect(await one('SELECT nome, valor_centavos, etiquetas, origem, empresa FROM leads')).toEqual({ nome: 'João Silva', valor_centavos: 120000, etiquetas: ['vip', 'guilda'], origem: 'Instagram', empresa: null });

    const guilda = await one("SELECT id FROM projetos WHERE nome = 'Guilda'");
    const etapas = await query('SELECT id FROM etapas WHERE projeto_id = $1 ORDER BY ordem', [guilda.id]);
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/mover`, headers: H, payload: `destino=${guilda.id}%3A${etapas[2].id}` });
    expect(res.statusCode).toBe(303);
    expect((await one('SELECT etapa_id FROM leads')).etapa_id).toBe(etapas[2].id);

    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/mover`, headers: { ...H, 'content-type': 'application/json', accept: 'application/json' }, payload: { projeto_id: guilda.id, etapa_id: etapas[4].id, posicao: 0 } });
    expect(res.statusCode).toBe(200);

    res = await app.inject({ url: `/painel/projetos/${guilda.id}`, headers: { cookie: auth } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('João Silva');
    expect(res.body).toContain('R$&nbsp;1.200,00'.replace('&nbsp;', ' '));

    const hist = await query('SELECT texto FROM atividades ORDER BY id');
    expect(hist.map((h) => h.texto)).toEqual(['Administrador assumiu a conversa', 'Valor estimado: R$ 1.200,00', 'Entrou no projeto Guilda (Proposta enviada)', 'Etapa: Fechado']);
  });

  it('ordena cards dentro da coluna', async () => {
    const H = { ...form, 'content-type': 'application/json', accept: 'application/json' };
    const guilda = await one("SELECT id FROM projetos WHERE nome = 'Guilda'");
    const novo = await one('SELECT id FROM etapas WHERE projeto_id = $1 ORDER BY ordem LIMIT 1', [guilda.id]);
    const ids: number[] = [];
    for (const n of ['5562900000001', '5562900000002', '5562900000003']) {
      ids.push((await one('INSERT INTO leads (wa_id) VALUES ($1) RETURNING id', [n])).id);
      await app.inject({ method: 'POST', url: `/painel/leads/${ids.at(-1)}/mover`, headers: H, payload: { projeto_id: guilda.id, etapa_id: novo.id } });
    }
    await app.inject({ method: 'POST', url: `/painel/leads/${ids[2]}/mover`, headers: H, payload: { projeto_id: guilda.id, etapa_id: novo.id, posicao: 0 } });
    const ordem = await query('SELECT id FROM leads WHERE etapa_id = $1 ORDER BY posicao', [novo.id]);
    expect(ordem.map((r) => r.id)).toEqual([ids[2], ids[0], ids[1]]);
  });

  it('gerencia projetos e etapas', async () => {
    const H = form;
    let res = await app.inject({ method: 'POST', url: '/painel/projetos/novo', headers: H, payload: 'nome=Sites&cor=%23336699' });
    expect(res.statusCode).toBe(303);
    const p = await one("SELECT * FROM projetos WHERE nome = 'Sites'");
    expect((await query('SELECT * FROM etapas WHERE projeto_id = $1', [p.id])).length).toBe(6);
    res = await app.inject({ method: 'POST', url: `/painel/projetos/${p.id}/etapas`, headers: H, payload: 'nome=Briefing&tipo=aberta' });
    const e = await one("SELECT * FROM etapas WHERE nome = 'Briefing'");
    await app.inject({ method: 'POST', url: `/painel/etapas/${e.id}`, headers: H, payload: 'acao=subir' });
    const ordem = await query('SELECT nome FROM etapas WHERE projeto_id = $1 ORDER BY ordem', [p.id]);
    expect(ordem.map((r) => r.nome).slice(-2)).toEqual(['Briefing', 'Perdido']);
    res = await app.inject({ url: '/painel/configuracoes?aba=projetos', headers: { cookie: auth } });
    expect(res.body).toContain('Briefing');
    await app.inject({ method: 'POST', url: `/painel/projetos/${p.id}`, headers: H, payload: 'acao=excluir' });
    expect(await one("SELECT * FROM projetos WHERE nome = 'Sites'")).toBeUndefined();
  });
});

const rt = (text: string) => ({ type: 'text', content: { type: 'richText', richText: [{ type: 'p', children: [{ text }] }] } });
const botMsgs = () => query("SELECT texto, tipo FROM mensagens WHERE direcao = 'automacao' ORDER BY id");

describe('Typebot direto no CRM', () => {
  it('converte richText para a formatação do WhatsApp', async () => {
    const { richTextToWhatsApp } = await import('../src/crm/typebot.js');
    expect(richTextToWhatsApp([{ type: 'p', children: [{ text: 'Olá ' }, { text: 'Maria', bold: true }, { text: '!' }] }, { type: 'p', children: [{ text: 'Tudo bem?' }] }])).toBe('Olá *Maria*!\nTudo bem?');
  });

  it('casa resposta cortada ou por número com a opção completa', async () => {
    const { matchOption } = await import('../src/crm/typebot.js');
    const op = ['Guilda', 'Central YouTube (painel-Luiz)', 'Outro assunto'];
    expect(matchOption('Central YouTube (pai…', op)).toBe('Central YouTube (painel-Luiz)');
    expect(matchOption('3', op)).toBe('Outro assunto');
    expect(matchOption('guilda', op)).toBe('Guilda');
    expect(matchOption('qualquer coisa', op)).toBe('qualquer coisa');
  });

  it('traduz o aviso de mensagem inválida do Typebot', async () => {
    const { traduzirAvisoTypebot, AVISO_OPCAO_INVALIDA } = await import('../src/crm/typebot.js');
    expect(traduzirAvisoTypebot('Invalid message. Please, try again.')).toBe(AVISO_OPCAO_INVALIDA);
    expect(traduzirAvisoTypebot('invalid message please try again')).toBe(AVISO_OPCAO_INVALIDA);
    expect(traduzirAvisoTypebot('Olá! Escolha uma opção.')).toBe('Olá! Escolha uma opção.');
  });

  it('conversa completa: inicia, mostra menu, continua com a opção e pausa no fim', async () => {
    typebotScript = (url, body) => {
      if (url.endsWith('/startChat')) return { sessionId: 's1', messages: [rt('Olá! Aqui é a JapaX.'), rt('Como posso te chamar?')], input: { type: 'text input' } };
      if (body.message.text === 'Maria') return { messages: [rt('Prazer, Maria! Sobre o que quer falar?')], input: { type: 'choice input', items: [{ content: 'Guilda' }, { content: 'duam' }, { content: 'Central YouTube' }, { content: 'Falar com humano' }] } };
      return { messages: [rt('Pronto! Já avisei a equipe.')] };
    };
    await receive(waPayload('5562999998888', 'oi'));
    await vi.waitFor(async () => expect((await botMsgs()).length).toBe(1));
    expect(typebotCalls[0]).toMatchObject({ url: 'https://typebot.test/api/v1/typebots/japax-atendimento/startChat', body: { prefilledVariables: { telefone: '5562999998888', nome_whatsapp: 'Fulano' } } });
    expect((await botMsgs())[0].texto).toBe('Olá! Aqui é a JapaX.\n\nComo posso te chamar?');

    await receive(waPayload('5562999998888', 'Maria'));
    await vi.waitFor(async () => expect((await botMsgs()).length).toBe(2));
    expect(typebotCalls[1]).toMatchObject({ url: 'https://typebot.test/api/v1/sessions/s1/continueChat', body: { message: { type: 'text', text: 'Maria' } } });
    expect((await botMsgs())[1]).toEqual({ tipo: 'interactive', texto: 'Prazer, Maria! Sobre o que quer falar?\n[opções: Guilda | duam | Central YouTube | Falar com humano]' });

    await receive(waPayload('5562999998888', '2'));
    await vi.waitFor(async () => expect((await botMsgs()).length).toBe(3));
    expect(typebotCalls[2].body.message.text).toBe('duam');
    expect(await one('SELECT p.nome, e.nome AS etapa FROM leads l JOIN projetos p ON p.id = l.projeto_id JOIN etapas e ON e.id = l.etapa_id')).toEqual({ nome: 'duam', etapa: 'Novo' });
    await vi.waitFor(async () => expect((await one('SELECT repasse_pausado FROM leads')).repasse_pausado).toBe(true));
    expect(await one('SELECT * FROM bot_sessoes')).toBeUndefined();

    // Pausado: o bot não responde mais e o Make também não recebe.
    // "Central YouTube" (cortado no menu) também acha o projeto "Central YouTube (painel-Luiz)".
    await query('UPDATE leads SET projeto_id = NULL, etapa_id = NULL');
    await query("INSERT INTO bot_sessoes (lead_id, session_id, opcoes) SELECT id, 's1', '[\"Central YouTube\", \"Outro\"]' FROM leads");
    await query('UPDATE leads SET repasse_pausado = false');
    await receive(waPayload('5562999998888', 'Central YouTube'));
    await vi.waitFor(async () => expect((await one('SELECT p.nome FROM leads l JOIN projetos p ON p.id = l.projeto_id'))?.nome).toBe('Central YouTube (painel-Luiz)'));
    await vi.waitFor(async () => expect((await one('SELECT repasse_pausado FROM leads')).repasse_pausado).toBe(true));

    await receive(waPayload('5562999998888', 'alguém aí?'));
    await new Promise((r) => setTimeout(r, 50));
    expect(typebotCalls).toHaveLength(4);
  });

  it('recomeça o fluxo quando a sessão do Typebot expirou', async () => {
    let n = 0;
    typebotScript = (url) => {
      n++;
      if (url.endsWith('/continueChat')) return { __status: 404 };
      return { sessionId: `s${n}`, messages: [rt('Olá de novo!')], input: { type: 'text input' } };
    };
    await receive(waPayload('5562999998888', 'oi'));
    await vi.waitFor(async () => expect((await botMsgs()).length).toBe(1));
    await receive(waPayload('5562999998888', 'oi de novo'));
    await vi.waitFor(async () => expect((await botMsgs()).length).toBe(2));
    expect(typebotCalls.map((c) => c.url.split('/').pop())).toEqual(['startChat', 'continueChat', 'startChat']);
  });
});

describe('v2: equipe, notas, logos, bot e app', () => {
  it('equipe: cria atendente, transfere conversa com nota e aviso, nota interna não vai ao cliente', async () => {
    let res = await app.inject({ method: 'POST', url: '/painel/usuarios/novo', headers: form, payload: 'nome=Ana+Souza&usuario=ana&senha=senha-da-ana&papel=atendente' });
    expect(res.headers.location).toContain('ok=');
    const ana = await one("SELECT id FROM usuarios WHERE usuario = 'ana'");
    const cookieAna = await login('ana', 'senha-da-ana');
    expect(cookieAna).toMatch(/^crm_sessao=/);

    // admin corrige o nome de outra pessoa da equipe (o cliente vê o primeiro nome); nome vazio não apaga
    await app.inject({ method: 'POST', url: `/painel/usuarios/${ana.id}`, headers: form, payload: 'acao=papel&papel=atendente&nome=teste+ana' });
    expect(await one('SELECT nome, papel FROM usuarios WHERE id = $1', [ana.id])).toEqual({ nome: 'teste ana', papel: 'atendente' });
    await app.inject({ method: 'POST', url: `/painel/usuarios/${ana.id}`, headers: form, payload: 'acao=papel&papel=atendente&nome=+' });
    expect((await one('SELECT nome FROM usuarios WHERE id = $1', [ana.id])).nome).toBe('teste ana');
    res = await app.inject({ method: 'POST', url: `/painel/usuarios/${ana.id}`, headers: form, payload: 'acao=papel&papel=atendente&nome=Ana++Souza' });
    expect(decodeURIComponent(String(res.headers.location))).toContain('Dados salvos');
    expect((await one('SELECT nome FROM usuarios WHERE id = $1', [ana.id])).nome).toBe('Ana Souza');

    // atendente não acessa configurações de admin
    res = await app.inject({ method: 'POST', url: '/painel/projetos/novo', headers: { ...form, cookie: cookieAna }, payload: 'nome=X' });
    expect(res.statusCode).toBe(403);

    const lead = await one("INSERT INTO leads (wa_id, nome, repasse_pausado) VALUES ('5562911112222', 'Cliente', true) RETURNING id");
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/transferir`, headers: form, payload: `para=${ana.id}&nota=quer+or%C3%A7amento` });
    expect(res.headers.location).toContain('ok=');
    expect((await one('SELECT responsavel_id FROM leads WHERE id = $1', [lead.id])).responsavel_id).toBe(ana.id);
    expect(await one('SELECT texto, lido FROM avisos WHERE usuario_id = $1', [ana.id])).toEqual({ texto: 'Administrador transferiu para Ana Souza — "quer orçamento"', lido: false });

    // Ana vê o aviso no início e ele some ao abrir a conversa
    res = await app.inject({ url: '/painel/inicio', headers: { cookie: cookieAna } });
    expect(res.body).toContain('Transferidas para você');
    res = await app.inject({ url: '/painel/conversas?f=minhas', headers: { cookie: cookieAna } });
    expect(res.body).toContain('Cliente');
    await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: cookieAna } });
    expect((await one('SELECT lido FROM avisos WHERE usuario_id = $1', [ana.id])).lido).toBe(true);

    // nota interna
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/nota`, headers: { ...form, cookie: cookieAna }, payload: 'texto=Ligar+amanh%C3%A3' });
    expect(await one("SELECT direcao, texto, usuario_id FROM mensagens WHERE lead_id = $1", [lead.id])).toEqual({ direcao: 'nota', texto: 'Ligar amanhã', usuario_id: ana.id });
    res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: auth } });
    expect(res.body).toContain('Nota interna · Ana Souza');
    expect((await one('SELECT ultima_msg_texto FROM leads WHERE id = $1', [lead.id])).ultima_msg_texto).toBeNull();

    // editar nota: autora e admin podem; outra atendente não
    const nota = await one("SELECT id FROM mensagens WHERE lead_id = $1 AND direcao = 'nota'", [lead.id]);
    const json = { ...form, accept: 'application/json' };
    res = await app.inject({ method: 'POST', url: `/painel/mensagens/${nota.id}/nota`, headers: { ...json, cookie: cookieAna }, payload: 'texto=Ligar+sexta' });
    expect(res.json()).toEqual({ ok: true });
    expect(await one('SELECT texto, editado_em IS NOT NULL AS ed FROM mensagens WHERE id = $1', [nota.id])).toEqual({ texto: 'Ligar sexta', ed: true });
    await app.inject({ method: 'POST', url: '/painel/usuarios/novo', headers: form, payload: 'nome=Bia&usuario=bia&senha=senha-da-bia&papel=atendente' });
    const cookieBia = await login('bia', 'senha-da-bia');
    res = await app.inject({ method: 'POST', url: `/painel/mensagens/${nota.id}/nota`, headers: { ...json, cookie: cookieBia }, payload: 'texto=hack' });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: cookieBia } });
    expect(res.body).not.toContain('data-edit-nota');
    res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: auth } });
    expect(res.body).toContain(`data-edit-nota="${nota.id}"`);
    expect(res.body).toContain('editada');

    // envio pelo painel sem recarregar responde em JSON
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/enviar`, headers: { ...json, cookie: cookieAna }, payload: 'texto=Oi' });
    expect(res.json()).toEqual({ ok: true });
  });

  it('mensagem ao cliente sai com o nome de quem respondeu', async () => {
    const lead = await one("INSERT INTO leads (wa_id, ultima_entrada_em) VALUES ('5562933334444', now()) RETURNING id");
    const logs: string[] = [];
    const spy = vi.spyOn(console, 'log').mockImplementation((...a) => void logs.push(a.join(' ')));
    await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/enviar`, headers: form, payload: 'texto=Oi%2C+tudo+bem%3F' });
    spy.mockRestore();
    expect(logs.join('\n')).toContain('"body":"*Administrador*: Oi, tudo bem?"');
    expect((await one("SELECT texto, usuario_id FROM mensagens WHERE direcao = 'saida'")).texto).toBe('Oi, tudo bem?');
  });

  it('troca de senha exige a atual e derruba outras sessões', async () => {
    await app.inject({ method: 'POST', url: '/painel/usuarios/novo', headers: form, payload: 'nome=Beto&usuario=beto&senha=senha-do-beto' });
    const c1 = await login('beto', 'senha-do-beto');
    const c2 = await login('beto', 'senha-do-beto');
    let res = await app.inject({ method: 'POST', url: '/painel/conta/senha', headers: { ...form, cookie: c1 }, payload: 'atual=errada&nova=nova-senha-1&confirma=nova-senha-1' });
    expect(decodeURIComponent(res.headers.location as string)).toContain('A senha atual não confere');
    res = await app.inject({ method: 'POST', url: '/painel/conta/senha', headers: { ...form, cookie: c1 }, payload: 'atual=senha-do-beto&nova=nova-senha-1&confirma=nova-senha-1' });
    expect(decodeURIComponent(res.headers.location as string)).toContain('Senha trocada');
    expect((await app.inject({ url: '/painel/inicio', headers: { cookie: c2 } })).statusCode).toBe(303); // derrubada
    expect((await app.inject({ url: '/painel/inicio', headers: { cookie: c1 } })).statusCode).toBe(200);
    expect(await login('beto', 'nova-senha-1')).toMatch(/^crm_sessao=/);
    // sair
    res = await app.inject({ method: 'POST', url: '/sair', headers: { ...form, cookie: c1 } });
    expect((await app.inject({ url: '/painel/inicio', headers: { cookie: c1 } })).statusCode).toBe(303);
  });

  it('logo do projeto: sobe, aparece e é recusada se não for imagem', async () => {
    const p = await one("SELECT id FROM projetos WHERE nome = 'Guilda'");
    const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
    const multipart = (mime: string, data: Buffer) => {
      const b = '----x';
      return {
        headers: { ...form, 'content-type': `multipart/form-data; boundary=${b}` },
        payload: Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="logo"; filename="l.png"\r\nContent-Type: ${mime}\r\n\r\n`), data, Buffer.from(`\r\n--${b}--\r\n`)]),
      };
    };
    let res = await app.inject({ method: 'POST', url: `/painel/projetos/${p.id}/logo`, ...multipart('text/html', Buffer.from('<script>')) });
    expect(decodeURIComponent(res.headers.location as string)).toContain('Use uma imagem');
    res = await app.inject({ method: 'POST', url: `/painel/projetos/${p.id}/logo`, ...multipart('image/png', png) });
    expect(decodeURIComponent(res.headers.location as string)).toContain('Logo atualizada');
    res = await app.inject({ url: `/painel/projetos/${p.id}/logo`, headers: { cookie: auth } });
    expect(res.headers['content-type']).toBe('image/png');
    res = await app.inject({ url: '/painel/inicio', headers: { cookie: auth } });
    expect(res.body).toContain(`/painel/projetos/${p.id}/logo?v=1`);
  });

  it('editor do bot: gera o typebot e publica pela API', async () => {
    const rich = toRichText('Olá *Maria*!\nTudo _bem_?');
    expect(rich).toEqual([{ type: 'p', children: [{ text: 'Olá ' }, { text: 'Maria', bold: true }, { text: '!' }] }, { type: 'p', children: [{ text: 'Tudo ' }, { text: 'bem', italic: true }, { text: '?' }] }]);
    const tb = fluxoToTypebot({ boasVindas: 'Oi', perguntaNome: '', textoMenu: 'Olá {{nome}}', opcoes: [{ titulo: 'A', projetoId: 1, resposta: 'Legal' }, { titulo: 'B', projetoId: null, resposta: '' }], mensagemFinal: 'Tchau' });
    expect(JSON.stringify(tb)).toContain('{{nome_whatsapp}}'); // sem pergunta de nome usa o do WhatsApp
    expect(tb.groups.map((g: any) => g.id)).toEqual(['grp_boas_vindas', 'grp_op_0', 'grp_fim']);
    expect(tb.edges.find((e: any) => e.from.itemId === 'itm_1').to.groupId).toBe('grp_fim');

    const guilda = await one("SELECT id FROM projetos WHERE nome = 'Guilda'");
    typebotCalls.length = 0;
    const res = await app.inject({
      method: 'POST',
      url: '/painel/bot',
      headers: form,
      payload: `acao=publicar&boasVindas=Ol%C3%A1!&perguntaNome=Seu+nome%3F&textoMenu=Escolha&n=2&titulo_0=Guilda&projetoId_0=${guilda.id}&resposta_0=&titulo_1=Outro&projetoId_1=&resposta_1=&mensagemFinal=Valeu`,
    });
    // Sem TYPEBOT_API_TOKEN/TYPEBOT_ID nos testes: salva e avisa que não publicou.
    expect(decodeURIComponent(res.headers.location as string)).toContain('Salvo, mas não publicou');
    const page = await app.inject({ url: '/painel/bot', headers: { cookie: auth } });
    expect(page.body).toContain('Escolha');
    expect(page.body).toContain('Configure TYPEBOT_API_TOKEN e TYPEBOT_ID');
  });

  it('opção do menu configurada no painel classifica o lead no projeto escolhido', async () => {
    const duam = await one("SELECT id FROM projetos WHERE nome = 'duam'");
    const { saveFluxo } = await import('../src/crm/fluxo.js');
    await saveFluxo({ fluxo: { boasVindas: 'Oi', perguntaNome: '', textoMenu: 'Menu', opcoes: [{ titulo: 'Quero site', projetoId: duam.id, resposta: '' }], mensagemFinal: 'Tchau' }, publicadoEm: null, erro: null });
    typebotScript = (url) => (url.endsWith('/startChat') ? { sessionId: 'sx', messages: [rt('Menu')], input: { type: 'choice input', items: [{ content: 'Quero site' }] } } : { messages: [rt('Tchau')] });
    await receive(waPayload('5562955556666', 'oi'));
    await vi.waitFor(async () => expect((await botMsgs()).length).toBe(1));
    await receive(waPayload('5562955556666', 'Quero site'));
    await vi.waitFor(async () => expect((await one('SELECT projeto_id FROM leads'))?.projeto_id).toBe(duam.id));
    await query("DELETE FROM configuracoes WHERE chave = 'fluxo_bot'");
  });

  it('app instalável: manifesto, service worker e ícones', async () => {
    const m = await app.inject({ url: '/manifest.webmanifest' });
    expect(JSON.parse(m.body)).toMatchObject({ name: 'JapaX CRM', display: 'standalone', start_url: '/painel/inicio' });
    expect((await app.inject({ url: '/sw.js' })).body).toContain("addEventListener('fetch'");
    expect((await app.inject({ url: '/static/icon-192.png' })).headers['content-type']).toBe('image/png');
    const page = await app.inject({ url: '/painel/inicio', headers: { cookie: auth } });
    const css = page.body.match(/\/static\/app\.\w+\.css/)![0];
    expect((await app.inject({ url: css })).statusCode).toBe(200);
  });

describe('conversa com dono fica só com o dono (e admin)', () => {
  it('outra atendente não vê nem mexe; depois da transferência vê tudo', async () => {
    await app.inject({ method: 'POST', url: '/painel/usuarios/novo', headers: form, payload: 'nome=Gabi&usuario=gabi&senha=senha-da-gabi&papel=atendente' });
    await app.inject({ method: 'POST', url: '/painel/usuarios/novo', headers: form, payload: 'nome=Hugo&usuario=hugo&senha=senha-do-hugo&papel=atendente' });
    const gabi = await one("SELECT id FROM usuarios WHERE usuario = 'gabi'");
    const hugo = await one("SELECT id FROM usuarios WHERE usuario = 'hugo'");
    const cGabi = await login('gabi', 'senha-da-gabi');
    const cHugo = await login('hugo', 'senha-do-hugo');
    const lead = await one("INSERT INTO leads (wa_id, nome, repasse_pausado, nao_lidas, ultima_msg_em) VALUES ('5562955556666', 'Cliente Secreto', true, 2, now()) RETURNING id");
    await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto) VALUES ($1, 'entrada', 'text', 'histórico antigo')", [lead.id]);

    // sem dono: os dois veem
    let res = await app.inject({ url: '/painel/conversas', headers: { cookie: cHugo } });
    expect(res.body).toContain('Cliente Secreto');

    // Gabi responde e vira dona
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/enviar`, headers: { ...form, cookie: cGabi, accept: 'application/json' }, payload: 'texto=Oi' });
    expect(res.json()).toEqual({ ok: true });
    expect((await one('SELECT responsavel_id FROM leads WHERE id = $1', [lead.id])).responsavel_id).toBe(gabi.id);

    // Hugo não vê na lista, nem abre, nem age
    res = await app.inject({ url: '/painel/conversas', headers: { cookie: cHugo } });
    expect(res.body).not.toContain('Cliente Secreto');
    res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: cHugo } });
    expect(res.body).not.toContain('histórico antigo');
    expect(res.body).toContain('Esta conversa está com Gabi');
    res = await app.inject({ url: `/painel/conversas/atualizar?lead=${lead.id}`, headers: { cookie: cHugo, accept: 'application/json' } });
    expect(res.json().msgs).toBeNull();
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/enviar`, headers: { ...form, cookie: cHugo }, payload: 'texto=intromissão' });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/transferir`, headers: { ...form, cookie: cHugo }, payload: `para=${hugo.id}` });
    expect(res.statusCode).toBe(403);

    // admin vê
    res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: auth } });
    expect(res.body).toContain('histórico antigo');

    // Gabi transfere para o Hugo: ele passa a ver o histórico; ela perde o acesso
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/transferir`, headers: { ...form, cookie: cGabi }, payload: `para=${hugo.id}&nota=assume` });
    expect(res.headers.location).toMatch(/^\/painel\/conversas\?ok=/);
    res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: cHugo } });
    expect(res.body).toContain('histórico antigo');
    expect(res.body).toContain('Oi');
    res = await app.inject({ url: '/painel/conversas', headers: { cookie: cGabi } });
    expect(res.body).not.toContain('Cliente Secreto');
  });
});

describe('funil da equipe', () => {
  it('aparece em seção própria, tem visão por atendente e arrastar para alguém transfere', async () => {
    const dev = await one("SELECT id FROM projetos WHERE nome = 'Desenvolvimento' AND tipo = 'equipe'");
    expect(dev).toBeTruthy();
    await receive(waPayload('5562911112222', 'preciso de um sistema'));
    const lead = await one("SELECT id FROM leads WHERE wa_id = '5562911112222'");
    await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/mover`, headers: { ...form, 'content-type': 'application/json', accept: 'application/json' }, payload: JSON.stringify({ projeto_id: dev.id }) });

    let res = await app.inject({ url: `/painel/projetos/${dev.id}`, headers: { cookie: auth } });
    expect(res.body).toContain('Funis da equipe');
    expect(res.body).toContain('Entendendo a necessidade');
    expect(res.body).toContain('Por atendente');
    expect(res.body).not.toContain('class="ptabs"'); // só um funil da equipe: sem abas dos produtos

    res = await app.inject({ url: `/painel/projetos/${dev.id}?ver=atendentes`, headers: { cookie: auth } });
    expect(res.body).toContain('data-ver="atendentes"');
    expect(res.body).toContain('Sem dono');
    const admin = await one("SELECT id FROM usuarios WHERE usuario = 'admin'");
    expect(res.body).toContain(`data-resp="${admin.id}"`);

    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/transferir`, headers: { ...form, 'content-type': 'application/json', accept: 'application/json' }, payload: JSON.stringify({ para: String(admin.id) }) });
    expect(res.json()).toEqual({ ok: true });
    expect((await one('SELECT responsavel_id FROM leads WHERE id = $1', [lead.id])).responsavel_id).toBe(admin.id);
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/transferir`, headers: { ...form, 'content-type': 'application/json', accept: 'application/json' }, payload: JSON.stringify({ para: '' }) });
    expect((await one('SELECT responsavel_id FROM leads WHERE id = $1', [lead.id])).responsavel_id).toBeNull();

    // projeto novo pode ser criado como funil da equipe
    await app.inject({ method: 'POST', url: '/painel/projetos/novo', headers: form, payload: 'nome=Suporte&cor=%23336699&tipo_projeto=equipe' });
    expect((await one("SELECT tipo FROM projetos WHERE nome = 'Suporte'")).tipo).toBe('equipe');
    res = await app.inject({ url: `/painel/projetos/${dev.id}`, headers: { cookie: auth } });
    expect(res.body).toContain('class="ptabs"');
    expect(res.body).toContain('Suporte');
    const sup = await one("SELECT id FROM projetos WHERE nome = 'Suporte'");
    await app.inject({ method: 'POST', url: `/painel/projetos/${sup.id}`, headers: form, payload: 'acao=excluir' });
  });
});

describe('economia', () => {
  it('modelos e esforço escolhidos na página Bot', async () => {
    let res = await app.inject({ url: '/painel/bot', headers: { cookie: auth } });
    expect(res.body).toContain('Modelo para organizar as fichas');
    expect(res.body).toContain('US$ 0,10 / US$ 0,50');
    res = await app.inject({ method: 'POST', url: '/painel/bot/agente', headers: form, payload: 'nome=Assistente+JapaX&sobre=JapaX+faz+sistemas&instrucoes=&organizar=1&modeloAtender=claude-opus-5-5&modeloOrganizar=claude-sonnet-5-5&esforco=high' });
    expect(await getAgente()).toMatchObject({ modeloAtender: 'claude-opus-5-5', modeloOrganizar: 'claude-sonnet-5-5', esforco: 'high' });
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers: form, payload: 'nome=Assistente+JapaX&sobre=JapaX+faz+sistemas&instrucoes=&organizar=1&modeloAtender=gpt&modeloOrganizar=claude-haiku-5-5&esforco=low' });
    expect(await getAgente()).toMatchObject({ modeloAtender: 'claude-opus-5-5', modeloOrganizar: 'claude-haiku-5-5', esforco: 'low' });
    await saveAgente({ ...(await getAgente()), modeloAtender: 'claude-sonnet-5-5' });
  });

  it('custo da IA com o preço do Haiku 5.5', async () => {
    const { custoUsd } = await import('../src/crm/ia-uso.js');
    expect(custoUsd('claude-haiku-5-5', { input_tokens: 1_000_000, output_tokens: 1_000_000 })).toBeCloseTo(0.6);
    expect(custoUsd('claude-sonnet-5-5', { input_tokens: 1_000_000 })).toBeCloseTo(2);
  });

  it('anúncio Clique para WhatsApp e janela de 24h aparecem na conversa', async () => {
    const p = waPayload('5562944443333', 'vi o anúncio');
    (p.entry[0].changes[0].value.messages[0] as any).referral = { source_type: 'ad', source_id: '1', headline: 'Guilda grátis por 7 dias', ctwa_clid: 'abc' };
    await receive(p);
    const lead = await one("SELECT * FROM leads WHERE wa_id = '5562944443333'");
    expect(lead.anuncio_em).toBeTruthy();
    expect(lead.origem).toBe('Anúncio (Clique para WhatsApp)');
    const res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: auth } });
    expect(res.body).toContain('📣 Anúncio: grátis até');
    expect(res.body).toContain('⏱ Janela fecha em 23h');
  });
});

describe('apagar usuário', () => {
  it('admin apaga; conversas voltam para a fila e mensagens ficam', async () => {
    await app.inject({ method: 'POST', url: '/painel/usuarios/novo', headers: form, payload: 'nome=Teste+Apagar&usuario=apagavel&senha=senha-teste-1&papel=atendente' });
    const u = await one("SELECT id FROM usuarios WHERE usuario = 'apagavel'");
    const lead = await one('INSERT INTO leads (wa_id, responsavel_id) VALUES ($1, $2) RETURNING id', ['5562900001111', u.id]);
    await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto, usuario_id) VALUES ($1, 'saida', 'text', 'oi', $2)", [lead.id, u.id]);
    let res = await app.inject({ url: '/painel/configuracoes?aba=usuarios', headers: { cookie: auth } });
    expect(res.body).toContain('value="apagar"');
    res = await app.inject({ method: 'POST', url: `/painel/usuarios/${u.id}`, headers: form, payload: 'acao=apagar' });
    expect(decodeURIComponent(String(res.headers.location))).toContain('Teste Apagar foi apagado');
    expect(await one("SELECT 1 FROM usuarios WHERE usuario = 'apagavel'")).toBeUndefined();
    expect((await one('SELECT responsavel_id FROM leads WHERE id = $1', [lead.id])).responsavel_id).toBeNull();
    expect((await one('SELECT texto, usuario_id FROM mensagens WHERE lead_id = $1', [lead.id]))).toEqual({ texto: 'oi', usuario_id: null });
  });
});

describe('templates na conversa', () => {
  it('lista os aprovados da conta, preenche variáveis e grava o texto no histórico', async () => {
    const meta: { url: string; body?: any }[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      meta.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (String(url).includes('/message_templates')) {
        return new Response(JSON.stringify({ data: [
          { name: 'primeiro_contato', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Olá, {{1}}! Aqui é a JapaX. Sobre {{2}}?' }] },
          { name: 'rascunho', language: 'pt_BR', status: 'PENDING', category: 'MARKETING', components: [{ type: 'BODY', text: 'x' }] },
          { name: 'com_imagem', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'HEADER', format: 'IMAGE' }, { type: 'BODY', text: 'y' }] },
        ] }), { status: 200 });
      }
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.tpl' }] }), { status: 200 });
    });
    const antes = { waba: config.WA_WABA_ID, token: config.WA_ACCESS_TOKEN, phone: config.WA_PHONE_NUMBER_ID };
    Object.assign(config, { WA_WABA_ID: '999', WA_ACCESS_TOKEN: 'tok', WA_PHONE_NUMBER_ID: '123' });
    limparCacheTemplates();
    try {
      const lead = await one("INSERT INTO leads (wa_id, nome) VALUES ('5562977778888', 'Paula Reis') RETURNING id");
      let res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: auth } });
      expect(res.body).toContain('ainda não te mandou mensagem');
      expect(res.body).toContain('value="primeiro_contato|pt_BR"');
      expect(res.body).toContain('data-vars="2"');
      expect(res.body).toContain('data-nome="Paula"');
      expect(res.body).not.toContain('rascunho');
      expect(res.body).not.toContain('com_imagem');

      res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/template`, headers: form, payload: 'template=primeiro_contato%7Cpt_BR&p1=Paula' });
      expect(decodeURIComponent(String(res.headers.location))).toContain('Preencha a variável {{2}}');

      res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/template`, headers: form, payload: 'template=primeiro_contato%7Cpt_BR&p1=Paula&p2=o+site' });
      expect(decodeURIComponent(String(res.headers.location))).toContain('Template enviado');
      const envio = meta.find((m) => m.url.endsWith('/123/messages'))!;
      expect(envio.body.template).toEqual({ name: 'primeiro_contato', language: { code: 'pt_BR' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Paula' }, { type: 'text', text: 'o site' }] }] });
      expect((await one("SELECT texto FROM mensagens WHERE lead_id = $1 AND tipo = 'template'", [lead.id])).texto).toBe('Olá, Paula! Aqui é a JapaX. Sobre o site?');
    } finally {
      Object.assign(config, { WA_WABA_ID: antes.waba, WA_ACCESS_TOKEN: antes.token, WA_PHONE_NUMBER_ID: antes.phone });
      limparCacheTemplates();
      vi.stubGlobal('fetch', real);
    }
  });
});

describe('transmissões e templates', () => {
  it('página de templates mostra status e cria na Meta com exemplos', async () => {
    const meta: { url: string; method?: string; body?: any }[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      meta.push({ url: String(url), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (String(url).includes('/message_templates') && init?.method === 'POST') return new Response(JSON.stringify({ id: '777', status: 'PENDING' }), { status: 200 });
      if (String(url).includes('/message_templates')) {
        return new Response(JSON.stringify({ data: [
          { id: '1', name: 'proposta_pronta', language: 'pt_BR', status: 'PENDING', category: 'UTILITY', components: [{ type: 'BODY', text: 'Oi, {{1}}! Sua proposta do {{2}} está pronta.' }] },
          { id: '2', name: 'recusado', language: 'pt_BR', status: 'REJECTED', rejected_reason: 'INVALID_FORMAT', category: 'MARKETING', components: [{ type: 'BODY', text: 'x' }] },
        ] }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });
    const antes = { waba: config.WA_WABA_ID, token: config.WA_ACCESS_TOKEN };
    Object.assign(config, { WA_WABA_ID: '999', WA_ACCESS_TOKEN: 'tok' });
    limparCacheTemplates();
    try {
      let res = await app.inject({ url: '/painel/templates', headers: { cookie: auth } });
      expect(res.body).toContain('proposta_pronta');
      expect(res.body).toContain('Em análise');
      expect(res.body).toContain('Motivo: INVALID_FORMAT');
      res = await app.inject({ method: 'POST', url: '/painel/templates', headers: form, payload: 'nome=retomar&categoria=MARKETING&idioma=pt_BR&corpo=Oi%2C+%7B%7B1%7D%7D%21+Vamos+continuar%3F&exemplos=' });
      expect(decodeURIComponent(String(res.headers.location))).toContain('Dê um exemplo para cada variável');
      res = await app.inject({ method: 'POST', url: '/painel/templates', headers: form, payload: 'nome=retomar&categoria=MARKETING&idioma=pt_BR&corpo=Oi%2C+%7B%7B1%7D%7D%21+Vamos+continuar%3F&exemplos=Maria' });
      expect(decodeURIComponent(String(res.headers.location))).toContain('mandado para aprovação');
      const cria = meta.find((m) => m.method === 'POST')!;
      expect(cria.url).toContain('/999/message_templates');
      expect(cria.body).toEqual({ name: 'retomar', language: 'pt_BR', category: 'MARKETING', components: [{ type: 'BODY', text: 'Oi, {{1}}! Vamos continuar?', example: { body_text: [['Maria']] } }] });
    } finally {
      Object.assign(config, { WA_WABA_ID: antes.waba, WA_ACCESS_TOKEN: antes.token });
      limparCacheTemplates();
      vi.stubGlobal('fetch', real);
    }
  });

  it('envia o template para o público filtrado, troca {nome} e respeita quem pediu para sair', async () => {
    const enviados: any[] = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).includes('/message_templates')) {
        return new Response(JSON.stringify({ data: [{ id: '1', name: 'novidade_produto', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING', components: [{ type: 'BODY', text: 'Oi, {{1}}! Novidade no {{2}}. Responda SAIR para sair.' }] }] }), { status: 200 });
      }
      const body = JSON.parse(String(init?.body));
      enviados.push(body);
      if (body.to === '5562900000003') return new Response(JSON.stringify({ error: { message: 'número inválido' } }), { status: 400 });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.tx${enviados.length}` }] }), { status: 200 });
    });
    const antes = { waba: config.WA_WABA_ID, token: config.WA_ACCESS_TOKEN, phone: config.WA_PHONE_NUMBER_ID };
    Object.assign(config, { WA_WABA_ID: '999', WA_ACCESS_TOKEN: 'tok', WA_PHONE_NUMBER_ID: '123' });
    limparCacheTemplates();
    try {
      const guilda = await one("SELECT id FROM projetos WHERE nome = 'Guilda'");
      await query(
        `INSERT INTO leads (wa_id, nome, projeto_id, etiquetas) VALUES
          ('5562900000001', 'Ana Paula', $1, '{vip}'), ('5562900000002', NULL, $1, '{}'), ('5562900000003', 'Caio', $1, '{}'),
          ('5562900000004', 'Saiu', $1, '{}'), ('5562900000005', 'Bloq', $1, '{}'), ('5562900000006', 'Outro projeto', NULL, '{}')`,
        [guilda.id],
      );
      await query("UPDATE leads SET optout_em = now() WHERE wa_id = '5562900000004'");
      await query("UPDATE leads SET bloqueado_em = now() WHERE wa_id = '5562900000005'");

      let res = await app.inject({ url: `/painel/transmissoes?projeto=${guilda.id}`, headers: { cookie: auth } });
      expect(res.body).toContain('<b>3</b> contato(s)');
      expect(res.body).toContain('1 pediram para sair');
      expect(res.body).toContain('value="novidade_produto|pt_BR"');

      res = await app.inject({ method: 'POST', url: '/painel/transmissoes', headers: form, payload: `projeto=${guilda.id}&nome=Teste&template=novidade_produto%7Cpt_BR&p1=%7Bnome%7D&p2=Guilda` });
      const tx = await one('SELECT * FROM transmissoes ORDER BY id DESC LIMIT 1');
      expect(res.headers.location).toContain(`/painel/transmissoes/${tx.id}`);
      await vi.waitFor(async () => expect((await one("SELECT status FROM transmissoes WHERE id = $1", [tx.id])).status).toBe('concluida'));

      expect(enviados.map((e) => [e.to, e.template.components[0].parameters[0].text])).toEqual([
        ['5562900000001', 'Ana'],
        ['5562900000002', 'tudo bem'],
        ['5562900000003', 'Caio'],
      ]);
      const ana = await one("SELECT id, responsavel_id, repasse_pausado FROM leads WHERE wa_id = '5562900000001'");
      expect(ana).toMatchObject({ responsavel_id: null, repasse_pausado: false });
      expect((await one("SELECT texto, direcao FROM mensagens WHERE lead_id = $1", [ana.id]))).toEqual({ texto: 'Oi, Ana! Novidade no Guilda. Responda SAIR para sair.', direcao: 'automacao' });
      expect((await query('SELECT status FROM transmissao_envios WHERE transmissao_id = $1 ORDER BY id', [tx.id])).map((r) => r.status)).toEqual(['enviado', 'enviado', 'falhou']);

      // entrega, leitura e resposta aparecem no resumo
      await receive({ object: 'whatsapp_business_account', entry: [{ id: '1', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', statuses: [{ id: 'wamid.tx1', status: 'read', recipient_id: '5562900000001', timestamp: '1' }] } }] }] });
      expect((await one("SELECT status FROM mensagens WHERE wa_message_id = 'wamid.tx1'")).status).toBe('read');
      await receive(waPayload('5562900000001', 'SAIR'));
      res = await app.inject({ url: `/painel/transmissoes/${tx.id}`, headers: { cookie: auth } });
      expect(res.body).toContain('Respondeu');
      expect(res.body).toContain('número inválido');
      expect((await one("SELECT optout_em IS NOT NULL AS saiu FROM leads WHERE id = $1", [ana.id])).saiu).toBe(true);

      // ficha: volta para as transmissões
      await app.inject({ method: 'POST', url: `/painel/leads/${ana.id}/optout`, headers: form, payload: 'sair=0' });
      expect((await one("SELECT optout_em FROM leads WHERE id = $1", [ana.id])).optout_em).toBeNull();
    } finally {
      Object.assign(config, { WA_WABA_ID: antes.waba, WA_ACCESS_TOKEN: antes.token, WA_PHONE_NUMBER_ID: antes.phone });
      limparCacheTemplates();
      vi.stubGlobal('fetch', real);
    }
  });
});

describe('convites por e-mail', () => {
  it('admin convida, e-mail sai pelo Resend, pessoa cria o acesso e entra', async () => {
    emails.length = 0;
    let res = await app.inject({ method: 'POST', url: '/painel/convites', headers: form, payload: 'nome=Carla+Dias&email=Carla%40Exemplo.com&papel=atendente' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('E-mail enviado para <b>carla@exemplo.com</b>');
    expect(emails).toHaveLength(1);
    expect(emails[0].url).toBe('https://api.resend.com/emails');
    expect(emails[0].auth).toBe('Bearer re_teste');
    expect(emails[0].body.to).toEqual(['carla@exemplo.com']);
    expect(emails[0].body.from).toContain('convites@japax01.com.br');
    const link = String(emails[0].body.text).match(/https:\/\/crm\.test\/convite\/[\w-]+/)![0];
    const path = link.replace('https://crm.test', '');

    // aparece como pendente
    res = await app.inject({ url: '/painel/configuracoes?aba=usuarios', headers: { cookie: auth } });
    expect(res.body).toContain('Convites pendentes');
    expect(res.body).toContain('carla@exemplo.com');

    // página pública, sem login
    res = await app.inject({ url: path });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('value="carla"');

    // senhas diferentes
    const h = { 'content-type': 'application/x-www-form-urlencoded', origin: 'http://localhost:80' };
    res = await app.inject({ method: 'POST', url: path, headers: h, payload: 'nome=Carla+Dias&usuario=carla&senha=senha-boa-1&senha2=outra-senha' });
    expect(res.statusCode).toBe(400);
    // de outro site
    res = await app.inject({ method: 'POST', url: path, headers: { ...h, origin: 'https://mal.example' }, payload: 'nome=X&usuario=x&senha=senha-boa-1&senha2=senha-boa-1' });
    expect(res.statusCode).toBe(403);
    // a página do convite não pode esconder a origem do próprio formulário
    expect((await app.inject({ url: path })).headers['referrer-policy']).toBe('same-origin');

    // Chrome do iPhone: Origin "null", sem Referer, mas Sec-Fetch-Site same-origin
    const hNull = { 'content-type': 'application/x-www-form-urlencoded', origin: 'null', 'sec-fetch-site': 'same-origin' };
    res = await app.inject({ method: 'POST', url: path, headers: hNull, payload: 'nome=Carla+Dias&usuario=carla&senha=senha-boa-1&senha2=senha-boa-1' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toContain('/painel/inicio');
    expect(String(res.headers['set-cookie'])).toMatch(/^crm_sessao=/);
    expect(await one("SELECT nome, papel, email FROM usuarios WHERE usuario = 'carla'")).toEqual({ nome: 'Carla Dias', papel: 'atendente', email: 'carla@exemplo.com' });
    expect(await login('carla', 'senha-boa-1')).toMatch(/^crm_sessao=/);

    // link não funciona de novo
    res = await app.inject({ url: path });
    expect(res.statusCode).toBe(410);

    // mesmo e-mail não pode ser convidado de novo
    res = await app.inject({ method: 'POST', url: '/painel/convites', headers: form, payload: 'nome=Carla&email=carla%40exemplo.com' });
    expect(decodeURIComponent(String(res.headers.location))).toContain('Já existe alguém da equipe com esse e-mail');
  });

  it('se o e-mail falha, mostra o link para copiar; atendente não convida', async () => {
    emailFalha = true;
    let res = await app.inject({ method: 'POST', url: '/painel/convites', headers: form, payload: 'nome=Davi&email=davi%40exemplo.com&papel=admin' });
    emailFalha = false;
    expect(res.body).toContain('O e-mail não saiu');
    expect(res.body).toMatch(/https:\/\/crm\.test\/convite\/[\w-]+/);
    expect((await one("SELECT erro_envio FROM convites WHERE email = 'davi@exemplo.com'")).erro_envio).toContain('domínio não verificado');

    const cookieCarla = await login('carla', 'senha-boa-1');
    res = await app.inject({ method: 'POST', url: '/painel/convites', headers: { ...form, cookie: cookieCarla }, payload: 'nome=Eva&email=eva%40exemplo.com' });
    expect(res.statusCode).toBe(403);
  });
});

});

describe('agente de IA', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
  const upload = (pid: number, legenda: string, mime: string) => {
    const b = '----y';
    return app.inject({
      method: 'POST',
      url: `/painel/projetos/${pid}/imagens`,
      headers: { ...form, 'content-type': `multipart/form-data; boundary=${b}` },
      payload: Buffer.concat([
        Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="legenda"\r\n\r\n${legenda}\r\n--${b}\r\nContent-Disposition: form-data; name="imagem"; filename="a.png"\r\nContent-Type: ${mime}\r\n\r\n`),
        png,
        Buffer.from(`\r\n--${b}--\r\n`),
      ]),
    });
  };
  const ligar = (acao: string) => app.inject({ method: 'POST', url: '/painel/bot/agente', headers: form, payload: `acao=${acao}&sobre=JapaX+faz+sistemas&instrucoes=` });

  beforeEach(() => {
    Object.assign(agenteTempos, { esperaMs: 0, pausaBaseMs: 0, msPorLetra: 0 });
    claudeCalls.length = 0;
    claudeRoteiro = [];
  });

  it('quebra respostas em mensagens menores', () => {
    // no máximo 2 mensagens por resposta: cada mensagem enviada conta na cobrança da Meta
    expect(partes('Oi! Tudo bem?\n\nO Guilda liga estúdios e streamers.\n\nQuer saber mais?')).toEqual(['Oi! Tudo bem?', 'O Guilda liga estúdios e streamers.\n\nQuer saber mais?']);
    const longo = 'Frase um bem comprida para encher. '.repeat(12).trim();
    const ps = partes(longo, 120, 10);
    expect(ps.length).toBeGreaterThan(1);
    expect(ps.every((p) => p.length <= 120)).toBe(true);
    expect(partes('Frase um bem comprida para encher. '.repeat(12).trim())).toHaveLength(1);
    expect(partes('a\n\nb\n\nc\n\nd')).toEqual(['a', 'b\n\nc\n\nd']);
  });

  it('é um membro da equipe sem login e aparece em Equipe', async () => {
    const ag = await one("SELECT id, nome, papel FROM usuarios WHERE usuario = 'assistente'");
    expect(ag).toMatchObject({ nome: 'Assistente JapaX', papel: 'agente' });
    expect(await login('assistente', '!')).toBe('');
    const res = await app.inject({ url: '/painel/configuracoes?aba=usuarios', headers: { cookie: auth } });
    expect(res.body).toContain('agente de IA');
    const r2 = await app.inject({ method: 'POST', url: `/painel/usuarios/${ag.id}`, headers: form, payload: 'acao=apagar' });
    expect(decodeURIComponent(r2.headers.location as string)).toContain('página do Bot');
  });

  it('conhecimento e imagens do projeto: salva, sobe, recusa formato errado e remove', async () => {
    const p = await one("SELECT id FROM projetos WHERE nome = 'Guilda'");
    let res = await app.inject({ method: 'POST', url: `/painel/projetos/${p.id}/conhecimento`, headers: form, payload: 'conhecimento=Guilda+%C3%A9+um+app+de+cl%C3%A3s.+Plano+R%24+49%2Fm%C3%AAs.' });
    expect(decodeURIComponent(res.headers.location as string)).toContain('salvo');
    res = await upload(p.id, 'Tela inicial', 'image/webp');
    expect(decodeURIComponent(res.headers.location as string)).toContain('PNG ou JPG');
    res = await upload(p.id, 'Tela inicial', 'image/png');
    expect(decodeURIComponent(res.headers.location as string)).toContain('Imagem adicionada');
    const img = await one('SELECT id, legenda FROM projeto_imagens WHERE projeto_id = $1', [p.id]);
    expect(img.legenda).toBe('Tela inicial');
    res = await app.inject({ url: `/painel/imagens/${img.id}`, headers: { cookie: auth } });
    expect(res.headers['content-type']).toBe('image/png');
    res = await app.inject({ url: '/painel/configuracoes?aba=projetos', headers: { cookie: auth } });
    expect(res.body).toContain('Guilda é um app de clãs');
    expect(res.body).toContain(`/painel/imagens/${img.id}`);
  });

  it('responde com a base dos projetos, classifica, manda imagem e transfere para a equipe', async () => {
    expect((await ligar('ligar')).headers.location).toContain('ok=');
    const p = await one("SELECT id FROM projetos WHERE nome = 'Guilda'");
    const img = await one('SELECT id FROM projeto_imagens WHERE projeto_id = $1', [p.id]);
    const proposta = await one("SELECT id FROM etapas WHERE projeto_id = $1 AND nome = 'Proposta enviada'", [p.id]);

    claudeRoteiro = [
      {
        stop_reason: 'tool_use',
        content: [
          { type: 'text', text: 'Oi, Fulano! O Guilda custa R$ 49 por mês. Olha a tela:' },
          {
            type: 'tool_use',
            id: 't1',
            name: 'atualizar_lead',
            input: { projeto_id: p.id, etapa_id: proposta.id, nome: 'Fulano Silva', empresa: 'Clã X', valor_estimado: 49, anotacao: 'Streamer, quer o plano mensal.', avisar_equipe: true },
          },
          { type: 'tool_use', id: 't2', name: 'enviar_imagens', input: { imagem_ids: [img.id] } },
        ],
      },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Quer que eu chame alguém para montar uma proposta?' }] },
    ];
    await receive(waPayload('5562933334444', 'quanto custa o guilda? tem print?'));
    const lead = await one("SELECT * FROM leads WHERE wa_id = '5562933334444'");
    await vi.waitFor(async () => expect((await query("SELECT 1 FROM mensagens WHERE lead_id = $1 AND direcao = 'automacao'", [lead.id])).length).toBe(3));

    // contexto: conhecimento e imagens do projeto no system (com cache), histórico como user
    const c0 = claudeCalls[0];
    expect(c0.model).toBe('claude-sonnet-5-5'); // padrão mais barato; dá para trocar na página Bot
    expect(c0.output_config).toEqual({ effort: 'low' });
    expect(c0.system[0].text).toContain('Guilda é um app de clãs');
    expect(c0.system[0].text).toContain(`imagem ${img.id}: Tela inicial`);
    expect(c0.system[0].cache_control).toEqual({ type: 'ephemeral' });
    expect(c0.system[0].text).not.toContain('nome="Desenvolvimento"'); // funil da equipe não é produto
    expect(c0.system[1].text).toContain('Observações da equipe: (vazio)');
    expect(c0.system[1].cache_control).toBeUndefined();
    expect(c0.messages).toEqual([{ role: 'user', content: 'quanto custa o guilda? tem print?' }]);
    expect(c0.fallbacks).toBe('default');
    expect(claudeCalls[1].messages.at(-1).content.map((r: any) => r.tool_use_id)).toEqual(['t1', 't2']);

    const msgs = await query("SELECT m.tipo, m.texto, u.nome FROM mensagens m JOIN usuarios u ON u.id = m.usuario_id WHERE m.lead_id = $1 AND m.direcao = 'automacao' ORDER BY m.id", [lead.id]);
    expect(msgs).toEqual([
      { tipo: 'text', texto: 'Oi, Fulano! O Guilda custa R$ 49 por mês. Olha a tela:', nome: 'Assistente JapaX' },
      { tipo: 'image', texto: 'Tela inicial', nome: 'Assistente JapaX' },
      { tipo: 'text', texto: 'Quer que eu chame alguém para montar uma proposta?', nome: 'Assistente JapaX' },
    ]);
    const l2 = await one('SELECT projeto_id, etapa_id, nome, empresa, valor_centavos::int AS v, origem, responsavel_id, repasse_pausado FROM leads WHERE id = $1', [lead.id]);
    expect(l2).toEqual({ projeto_id: p.id, etapa_id: proposta.id, nome: 'Fulano Silva', empresa: 'Clã X', v: 4900, origem: 'WhatsApp (agente)', responsavel_id: null, repasse_pausado: false });
    expect(await one("SELECT texto FROM mensagens WHERE lead_id = $1 AND direcao = 'nota'", [lead.id])).toEqual({ texto: 'Streamer, quer o plano mensal.' });
    expect((await one("SELECT texto FROM avisos WHERE lead_id = $1 AND texto LIKE '%(agente): Streamer%'", [lead.id]))?.texto).toBeTruthy();
    // etapa só anda para frente e nunca para fechado/perdido
    expect(claudeCalls[0].system[0].text).toContain(`Proposta enviada (etapa ${proposta.id})`);
    expect(claudeCalls[0].system[0].text).not.toContain('Fechado (etapa');

    // segunda mensagem: histórico com a resposta anterior; agente transfere
    claudeRoteiro = [
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't3', name: 'transferir_para_equipe', input: { motivo: 'Quer proposta do Guilda para 3 clãs' } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Combinado! Alguém da equipe continua com você por aqui.' }] },
    ];
    await receive(waPayload('5562933334444', 'quero sim'));
    await vi.waitFor(async () => expect((await one('SELECT repasse_pausado FROM leads WHERE id = $1', [lead.id])).repasse_pausado).toBe(true));
    await vi.waitFor(async () => expect(claudeCalls.length).toBe(4));
    expect(claudeCalls[2].messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(await one("SELECT texto FROM avisos WHERE lead_id = $1 AND texto LIKE '%passou%' AND usuario_id = (SELECT id FROM usuarios WHERE usuario = 'admin')", [lead.id])).toEqual({
      texto: 'Assistente (agente) passou para a equipe — "Quer proposta do Guilda para 3 clãs"',
    });
    // transferido vai para o funil da equipe, com o produto de origem como etiqueta
    const dev = await one("SELECT id FROM projetos WHERE nome = 'Desenvolvimento' AND tipo = 'equipe'");
    const novoPedido = await one("SELECT id FROM etapas WHERE projeto_id = $1 AND nome = 'Novo pedido'", [dev.id]);
    expect(await one('SELECT projeto_id, etapa_id, etiquetas FROM leads WHERE id = $1', [lead.id])).toEqual({ projeto_id: dev.id, etapa_id: novoPedido.id, etiquetas: ['Guilda'] });

    // pausado: a próxima mensagem não chama o Claude
    await receive(waPayload('5562933334444', 'oi?'));
    await new Promise((r) => setTimeout(r, 50));
    expect(claudeCalls.length).toBe(4);

    // painel mostra quem respondeu e a conversa aparece na fila sem dono
    const res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: auth } });
    expect(res.body).toContain('✨ Assistente');
  });

  it('se o Claude falhar, a conversa vai para a equipe; resposta humana para o agente', async () => {
    claudeRoteiro = [new Error('credit balance is too low')];
    await receive(waPayload('5562955556666', 'oi'));
    const lead = await one("SELECT id FROM leads WHERE wa_id = '5562955556666'");
    await vi.waitFor(async () => expect((await one('SELECT repasse_pausado FROM leads WHERE id = $1', [lead.id])).repasse_pausado).toBe(true));
    expect((await one("SELECT texto FROM atividades WHERE lead_id = $1 AND tipo = 'transferencia'", [lead.id])).texto).toContain('credit balance');

    // outro lead: pessoa da equipe responde antes, o agente não entra
    await receive(waPayload('5562977778888', 'oi'));
    const l2 = await one("SELECT id FROM leads WHERE wa_id = '5562977778888'");
    claudeRoteiro = [];
    await app.inject({ method: 'POST', url: `/painel/leads/${l2.id}/enviar`, headers: form, payload: 'texto=Oi%2C+aqui+%C3%A9+o+Japa' });
    expect(await one('SELECT responsavel_id IS NOT NULL AS dono, repasse_pausado FROM leads WHERE id = $1', [l2.id])).toEqual({ dono: true, repasse_pausado: true });
  });

  it('nome do agente editável na página Bot', async () => {
    let res = await app.inject({ method: 'POST', url: '/painel/bot/agente', headers: form, payload: 'nome=Yukie+JapaX&sobre=JapaX+faz+sistemas&instrucoes=' });
    expect(res.headers.location).toContain('ok=');
    expect((await one("SELECT nome FROM usuarios WHERE papel = 'agente'")).nome).toBe('Yukie JapaX');
    res = await app.inject({ url: '/painel/bot', headers: { cookie: auth } });
    expect(res.body).toContain('Ele assina como *Yukie*');
    await app.inject({ method: 'POST', url: '/painel/bot/agente', headers: form, payload: 'nome=Assistente+JapaX' });
  });

  it('limpar conversa de teste e apagar contato (só admin)', async () => {
    const lead = await one("INSERT INTO leads (wa_id, nome) VALUES ('5562900001111', 'Teste') RETURNING id");
    await query("INSERT INTO mensagens (lead_id, direcao, texto) VALUES ($1, 'entrada', 'oi'), ($1, 'nota', 'x')", [lead.id]);
    await query("INSERT INTO atividades (lead_id, tipo, texto) VALUES ($1, 'projeto', 'y')", [lead.id]);
    await app.inject({ method: 'POST', url: '/painel/usuarios/novo', headers: form, payload: 'nome=Caio&usuario=caio&senha=senha-do-caio&papel=atendente' });
    const cookieCaio = await login('caio', 'senha-do-caio');
    let res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/limpar`, headers: { ...form, cookie: cookieCaio }, payload: 'acao=limpar' });
    expect(res.statusCode).toBe(403);
    res = await app.inject({ url: `/painel/conversas?lead=${lead.id}`, headers: { cookie: auth } });
    expect(res.body).toContain('Limpar mensagens');
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/limpar`, headers: form, payload: 'acao=limpar' });
    expect(decodeURIComponent(res.headers.location as string)).toContain('Conversa limpa');
    expect((await query('SELECT 1 FROM mensagens WHERE lead_id = $1', [lead.id])).length).toBe(0);
    expect((await query('SELECT 1 FROM atividades WHERE lead_id = $1', [lead.id])).length).toBe(0);
    expect(await one('SELECT 1 AS ok FROM leads WHERE id = $1', [lead.id])).toEqual({ ok: 1 });
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/limpar`, headers: form, payload: 'acao=contato' });
    expect(res.headers.location).toContain('/painel/conversas');
    expect(await one('SELECT 1 FROM leads WHERE id = $1', [lead.id])).toBeUndefined();
    await ligar('desligar');
  });
});

describe('notificações push', () => {
  it('inscreve o aparelho, notifica mensagem nova, respeita preferências e remove aparelho que saiu', async () => {
    const { setPushSender, limparAgrupamento } = await import('../src/crm/push.js');
    limparAgrupamento();
    const enviados: { endpoint: string; p: any }[] = [];
    let falhar410 = false;
    setPushSender(async (sub, payload) => {
      if (falhar410) throw Object.assign(new Error('gone'), { statusCode: 410 });
      enviados.push({ endpoint: sub.endpoint, p: JSON.parse(payload) });
    });
    const json = { ...form, 'content-type': 'application/json', accept: 'application/json' };
    let res = await app.inject({ url: '/painel/configuracoes?aba=app', headers: { cookie: auth } });
    expect(res.body).toMatch(/data-chave="[A-Za-z0-9_-]{40,}"/);
    const sub = { endpoint: 'https://push.test/abc', keys: { p256dh: 'p', auth: 'a' } };
    res = await app.inject({ method: 'POST', url: '/painel/push/inscrever', headers: json, payload: JSON.stringify({ subscription: sub, prefs: { agente: false } }) });
    expect(res.json()).toEqual({ ok: true, prefs: { mensagens: true, agente: false, avisos: true } });
    res = await app.inject({ method: 'POST', url: '/painel/push/inscrever', headers: json, payload: JSON.stringify({ subscription: { endpoint: 'javascript:x' } }) });
    expect(res.statusCode).toBe(400);

    await receive(waPayload('5562944445555', 'quero saber do guilda'));
    await vi.waitFor(() => expect(enviados.length).toBe(1));
    const lead = await one("SELECT id FROM leads WHERE wa_id = '5562944445555'");
    expect(enviados[0]).toEqual({ endpoint: sub.endpoint, p: { title: 'Fulano', body: 'quero saber do guilda', url: `/painel/conversas?lead=${lead.id}`, tag: `lead-${lead.id}` } });

    // mensagens seguidas da mesma conversa viram uma notificação só
    await receive(waPayload('5562944445555', 'oi?'));
    await new Promise((r) => setTimeout(r, 30));
    expect(enviados.length).toBe(1);

    // preferência desligada: notificações de funil não chegam
    const { notificar } = await import('../src/crm/push.js');
    await notificar({ tipo: 'agente', leadId: lead.id, titulo: 'x', corpo: 'y', url: '/' });
    expect(enviados.length).toBe(1);

    // teste e aparelho que saiu (410) é removido
    await app.inject({ method: 'POST', url: '/painel/push/teste', headers: json, payload: '{}' });
    expect(enviados.at(-1)!.p.body).toContain('Notificações ativadas');
    falhar410 = true;
    await app.inject({ method: 'POST', url: '/painel/push/teste', headers: json, payload: '{}' });
    expect(await one('SELECT 1 FROM push_inscricoes WHERE endpoint = $1', [sub.endpoint])).toBeUndefined();
    setPushSender(undefined);
  });
});

describe('arquivar, bloquear e áudio', () => {
  const H = () => ({ ...form, host: 'localhost:80' });
  const lista = async (f = '') => (await app.inject({ url: `/painel/conversas${f}`, headers: { cookie: auth } })).body;

  it('arquivar tira da lista e a conversa volta quando o cliente escreve', async () => {
    await receive(waPayload('5562977776666', 'oi', 'wamid.ARQ1'));
    const lead = (await one<{ id: number }>("SELECT id FROM leads WHERE wa_id = '5562977776666'"))!;
    let res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/arquivar`, headers: H(), payload: 'acao=arquivar' });
    expect(res.statusCode).toBe(303);
    expect(await lista()).not.toContain(`lead=${lead.id}"`);
    expect(await lista('?f=arquivadas')).toContain(`lead=${lead.id}"`);
    await receive(waPayload('5562977776666', 'voltei', 'wamid.ARQ2'));
    expect((await one<{ arquivado_em: Date | null }>('SELECT arquivado_em FROM leads WHERE id = $1', [lead.id]))!.arquivado_em).toBeNull();
    expect(await lista()).toContain(`lead=${lead.id}"`);
  });

  it('bloquear ignora as mensagens do número e não repassa ao Make', async () => {
    await receive(waPayload('5562966665555', 'promoção TIM', 'wamid.BLQ1'));
    const lead = (await one<{ id: number }>("SELECT id FROM leads WHERE wa_id = '5562966665555'"))!;
    const res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/bloquear`, headers: H(), payload: 'acao=bloquear' });
    expect(res.statusCode).toBe(303);
    expect(decodeURIComponent(res.headers.location as string)).toContain('bloqueado no CRM');
    fetchCalls.length = 0;
    await receive(waPayload('5562966665555', 'promoção TIM de novo', 'wamid.BLQ2'));
    expect(await one("SELECT 1 FROM mensagens WHERE wa_message_id = 'wamid.BLQ2'")).toBeUndefined();
    expect(fetchCalls.length).toBe(0);
    expect(await lista()).not.toContain(`lead=${lead.id}"`);
    expect(await lista('?f=bloqueadas')).toContain(`lead=${lead.id}"`);
    await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/bloquear`, headers: H(), payload: 'acao=desbloquear' });
    await receive(waPayload('5562966665555', 'oi', 'wamid.BLQ3'));
    expect(await one("SELECT 1 FROM mensagens WHERE wa_message_id = 'wamid.BLQ3'")).toBeTruthy();
  });

  it('áudio gravado no painel vira OGG/Opus (mensagem de voz)', async () => {
    const { execFileSync } = await import('node:child_process');
    let webm: Buffer;
    try {
      webm = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libopus', '-f', 'webm', 'pipe:1']);
    } catch {
      return; // sem ffmpeg nesta máquina
    }
    await receive(waPayload('5562955554444', 'oi', 'wamid.AUD1'));
    const lead = (await one<{ id: number }>("SELECT id FROM leads WHERE wa_id = '5562955554444'"))!;
    const b = 'XaudioX';
    const payload = Buffer.concat([
      Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="voz"\r\n\r\n1\r\n--${b}\r\nContent-Disposition: form-data; name="arquivo"; filename="audio.webm"\r\nContent-Type: audio/webm;codecs=opus\r\n\r\n`),
      webm,
      Buffer.from(`\r\n--${b}--\r\n`),
    ]);
    const res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/enviar`, headers: { ...H(), accept: 'application/json', 'content-type': `multipart/form-data; boundary=${b}` }, payload });
    expect(res.json()).toEqual({ ok: true });
    const m = await one<{ tipo: string; midia_mime: string }>("SELECT tipo, midia_mime FROM mensagens WHERE lead_id = $1 AND direcao = 'saida'", [lead.id]);
    expect(m).toEqual({ tipo: 'audio', midia_mime: 'audio/ogg' });
  });
});

describe('IA organiza conversas da equipe', () => {
  it('lê a conversa, preenche a ficha e pode marcar fechado, sem falar com o cliente', async () => {
    claudeCalls.length = 0;
    const p = (await one<{ id: number }>("SELECT id FROM projetos WHERE nome = 'Guilda'"))!;
    const fechado = (await one<{ id: number }>("SELECT id FROM etapas WHERE projeto_id = $1 AND tipo = 'ganho'", [p.id]))!;
    const admin = (await one<{ id: number }>("SELECT id FROM usuarios WHERE usuario = 'admin'"))!;
    const lead = (await one<{ id: number }>(
      "INSERT INTO leads (wa_id, nome_perfil, repasse_pausado, responsavel_id, ultima_msg_em) VALUES ('5562944443333', 'Rô', true, $1, now() - interval '1 hour') RETURNING id",
      [admin.id],
    ))!;
    await query(
      `INSERT INTO mensagens (lead_id, direcao, texto, usuario_id, criado_em) VALUES
       ($1, 'entrada', 'Oi, sou a Rosa da Pixel Forge, quero 3 lives', NULL, now() - interval '2 hour'),
       ($1, 'saida', 'Fechado então, R$ 900, te mando o Pix', $2, now() - interval '1 hour')`,
      [lead.id, admin.id],
    );
    await query("UPDATE leads SET observacoes = 'Falou por telefone: quer nota fiscal em nome da empresa' WHERE id = $1", [lead.id]);
    claudeRoteiro = [
      {
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'o1', name: 'atualizar_lead', input: { projeto_id: p.id, etapa_id: 0, nome: 'Rosa', empresa: 'Pixel Forge', valor_estimado: 900, anotacao: 'Fechou 3 lives por R$ 900.', avisar_equipe: true } }],
      },
      {
        stop_reason: 'tool_use',
        content: [{ type: 'tool_use', id: 'o2', name: 'atualizar_lead', input: { projeto_id: p.id, etapa_id: fechado.id, nome: '', empresa: '', valor_estimado: 0, anotacao: '', avisar_equipe: false } }],
      },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Pronto.' }] },
    ];
    const res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/organizar`, headers: { ...form, host: 'localhost:80' } });
    expect(decodeURIComponent(res.headers.location as string)).toContain('organizou a ficha');
    // só a ferramenta de ficha; a conversa vai como transcrição com quem falou
    expect(claudeCalls[0].tools.map((t: any) => t.name)).toEqual(['atualizar_lead', 'marcar_nao_lead']);
    // organizar roda no Haiku, sem fallback (a API recusa fallbacks nesse modelo)
    expect(claudeCalls[0].model).toBe('claude-haiku-5-5');
    expect(claudeCalls[0].fallbacks).toBeUndefined();
    expect(claudeCalls[0].betas).toBeUndefined();
    expect(claudeCalls[0].messages[0].content).toContain('(equipe): Fechado então');
    expect(claudeCalls[0].messages[0].content).toContain('Observações da equipe: Falou por telefone');
    const l = await one('SELECT projeto_id, etapa_id, nome, empresa, valor_centavos::int AS v, organizado_em IS NOT NULL AS org FROM leads WHERE id = $1', [lead.id]);
    expect(l).toEqual({ projeto_id: p.id, etapa_id: fechado.id, nome: 'Rosa', empresa: 'Pixel Forge', v: 90000, org: true });
    expect(await one("SELECT 1 FROM mensagens WHERE lead_id = $1 AND direcao = 'automacao'", [lead.id])).toBeUndefined();
    expect(await one('SELECT 1 FROM avisos WHERE lead_id = $1', [lead.id])).toBeUndefined();

    // automático: já organizada, só volta quando a equipe escrever de novo
    claudeRoteiro = [];
    const antes = claudeCalls.length;
    organizarTempos.paradaMs = 0;
    await saveAgente({ ...(await getAgente()), organizar: true });
    expect(await organizarPendentes()).toBe(0);
    await query("INSERT INTO mensagens (lead_id, direcao, texto, usuario_id, criado_em) VALUES ($1, 'saida', 'Pix recebido!', $2, now())", [lead.id, admin.id]);
    claudeRoteiro = [{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Nada a mudar.' }] }];
    expect(await organizarPendentes()).toBe(1);
    expect(claudeCalls.length).toBe(antes + 1);
  });
});

describe('cartões de contato', () => {
  it('mostra o cartão compartilhado e abre conversa com os dados dele', async () => {
    const payload = waPayload('5562922221111', '', 'wamid.CARD1');
    payload.entry[0].changes[0].value.messages[0] = {
      id: 'wamid.CARD1',
      from: '5562922221111',
      timestamp: String(Math.floor(Date.now() / 1000)),
      type: 'contacts',
      contacts: [{ name: { formatted_name: 'Carla Mendes' }, phones: [{ phone: '+55 62 98888-7777', wa_id: '5562988887777', type: 'CELL' }], emails: [{ email: 'carla@estudio.com' }], org: { company: 'Estúdio Nébula' } }],
    } as any;
    await receive(payload);
    const origem = (await one<{ id: number }>("SELECT id FROM leads WHERE wa_id = '5562922221111'"))!;
    const m = (await one<{ id: number; texto: string }>("SELECT id, texto FROM mensagens WHERE wa_message_id = 'wamid.CARD1'"))!;
    expect(m.texto).toBe('👤 Carla Mendes');
    const html = (await app.inject({ url: `/painel/conversas?lead=${origem.id}`, headers: { cookie: auth } })).body;
    expect(html).toContain('Estúdio Nébula');
    expect(html).toContain(`/painel/mensagens/${m.id}/contato/0`);

    const res = await app.inject({ method: 'POST', url: `/painel/mensagens/${m.id}/contato/0`, headers: { ...form, host: 'localhost:80' } });
    expect(res.statusCode).toBe(303);
    const novo = await one('SELECT id, nome, empresa, email, origem FROM leads WHERE wa_id = $1', ['5562988887777']);
    expect(novo).toMatchObject({ nome: 'Carla Mendes', empresa: 'Estúdio Nébula', email: 'carla@estudio.com', origem: 'Indicação de Fulano' });
    expect(res.headers.location).toContain(`lead=${novo.id}`);
  });
});

describe('não é lead', () => {
  it('sai do funil, bot não responde e a IA pode marcar ao organizar', async () => {
    const H = { ...form, host: 'localhost:80' };
    const p = (await one<{ id: number }>("SELECT id FROM projetos WHERE nome = 'Guilda'"))!;
    const lead = (await one<{ id: number }>("INSERT INTO leads (wa_id, nome_perfil, projeto_id, etapa_id, ultima_msg_em) VALUES ('5562911110000', 'Ofertas', $1, (SELECT id FROM etapas WHERE projeto_id = $1 ORDER BY ordem LIMIT 1), now()) RETURNING id", [p.id]))!;
    let res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/nao-lead`, headers: H, payload: 'acao=nao_lead' });
    expect(res.statusCode).toBe(303);
    expect(await one('SELECT projeto_id, etapa_id, nao_lead_em IS NOT NULL AS nl, repasse_pausado FROM leads WHERE id = $1', [lead.id])).toEqual({ projeto_id: null, etapa_id: null, nl: true, repasse_pausado: true });
    expect((await app.inject({ url: '/painel/conversas?f=nao_lead', headers: { cookie: auth } })).body).toContain(`lead=${lead.id}"`);
    res = await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/nao-lead`, headers: H, payload: 'acao=lead' });
    expect((await one('SELECT nao_lead_em FROM leads WHERE id = $1', [lead.id]))!.nao_lead_em).toBeNull();

    // observação salva pede organização; a IA marca como não é lead
    await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/ficha`, headers: H, payload: 'nome=&empresa=&email=&origem=&valor=&etiquetas=&observacoes=Bot+de+propaganda+da+operadora' });
    expect((await one<{ p: boolean }>('SELECT organizar_pedido_em IS NOT NULL AS p FROM leads WHERE id = $1', [lead.id]))!.p).toBe(true);
    await saveAgente({ ...(await getAgente()), organizar: true });
    organizarTempos.pedidoMs = 0;
    claudeCalls.length = 0;
    claudeRoteiro = [
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'n1', name: 'marcar_nao_lead', input: { motivo: 'bot de propaganda' } }] },
      { stop_reason: 'end_turn', content: [] },
    ];
    expect(await organizarPendentes()).toBe(1);
    expect(claudeCalls[0].messages[0].content).toContain('Bot de propaganda da operadora');
    expect(await one('SELECT nao_lead_motivo FROM leads WHERE id = $1', [lead.id])).toEqual({ nao_lead_motivo: 'bot de propaganda' });
    expect(await organizarPendentes()).toBe(0);
  });
});

describe('consumo da IA', () => {
  it('soma o custo das chamadas e mostra o saldo estimado só para admin', async () => {
    const H = { ...form, host: 'localhost:80' };
    await query('TRUNCATE ia_uso');
    let res = await app.inject({ method: 'POST', url: '/painel/ia/saldo', headers: H, payload: 'saldo=10%2C00&alerta=9,99' });
    expect(decodeURIComponent(res.headers.location as string)).toContain('Saldo da IA atualizado');
    const lead = (await one<{ id: number }>("INSERT INTO leads (wa_id, observacoes) VALUES ('5562900001111', 'quer o Guilda') RETURNING id"))!;
    claudeRoteiro = [{ stop_reason: 'end_turn', model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 100000, cache_creation_input_tokens: 0 }, content: [] }];
    await app.inject({ method: 'POST', url: `/painel/leads/${lead.id}/organizar`, headers: H });
    // 1000×4 + 1000×20 + 100000×0,2 = 44.000 / 1M = US$ 0,044
    await vi.waitFor(async () => expect(Number((await one<{ c: string }>('SELECT sum(custo_usd) AS c FROM ia_uso'))!.c)).toBeCloseTo(0.044, 6));
    const html = (await app.inject({ url: '/painel/inicio', headers: { cookie: auth } })).body;
    expect(html).toContain('Créditos da IA');
    expect(html).toContain('US$ 9,96'); // 10 − 0,044
    // abaixo do alerta: avisa uma vez
    await vi.waitFor(async () => expect((await one<{ valor: any }>("SELECT valor FROM configuracoes WHERE chave = 'ia_saldo'"))!.valor.avisadoEm).toBeTruthy());
  });
});
