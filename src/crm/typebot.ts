import { config } from '../config.js';
import { one, query } from '../db.js';
import * as wa from '../whatsapp/client.js';
import { logActivity, moveLead, recordOutgoing, type Lead } from './leads.js';
import { projetoDaOpcao } from './fluxo.js';
import { condominio } from '../perfil.js';
import { destinoCartao, lerCartaoTypebot, registrarLinkContato, textoLinkContato, transferirPorMenu } from './assistente.js';

/**
 * Liga o Typebot ao WhatsApp sem intermediário: cada mensagem recebida vai para a API de chat do Typebot
 * e as respostas dele são enviadas ao cliente (texto, imagem e menus viram botões ou lista).
 */

export const typebotEnabled = () => Boolean(config.TYPEBOT_PUBLIC_ID);

/** fetch usado quando quem chama não passa um (o assistente abre o menu por aqui; os testes trocam). */
export const typebotPadrao: { fetch: typeof fetch } = { fetch: (...a) => fetch(...a) };

// Sessões do Typebot expiram; depois disso começamos o fluxo de novo.
const SESSION_TTL_MS = 12 * 3600 * 1000;

type RichNode = { text?: string; bold?: boolean; italic?: boolean; type?: string; url?: string; children?: RichNode[] };

/** Converte o richText (Slate) do Typebot em texto com a formatação do WhatsApp. */
export function richTextToWhatsApp(nodes: RichNode[] | undefined): string {
  const inline = (n: RichNode): string => {
    if (n.text != null) {
      let t = n.text;
      if (t.trim() && n.bold) t = `*${t}*`;
      if (t.trim() && n.italic) t = `_${t}_`;
      return t;
    }
    const inner = (n.children ?? []).map(inline).join('');
    if (n.type === 'a' && n.url && !inner.includes(n.url)) return `${inner} (${n.url})`;
    return inner;
  };
  return (nodes ?? [])
    .map((block) => {
      if (block.type === 'ul' || block.type === 'ol') {
        return (block.children ?? []).map((li, i) => `${block.type === 'ol' ? `${i + 1}.` : '•'} ${inline(li)}`).join('\n');
      }
      return inline(block);
    })
    .join('\n')
    .trim();
}

interface ChatResponse {
  sessionId?: string;
  messages?: { type: string; content?: any }[];
  input?: { type: string; items?: { content?: string }[]; options?: any };
  /** Blocos de redirecionamento (links de PDF, app, grupo) vêm como ação do navegador, não como mensagem. */
  clientSideActions?: { type: string; redirect?: { url?: string } }[];
}

async function api(path: string, body: unknown, fetchImpl: typeof fetch): Promise<ChatResponse> {
  const base = config.TYPEBOT_URL.replace(/\/$/, '');
  const res = await fetchImpl(`${base}/api/v1/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(config.TYPEBOT_API_TOKEN ? { Authorization: `Bearer ${config.TYPEBOT_API_TOKEN}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    const err = new Error(`Typebot ${res.status}: ${data?.message ?? JSON.stringify(data).slice(0, 200)}`);
    (err as any).status = res.status;
    throw err;
  }
  return data;
}

async function say(lead: Lead, texto: string, send: () => Promise<wa.SendResult>, tipo = 'text') {
  try {
    const r = await send();
    await recordOutgoing(lead.id, { waMessageId: r.id, direcao: 'automacao', tipo, texto, status: r.simulated ? 'simulado' : 'enviando' });
  } catch (err) {
    await recordOutgoing(lead.id, { direcao: 'automacao', tipo, texto, status: 'failed', erro: (err as Error).message });
  }
}

/**
 * Envia ao WhatsApp o que o Typebot respondeu. Devolve as opções do menu, se houver.
 * No condomínio, o cartão de contato do Typebot ("Falar com…") não vai como cartão: setor da equipe vira transferência,
 * o resto (fornecedores, portaria remota…) vai como link do WhatsApp.
 */
async function deliver(lead: Lead, resp: ChatResponse): Promise<{ opcoes: string[]; cartao?: { nome: string; alertar: boolean } }> {
  const textos: string[] = [];
  const flush = async () => {
    // Junta balões seguidos numa mensagem só, exceto o último, que vira o corpo do menu.
    if (!textos.length) return;
    const t = textos.splice(0).join('\n\n');
    await say(lead, t, () => wa.sendText(lead.wa_id, t));
  };

  let cartao: { nome: string; alertar: boolean } | undefined;
  for (const m of resp.messages ?? []) {
    if (m.type === 'text') {
      const t = m.content?.type === 'markdown' ? String(m.content.markdown ?? '') : richTextToWhatsApp(m.content?.richText);
      const c = condominio && t ? lerCartaoTypebot(t) : null;
      const d = c ? await destinoCartao(c) : undefined;
      if (d?.destino === 'equipe') cartao = d;
      else if (d) {
        textos.push(textoLinkContato(d));
        await registrarLinkContato(lead, d);
      } else if (t) textos.push(t);
    } else if (m.type === 'image' && m.content?.url) {
      await flush();
      await say(lead, `[imagem] ${m.content.url}`, () => wa.sendImageUrl(lead.wa_id, m.content.url), 'image');
    } else if ((m.type === 'video' || m.type === 'audio' || m.type === 'embed') && m.content?.url) {
      textos.push(m.content.url);
    }
  }
  for (const a of resp.clientSideActions ?? []) {
    const url = a.type === 'redirect' ? a.redirect?.url?.replace(/[\s\u00a0]+/g, '') : undefined;
    if (url) textos.push(url);
  }
  if (cartao !== undefined) {
    await flush();
    return { opcoes: [], cartao };
  }

  const opcoes = resp.input?.type === 'choice input' ? (resp.input.items ?? []).map((i) => String(i.content ?? '')).filter(Boolean) : [];
  if (opcoes.length) {
    const corpo = textos.length ? textos.pop()! : 'Escolha uma opção:';
    await flush();
    const resumo = `${corpo}\n[opções: ${opcoes.join(' | ')}]`;
    if (opcoes.length <= 3 && opcoes.every((o) => o.length <= 20)) {
      await say(lead, resumo, () => wa.sendButtons(lead.wa_id, corpo, opcoes), 'interactive');
    } else if (opcoes.length <= 10) {
      await say(lead, resumo, () => wa.sendList(lead.wa_id, corpo, 'Ver opções', opcoes), 'interactive');
    } else {
      const t = `${corpo}\n\n${opcoes.map((o, i) => `${i + 1}. ${o}`).join('\n')}\n\nResponda com o número ou o nome da opção.`;
      await say(lead, t, () => wa.sendText(lead.wa_id, t));
    }
  } else {
    await flush();
  }
  return { opcoes };
}

/** Casa a resposta do cliente com a opção completa (botões cortam o título; também aceita o número). */
export function matchOption(texto: string, opcoes: string[]): string {
  const t = texto.trim();
  if (!opcoes.length) return t;
  const n = Number(t);
  if (Number.isInteger(n) && n >= 1 && n <= opcoes.length) return opcoes[n - 1];
  const low = t.toLowerCase().replace(/…$/, '');
  return opcoes.find((o) => o.toLowerCase() === low) ?? opcoes.find((o) => o.toLowerCase().startsWith(low) && low.length >= 3) ?? t;
}

// Uma fila por lead: mensagens do mesmo cliente são tratadas em ordem.
const filas = new Map<number, Promise<void>>();

export function handleWithTypebot(lead: Lead, texto: string, fetchImpl: typeof fetch = typebotPadrao.fetch): Promise<void> {
  const anterior = filas.get(lead.id) ?? Promise.resolve();
  const atual = anterior.then(() => run(lead, texto, fetchImpl)).catch((err) => console.error('[typebot]', err));
  filas.set(lead.id, atual);
  atual.finally(() => {
    if (filas.get(lead.id) === atual) filas.delete(lead.id);
  });
  return atual;
}

async function run(leadIn: Lead, texto: string, fetchImpl: typeof fetch) {
  // Relê o lead: pode ter sido pausado enquanto esperava na fila.
  const lead = (await one<Lead>('SELECT * FROM leads WHERE id = $1', [leadIn.id])) ?? leadIn;
  if (lead.repasse_pausado) return;

  const sessao = await one<{ session_id: string; opcoes: string[]; atualizado_em: Date }>('SELECT * FROM bot_sessoes WHERE lead_id = $1', [lead.id]);
  let resp: ChatResponse | undefined;

  if (sessao && Date.now() - new Date(sessao.atualizado_em).getTime() < SESSION_TTL_MS) {
    try {
      const resposta = matchOption(texto, sessao.opcoes);
      if (sessao.opcoes.includes(resposta)) await classify(lead, resposta);
      resp = await api(`sessions/${sessao.session_id}/continueChat`, { message: { type: 'text', text: resposta } }, fetchImpl);
      resp.sessionId = sessao.session_id;
    } catch (err) {
      if (![400, 404].includes((err as any).status)) throw err; // sessão expirou do lado do Typebot: recomeça
      resp = undefined;
    }
  }
  if (!resp) {
    resp = await api(
      `typebots/${config.TYPEBOT_PUBLIC_ID}/startChat`,
      {
        isStreamEnabled: false,
        textBubbleContentFormat: 'richText',
        prefilledVariables: { telefone: lead.wa_id, nome_whatsapp: lead.nome || lead.nome_perfil || '' },
      },
      fetchImpl,
    );
  }

  const { opcoes, cartao } = await deliver(lead, resp);
  if (cartao !== undefined) return transferirPorMenu(lead, cartao.nome, cartao.alertar);
  if (resp.input && resp.sessionId) {
    await query(
      `INSERT INTO bot_sessoes (lead_id, session_id, opcoes, atualizado_em) VALUES ($1, $2, $3, now())
       ON CONFLICT (lead_id) DO UPDATE SET session_id = EXCLUDED.session_id, opcoes = EXCLUDED.opcoes, atualizado_em = now()`,
      [lead.id, resp.sessionId, JSON.stringify(opcoes)],
    );
  } else {
    // Fluxo terminou: o atendimento passa para você (bot pausado até ser reativado na ficha do lead).
    await query('DELETE FROM bot_sessoes WHERE lead_id = $1', [lead.id]);
    await query('UPDATE leads SET repasse_pausado = true WHERE id = $1 AND NOT repasse_pausado', [lead.id]);
    await logActivity(lead.id, 'repasse', 'Bot terminou o fluxo: atendimento humano');
  }
}

/**
 * Se a opção escolhida no menu do bot tem o nome de um projeto, o lead entra nele (primeira etapa).
 * Assim o fluxo do Typebot não precisa chamar a API do CRM para classificar.
 */
async function classify(lead: Lead, opcao: string) {
  if (lead.projeto_id) return;
  // 1º: a opção configurada no editor de fluxo do painel diz o projeto.
  const doFluxo = await projetoDaOpcao(opcao);
  if (doFluxo) return moveLead(lead.id, doFluxo);
  if (doFluxo === null) return; // opção sem projeto (ex.: "Outro assunto")
  // 2º: opção com o nome de um projeto.
  const o = opcao.trim().toLowerCase();
  if (o.length < 3) return;
  const projeto = await one<{ id: number }>(
    'SELECT id FROM projetos WHERE NOT arquivado AND (lower(nome) = $1 OR lower(nome) LIKE $2) ORDER BY lower(nome) = $1 DESC, id LIMIT 1',
    [o, o.replace(/[%_]/g, '') + '%'],
  );
  if (projeto) await moveLead(lead.id, projeto.id);
}

export async function resetBotSession(leadId: number) {
  await query('DELETE FROM bot_sessoes WHERE lead_id = $1', [leadId]);
}
