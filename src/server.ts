import { timingSafeEqual } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import { z } from 'zod';
import { config } from './config.js';
import { one, query } from './db.js';
import { notificar } from './crm/push.js';
import { displayName, type Lead } from './crm/leads.js';
import { applyStatus, logActivity, moveLead, normalizePhone, blockedNumbers, pausedNumbers, recordIncoming, recordOutgoing, upsertLead } from './crm/leads.js';
import { forwardWebhook } from './crm/forward.js';
import { handleWithTypebot, resetBotSession } from './crm/typebot.js';
import { botAtivo } from './crm/fluxo.js';
import { agenteAtivo, handleWithAgente, setAgenteClient, type AgenteClient } from './crm/agente.js';
import { painelRoutes } from './painel/routes.js';
import { configuracoesRoutes } from './painel/configuracoes.js';
import { botRoutes } from './painel/bot.js';
import { convitesAdminRoutes, convitePublicoRoutes } from './painel/convites.js';
import { pwaRoutes } from './painel/pwa.js';
import { transmissoesRoutes } from './painel/transmissoes.js';
import { condominioRoutes } from './painel/condominio.js';
import { condominio } from './perfil.js';
import { retomarConversaEncerrada } from './crm/retorno.js';
import { BOTAO_CHAMADO, confirmarAoMorador, criarChamado, enviarFormularioChamado, lerChamado, resumoChamado } from './crm/chamados.js';
import { BOTAO_CORRIGIR_CADASTRO, BOTAO_OUTRA_VAGA, BOTAO_VAGA, consultarVaga, enviarCadastroPedido, enviarFormularioVaga, lerCadastro, lerVaga, registrarCadastro, responderVaga, resumoCadastro, resumoVaga, talvezPedirCadastro, tipoFormulario } from './crm/moradores.js';
import { PALAVRAS_SAIR, registrarSaida } from './crm/transmissoes.js';
import { BOTAO_WIFI, enviarWifi, falarComSetor, PEDE_VOLTAR_MENU, setorDoBotao, voltarAoMenu } from './crm/assistente.js';
import { typebotPadrao } from './crm/typebot.js';

/** Morador pediu o menu escrevendo: o Typebot começa do início. */
const PEDE_MENU = /^\s*(menu|menu principal|in[ií]cio|voltar ao in[ií]cio|voltar ao menu)\s*[.!]*\s*$/i;
import { verifyMetaSignature } from './whatsapp/client.js';
import { parseMessages, parseStatuses } from './whatsapp/webhook.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

/** Processa um webhook da Meta já gravado: guarda mensagens/status e repassa ao Make. */
export async function processWebhook(
  eventId: number,
  body: any,
  rawBody: Buffer,
  signature: string | undefined,
  forwardOpts = {},
  typebotFetch: typeof fetch = fetch,
) {
  const todas = parseMessages(body);
  const statuses = parseStatuses(body);

  // Contatos bloqueados: a mensagem fica só no log de eventos (não entra na conversa, não notifica, não vai para bot nem Make).
  const bloqueados = await blockedNumbers([...new Set(todas.map((m) => m.from))]);
  const messages = todas.filter((m) => !bloqueados.has(m.from));

  // Repasse primeiro, em paralelo, para o Typebot responder sem atraso.
  const senders = [...new Set(messages.map((m) => m.from))];
  const paused = todas.length > 0 && (senders.length === 0 || (await pausedNumbers(senders)).size === senders.length);
  const forwarding = forwardWebhook(eventId, rawBody, signature, { paused, ...forwardOpts });

  let erro: string | null = null;
  try {
    for (const m of messages) {
      // Formulários (WhatsApp Flow): chamado vira chamado no painel; vaga é respondida com a vaga do apartamento;
      // cadastro liga o morador ao apartamento (a confirmar). A conversa mostra o resumo no lugar de "[resposta de formulário]".
      const tipoForm = condominio && m.formulario ? tipoFormulario(m.formulario) : undefined;
      const chamado = tipoForm === 'chamado' ? lerChamado(m.formulario!) : undefined;
      const cadastro = tipoForm === 'cadastro' ? lerCadastro(m.formulario!) : undefined;
      if (chamado) m.text = resumoChamado(chamado);
      if (cadastro) m.text = resumoCadastro(cadastro);
      if (tipoForm === 'vaga') m.text = resumoVaga(lerVaga(m.formulario!));
      const rec = await recordIncoming(m);
      const { inserted } = rec;
      // Conversa pausada que já tinha acabado (equipe sem falar há horas): volta para o assistente na hora.
      let lead = inserted && condominio && m.type !== 'reaction' ? await retomarConversaEncerrada(rec.lead) : rec.lead;
      // Botão "Voltar ao menu" (vai em toda transferência): sai da fila da equipe e o bot volta na hora.
      const voltouMenu =
        inserted && condominio && m.type === 'interactive' && !!m.text && PEDE_VOLTAR_MENU.test(m.text) && (lead.repasse_pausado || !!lead.responsavel_id) && !lead.bloqueado_em && !lead.nao_lead_em;
      if (voltouMenu) lead = await voltarAoMenu(lead);
      if (inserted && chamado) {
        const c = await criarChamado({ ...chamado, leadId: lead.id, origem: 'whatsapp' });
        await confirmarAoMorador(lead, c);
      }
      if (inserted && cadastro) await registrarCadastro(lead, cadastro);
      if (inserted && tipoForm === 'vaga') await responderVaga(lead, m.formulario!);
      // "SAIR": fica fora das próximas transmissões (a conversa segue normal).
      if (inserted && m.text && PALAVRAS_SAIR.test(m.text)) await registrarSaida(lead.id);
      // Reação não é resposta; o resto vai para o bot (se ligado e o lead não estiver pausado).
      if (inserted && m.type !== 'reaction') {
        const l = (await one<Lead>('SELECT * FROM leads WHERE id = $1', [lead.id])) ?? lead;
        void notificar({ tipo: 'mensagens', leadId: lead.id, titulo: displayName(l), corpo: m.text || `[${m.type}]`, url: `/painel/conversas?lead=${lead.id}`, agruparMs: 5 * 60_000 });
      }
      if (!inserted || lead.repasse_pausado || lead.nao_lead_em || m.type === 'reaction') continue;
      // Formulários (chamado, vaga, cadastro) são respondidos pela Central, não pelo bot nem pela IA.
      if (condominio && m.formulario) continue;
      // Botão "Abrir Chamado" do menu: o formulário vai antes da resposta do bot ("toque em Abrir formulário acima").
      // Botão "Vaga de Garagem": quem tem apartamento no perfil recebe a vaga direto; os outros, o formulário (como no chamado).
      // Botões da resposta de vaga: o Typebot não os conhece, a Central manda o formulário.
      if (condominio && m.type === 'interactive' && m.text) {
        if (BOTAO_OUTRA_VAGA.test(m.text) && (await enviarFormularioVaga(lead))) continue;
        if (BOTAO_CORRIGIR_CADASTRO.test(m.text) && (await enviarCadastroPedido(lead))) continue;
      }
      const botaoChamado = condominio && !!m.text && BOTAO_CHAMADO.test(m.text);
      const botaoVaga = condominio && !!m.text && BOTAO_VAGA.test(m.text);
      const botaoWifi = condominio && !!m.text && BOTAO_WIFI.test(m.text);
      if (botaoChamado) await enviarFormularioChamado(lead);
      // Resposta direta: sem o Typebot, que mandaria tocar no formulário acima.
      if (botaoVaga && (await consultarVaga(lead)) === 'direto') continue;
      // Quem ainda não tem apartamento recebe o cadastro antes do menu (não bloqueia; lembra sem insistir).
      // Conversa com dono fica só com a equipe; quem tocou num botão de formulário não recebe dois formulários de uma vez.
      if (condominio && !lead.responsavel_id && !botaoChamado && !botaoVaga && !botaoWifi && !(m.text && PALAVRAS_SAIR.test(m.text))) await talvezPedirCadastro(lead);
      // Botão "Wi-Fi do Condomínio": a Central responde, e a senha só vai para morador confirmado (o Typebot mandava para todos).
      if (botaoWifi && !lead.responsavel_id) {
        await enviarWifi(lead, { botaoMenu: true });
        continue;
      }
      // "Falar com o Zelador" / "Falar com o Jurídico": no Typebot estão ligados à tela errada; a Central responde com o setor certo.
      const setor = condominio && m.type === 'interactive' && m.text ? setorDoBotao(m.text) : undefined;
      if (setor && !lead.responsavel_id) {
        await falarComSetor(lead, setor);
        continue;
      }
      // No condomínio, toque em botão do menu (ou "menu" escrito) é do Typebot; texto livre é do assistente, se ligado.
      if (condominio && lead.responsavel_id) continue; // conversa com dono: só a equipe responde
      const doMenu = condominio && (m.type === 'interactive' || m.type === 'button' || botaoChamado || botaoVaga || (!!m.text && PEDE_MENU.test(m.text)));
      if (condominio && m.text && PEDE_MENU.test(m.text)) await resetBotSession(lead.id);
      // Agente de IA ligado: ele atende as conversas sem dono. Senão, o Typebot (se ligado).
      if (!doMenu && (await agenteAtivo())) {
        if (!lead.responsavel_id) void handleWithAgente(lead);
      } else if (await botAtivo()) {
        void handleWithTypebot(lead, m.text || `[${m.type}]`, typebotFetch);
      }
    }
    for (const s of statuses) await applyStatus(s);
  } catch (err) {
    erro = (err as Error).message;
  }
  await query('UPDATE eventos_webhook SET processado = $2, erro = $3 WHERE id = $1', [eventId, !erro, erro]);
  await forwarding;
}

function bearerOk(req: FastifyRequest): boolean {
  const h = req.headers.authorization;
  if (!config.API_TOKEN || !h?.startsWith('Bearer ')) return false;
  const got = h.slice(7).trim();
  return got.length === config.API_TOKEN.length && timingSafeEqual(Buffer.from(got), Buffer.from(config.API_TOKEN));
}

const apiMensagem = z.object({
  telefone: z.string(),
  texto: z.string().optional(),
  wa_message_id: z.string().optional(),
  tipo: z.string().optional(),
});

const apiLead = z.object({
  telefone: z.string(),
  nome: z.string().optional(),
  empresa: z.string().optional(),
  email: z.string().optional(),
  origem: z.string().optional(),
  etiquetas: z.union([z.array(z.string()), z.string()]).optional(),
  observacoes: z.string().optional(),
  projeto: z.string().optional(),
  etapa: z.string().optional(),
  pausar_bot: z.boolean().optional(),
});

export function buildServer(opts: { forward?: Parameters<typeof processWebhook>[4]; typebotFetch?: typeof fetch; emailFetch?: typeof fetch; agenteClient?: AgenteClient } = {}): FastifyInstance {
  if (opts.agenteClient) setAgenteClient(opts.agenteClient);
  if (opts.typebotFetch) typebotPadrao.fetch = opts.typebotFetch;
  const app = Fastify({ logger: { level: config.NODE_ENV === 'test' ? 'silent' : 'info' }, trustProxy: true, bodyLimit: 5 * 1024 * 1024 });

  // Guarda o corpo cru: a assinatura da Meta é calculada sobre os bytes exatos (e repassada igual ao Make).
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    req.rawBody = body as Buffer;
    if (!(body as Buffer).length) return done(null, {});
    try {
      done(null, JSON.parse((body as Buffer).toString('utf8')));
    } catch (err) {
      (err as any).statusCode = 400;
      done(err as Error, undefined);
    }
  });
  app.register(formbody);
  app.register(multipart, { limits: { fileSize: 16 * 1024 * 1024, files: 1 } });

  app.get('/', async (_req, reply) => reply.redirect('/painel/inicio'));
  app.get('/health', async () => {
    await query('SELECT 1');
    return { ok: true };
  });

  // ---------- WhatsApp: verificação do webhook (a Meta chama ao cadastrar a URL) ----------
  app.get<{ Querystring: Record<string, string> }>('/webhooks/whatsapp', async (req, reply) => {
    const q = req.query;
    if (q['hub.mode'] === 'subscribe' && config.WA_VERIFY_TOKEN && q['hub.verify_token'] === config.WA_VERIFY_TOKEN) {
      return reply.type('text/plain').send(q['hub.challenge']);
    }
    return reply.code(403).send('forbidden');
  });

  app.post('/webhooks/whatsapp', async (req, reply) => {
    const signature = req.headers['x-hub-signature-256'] as string | undefined;
    if (config.WA_APP_SECRET) {
      if (!verifyMetaSignature(req.rawBody ?? '', signature, config.WA_APP_SECRET)) return reply.code(401).send('assinatura inválida');
    } else if (config.NODE_ENV === 'production') {
      return reply.code(503).send('WA_APP_SECRET não configurado');
    }
    const body = req.body as any;
    const ev = await one<{ id: number }>('INSERT INTO eventos_webhook (payload) VALUES ($1) RETURNING id', [JSON.stringify(body ?? {})]);
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(body ?? {}));
    setImmediate(() => {
      processWebhook(ev!.id, body, raw, signature, opts.forward, opts.typebotFetch).catch((err) => app.log.error({ err }, 'falha ao processar webhook'));
    });
    return reply.code(200).send('ok');
  });

  // ---------- API para o Make/Typebot ----------
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    if (!config.API_TOKEN) return reply.code(503).send({ erro: 'Defina API_TOKEN no .env' });
    if (!bearerOk(req)) return reply.code(401).send({ erro: 'token inválido' });
  });

  // Registra no CRM uma mensagem que a automação enviou (o webhook da Meta não traz o texto delas).
  app.post('/api/mensagens', async (req, reply) => {
    const p = apiMensagem.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ erro: p.error.issues });
    const waId = normalizePhone(p.data.telefone);
    if (!waId) return reply.code(400).send({ erro: 'telefone inválido' });
    const lead = await upsertLead(waId);
    await recordOutgoing(lead.id, { waMessageId: p.data.wa_message_id, direcao: 'automacao', tipo: p.data.tipo ?? 'text', texto: p.data.texto ?? null });
    return { ok: true, lead_id: lead.id };
  });

  // Cria/atualiza um lead e o coloca num projeto/etapa pelo nome (ex.: o Typebot perguntou o assunto).
  app.post('/api/leads', async (req, reply) => {
    const p = apiLead.safeParse(req.body);
    if (!p.success) return reply.code(400).send({ erro: p.error.issues });
    const d = p.data;
    const waId = normalizePhone(d.telefone);
    if (!waId) return reply.code(400).send({ erro: 'telefone inválido' });
    const lead = await upsertLead(waId);
    const etiquetas = d.etiquetas == null ? null : (Array.isArray(d.etiquetas) ? d.etiquetas : d.etiquetas.split(',')).map((s) => s.trim()).filter(Boolean);
    await query(
      `UPDATE leads SET nome = COALESCE($2, nome), empresa = COALESCE($3, empresa), email = COALESCE($4, email), origem = COALESCE($5, origem),
         etiquetas = CASE WHEN $6::text[] IS NULL THEN etiquetas ELSE ARRAY(SELECT t.x FROM unnest(etiquetas || $6::text[]) WITH ORDINALITY AS t(x, o) GROUP BY t.x ORDER BY min(t.o)) END,
         observacoes = COALESCE($7, observacoes), repasse_pausado = COALESCE($8, repasse_pausado), atualizado_em = now()
       WHERE id = $1`,
      [lead.id, d.nome || null, d.empresa || null, d.email || null, d.origem || null, etiquetas, d.observacoes || null, d.pausar_bot ?? null],
    );
    if (d.projeto) {
      const projeto = await one<{ id: number }>('SELECT id FROM projetos WHERE lower(nome) = lower($1)', [d.projeto.trim()]);
      if (!projeto) return reply.code(404).send({ erro: `projeto "${d.projeto}" não existe` });
      const etapa = d.etapa ? await one<{ id: number }>('SELECT id FROM etapas WHERE projeto_id = $1 AND lower(nome) = lower($2)', [projeto.id, d.etapa.trim()]) : undefined;
      if (d.etapa && !etapa) return reply.code(404).send({ erro: `etapa "${d.etapa}" não existe no projeto` });
      const atual = await one<{ projeto_id: number | null; etapa_id: number | null }>('SELECT projeto_id, etapa_id FROM leads WHERE id = $1', [lead.id]);
      if (atual?.projeto_id !== projeto.id || (etapa && atual.etapa_id !== etapa.id)) await moveLead(lead.id, projeto.id, etapa?.id);
    }
    if (d.pausar_bot === false) await resetBotSession(lead.id);
    if (d.pausar_bot != null) await logActivity(lead.id, 'repasse', d.pausar_bot ? 'Bot pausado pela automação' : 'Bot reativado pela automação');
    return { ok: true, lead_id: lead.id };
  });

  app.register(pwaRoutes);
  app.register(async (painel) => {
    await painelRoutes(painel);
    await configuracoesRoutes(painel);
    await botRoutes(painel, { typebotFetch: opts.typebotFetch });
    await convitesAdminRoutes(painel, { emailFetch: opts.emailFetch });
    await convitePublicoRoutes(painel);
    await transmissoesRoutes(painel);
    await condominioRoutes(painel);
  });
  return app;
}
