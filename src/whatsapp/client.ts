import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';

export interface SendResult {
  id?: string;
  simulated: boolean;
}

/** Sem credenciais (apresentação ou testes) os envios só vão para o log. */
export const whatsappEnabled = () => Boolean(config.WA_PHONE_NUMBER_ID && config.WA_ACCESS_TOKEN);

const graph = (path: string) => `https://graph.facebook.com/${config.WA_GRAPH_VERSION}/${path}`;
const auth = () => ({ Authorization: `Bearer ${config.WA_ACCESS_TOKEN}` });

async function post(payload: Record<string, unknown>): Promise<SendResult> {
  if (!whatsappEnabled()) {
    console.log('[whatsapp:simulado]', JSON.stringify(payload));
    return { simulated: true };
  }
  const res = await fetch(graph(`${config.WA_PHONE_NUMBER_ID}/messages`), {
    method: 'POST',
    headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload }),
  });
  const body = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) {
    const e = body?.error;
    throw new Error(e?.error_data?.details ?? e?.message ?? `WhatsApp ${res.status}`);
  }
  return { id: body?.messages?.[0]?.id, simulated: false };
}

/** Marca a mensagem recebida como lida e mostra "digitando…" ao cliente (some com a próxima mensagem ou após ~25 s). */
export async function sendTyping(waMessageId: string): Promise<void> {
  if (!whatsappEnabled()) return;
  try {
    const res = await fetch(graph(`${config.WA_PHONE_NUMBER_ID}/messages`), {
      method: 'POST',
      headers: { ...auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: waMessageId, typing_indicator: { type: 'text' } }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.error('[digitando]', res.status, await res.text().catch(() => ''));
  } catch (err) {
    console.error('[digitando]', (err as Error).message);
  }
}

export function sendText(to: string, body: string) {
  return post({ to, type: 'text', text: { body, preview_url: true } });
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Até 3 botões de resposta rápida (títulos de até 20 caracteres). */
export function sendButtons(to: string, body: string, titles: string[]) {
  return post({
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: clip(body, 1024) },
      action: { buttons: titles.slice(0, 3).map((t, i) => ({ type: 'reply', reply: { id: `op${i}`, title: clip(t, 20) } })) },
    },
  });
}

/** Lista com até 10 opções (títulos de até 24 caracteres). */
export function sendList(to: string, body: string, button: string, titles: string[]) {
  return post({
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: clip(body, 4096) },
      action: {
        button: clip(button, 20),
        sections: [{ title: 'Opções', rows: titles.slice(0, 10).map((t, i) => ({ id: `op${i}`, title: clip(t, 24) })) }],
      },
    },
  });
}

/** Abre um WhatsApp Flow publicado (formulário). O flow_token volta na resposta (nfm_reply). */
export function sendFlow(to: string, f: { flowId: string; token: string; corpo: string; botao: string; tela?: string }) {
  return post({
    to,
    type: 'interactive',
    interactive: {
      type: 'flow',
      body: { text: clip(f.corpo, 1024) },
      action: {
        name: 'flow',
        parameters: {
          flow_message_version: '3',
          flow_id: f.flowId,
          flow_token: f.token,
          flow_cta: clip(f.botao, 20),
          flow_action: 'navigate',
          ...(f.tela ? { flow_action_payload: { screen: f.tela } } : {}),
        },
      },
    },
  });
}

/** Imagem por link público (ex.: imagem de um balão do Typebot). */
export function sendImageUrl(to: string, link: string, caption?: string) {
  return post({ to, type: 'image', image: { link, ...(caption ? { caption } : {}) } });
}

/**
 * Cartão de contato (vCard) do WhatsApp: o morador toca e já conversa com a pessoa ou salva o número.
 * `telefone` só com dígitos, com DDI (ex.: 5562988887777).
 */
export function sendContact(to: string, c: { nome: string; telefone: string; empresa?: string }) {
  const digitos = c.telefone.replace(/\D/g, '');
  return post({
    to,
    type: 'contacts',
    contacts: [
      {
        name: { formatted_name: c.nome, first_name: c.nome },
        phones: [{ phone: `+${digitos}`, type: 'WORK', wa_id: digitos }],
        ...(c.empresa ? { org: { company: c.empresa } } : {}),
      },
    ],
  });
}

/** Link do Google Drive no formato que baixa o arquivo direto (…/file/d/ID/view → uc?export=download&id=ID). */
export function linkDownloadDrive(url: string): string {
  const m = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]{10,})/);
  return m ? `https://drive.google.com/uc?export=download&id=${m[1]}` : url;
}

// Documentos já enviados à Meta: o mesmo PDF não é baixado e subido de novo a cada morador (a mídia vale 30 dias).
const docsEnviados = new Map<string, { id: string; em: number }>();
const DOC_VALIDADE_MS = 7 * 24 * 3600_000;

/**
 * Manda um PDF (ou outro documento) que está num link público, como arquivo no WhatsApp.
 * A Central baixa o arquivo e sobe na Meta (o link do Drive redireciona, e a Meta nem sempre segue);
 * se o link não devolver um arquivo (página de login, arquivo privado), dá erro e quem chamou manda o link como texto.
 */
export async function sendDocumentUrl(to: string, url: string, filename: string, caption?: string, fetchImpl: typeof fetch = fetch): Promise<SendResult> {
  const link = linkDownloadDrive(url);
  if (!whatsappEnabled()) {
    console.log('[whatsapp:simulado] documento', filename, link);
    return { simulated: true };
  }
  const obj = (id: string) => ({ id, filename, ...(caption ? { caption } : {}) });
  const cache = docsEnviados.get(link);
  if (cache && Date.now() - cache.em < DOC_VALIDADE_MS) {
    try {
      return await post({ to, type: 'document', document: obj(cache.id) });
    } catch {
      docsEnviados.delete(link); // mídia expirou na Meta: baixa de novo
    }
  }
  const res = await fetchImpl(link, { redirect: 'follow', signal: AbortSignal.timeout(20000) });
  const mime = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  if (!res.ok || !mime || mime.startsWith('text/')) throw new Error(`O link não devolveu um arquivo (${res.status} ${mime || 'sem tipo'})`);
  const data = Buffer.from(await res.arrayBuffer());
  if (!data.length || data.length > 100 * 1024 * 1024) throw new Error('Arquivo vazio ou maior que 100 MB');
  const tipo = mime === 'application/octet-stream' && /\.pdf$/i.test(filename) ? 'application/pdf' : mime;
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', tipo);
  form.append('file', new Blob([new Uint8Array(data)], { type: tipo }), filename);
  const up = await fetch(graph(`${config.WA_PHONE_NUMBER_ID}/media`), { method: 'POST', headers: auth(), body: form });
  const media = (await up.json().catch(() => ({}))) as any;
  if (!up.ok || !media?.id) throw new Error(media?.error?.message ?? 'Falha ao subir o arquivo para a Meta');
  docsEnviados.set(link, { id: media.id, em: Date.now() });
  return post({ to, type: 'document', document: obj(media.id) });
}

/** Template aprovado na Meta (usado fora da janela de 24h). `params` preenche {{1}}, {{2}}… do corpo. */
export function sendTemplate(to: string, name: string, lang = 'pt_BR', params: string[] = []) {
  const components = params.length ? [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }] : undefined;
  return post({ to, type: 'template', template: { name, language: { code: lang }, ...(components ? { components } : {}) } });
}

export interface Template {
  name: string;
  language: string;
  category: string;
  body: string;
  vars: number;
}

/** Preço por mensagem no Brasil (tabela da Meta desde 01/10/2026), em reais. */
export const CUSTO_TEMPLATE: Record<string, number> = { MARKETING: 0.3217, UTILITY: 0.035, AUTHENTICATION: 0.035 };
export const custoTemplate = (categoria: string) => CUSTO_TEMPLATE[categoria] ?? CUSTO_TEMPLATE.MARKETING;
export const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: v < 1 ? 3 : 2 });

export interface TemplateMeta extends Template {
  id: string;
  status: string;
  /** Motivo da recusa, quando a Meta recusa. */
  motivo?: string;
  /** Tem cabeçalho de mídia (imagem, vídeo, documento): o CRM ainda não envia esse tipo. */
  midia: boolean;
}

let cacheTemplates: { em: number; lista: TemplateMeta[] } | null = null;
export const limparCacheTemplates = () => void (cacheTemplates = null);

/** Todos os templates da conta, com status (cache de 5 min). Sem WA_WABA_ID ou se a Meta falhar, devolve lista vazia. */
export async function listTemplatesTodos(fetchImpl: typeof fetch = fetch): Promise<TemplateMeta[]> {
  if (!config.WA_WABA_ID || !config.WA_ACCESS_TOKEN) return [];
  if (cacheTemplates && Date.now() - cacheTemplates.em < 5 * 60_000) return cacheTemplates.lista;
  try {
    const res = await fetchImpl(graph(`${config.WA_WABA_ID}/message_templates?fields=id,name,language,status,category,components,rejected_reason&limit=200`), {
      headers: auth(),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`WhatsApp ${res.status}`);
    const body = (await res.json()) as { data?: any[] };
    const lista: TemplateMeta[] = (body.data ?? [])
      .map((t) => {
        const corpo = String((t.components ?? []).find((c: any) => c.type === 'BODY')?.text ?? '');
        const nums = [...corpo.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
        return {
          id: String(t.id ?? ''),
          name: t.name,
          language: t.language,
          category: t.category,
          status: t.status,
          motivo: t.rejected_reason && t.rejected_reason !== 'NONE' ? String(t.rejected_reason) : undefined,
          midia: (t.components ?? []).some((c: any) => c.type === 'HEADER' && c.format && c.format !== 'TEXT'),
          body: corpo,
          vars: nums.length ? Math.max(...nums) : 0,
        };
      })
      .sort((a, b) => custoTemplate(a.category) - custoTemplate(b.category) || a.name.localeCompare(b.name));
    cacheTemplates = { em: Date.now(), lista };
    return lista;
  } catch (err) {
    console.error('[templates]', (err as Error).message);
    return cacheTemplates?.lista ?? [];
  }
}

/** Templates aprovados que o CRM consegue enviar (sem cabeçalho de mídia). */
export async function listTemplates(fetchImpl: typeof fetch = fetch): Promise<Template[]> {
  return (await listTemplatesTodos(fetchImpl)).filter((t) => t.status === 'APPROVED' && !t.midia).map(({ name, language, category, body, vars }) => ({ name, language, category, body, vars }));
}

/** Cria um template de texto na conta e manda para a análise da Meta. `exemplos` preenche {{1}}, {{2}}… (a Meta exige). */
export async function createTemplate(
  t: { nome: string; categoria: 'MARKETING' | 'UTILITY'; idioma: string; corpo: string; rodape?: string; exemplos: string[] },
  fetchImpl: typeof fetch = fetch,
): Promise<{ id: string; status: string }> {
  if (!config.WA_WABA_ID || !config.WA_ACCESS_TOKEN) throw new Error('falta WA_WABA_ID ou WA_ACCESS_TOKEN no servidor');
  const body: Record<string, unknown> = { type: 'BODY', text: t.corpo };
  if (t.exemplos.length) body.example = { body_text: [t.exemplos] };
  const components: Record<string, unknown>[] = [body];
  if (t.rodape) components.push({ type: 'FOOTER', text: t.rodape });
  const res = await fetchImpl(graph(`${config.WA_WABA_ID}/message_templates`), {
    method: 'POST',
    headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: t.nome, language: t.idioma, category: t.categoria, components }),
    signal: AbortSignal.timeout(15000),
  });
  const r = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(r?.error?.error_user_msg ?? r?.error?.message ?? `WhatsApp ${res.status}`);
  limparCacheTemplates();
  return { id: String(r.id ?? ''), status: String(r.status ?? 'PENDING') };
}

/** Corpo do template com as variáveis preenchidas (para o histórico do painel). */
export const preencherTemplate = (body: string, params: string[]) => body.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => params[Number(n) - 1] ?? m);

export type MediaKind = 'image' | 'video' | 'audio' | 'document';

export function mediaKind(mime: string): MediaKind {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

/** Sobe o arquivo na Meta e envia. Retorna também o id da mídia para mostrar no painel. */
export async function sendMedia(
  to: string,
  file: { data: Buffer; mime: string; filename: string },
  caption?: string,
  opts: { voz?: boolean } = {},
): Promise<SendResult & { mediaId?: string }> {
  const kind = mediaKind(file.mime);
  if (!whatsappEnabled()) {
    console.log('[whatsapp:simulado] mídia', kind, file.filename, file.data.length, 'bytes', caption ?? '');
    return { simulated: true };
  }
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', file.mime);
  form.append('file', new Blob([new Uint8Array(file.data)], { type: file.mime }), file.filename);
  const up = await fetch(graph(`${config.WA_PHONE_NUMBER_ID}/media`), { method: 'POST', headers: auth(), body: form });
  const media = (await up.json().catch(() => ({}))) as any;
  if (!up.ok || !media?.id) throw new Error(media?.error?.message ?? 'Falha ao subir o arquivo para a Meta');
  const obj: Record<string, string | boolean> = { id: media.id };
  if (caption && kind !== 'audio') obj.caption = caption;
  if (kind === 'document') obj.filename = file.filename;
  // Áudio gravado no painel (OGG/Opus) vai como mensagem de voz; se a Meta recusar o campo, vai como áudio comum.
  if (kind === 'audio' && opts.voz) {
    try {
      return { ...(await post({ to, type: 'audio', audio: { ...obj, voice: true } })), mediaId: media.id };
    } catch (err) {
      console.error('[whatsapp] voz recusada, enviando como áudio:', (err as Error).message);
    }
  }
  const sent = await post({ to, type: kind, [kind]: obj });
  return { ...sent, mediaId: media.id };
}

/** Bloqueia/desbloqueia o número na Meta (Block Users API). Retorna false sem credenciais. */
export async function blockUser(waId: string, bloquear: boolean): Promise<boolean> {
  if (!whatsappEnabled()) return false;
  const res = await fetch(graph(`${config.WA_PHONE_NUMBER_ID}/block_users`), {
    method: bloquear ? 'POST' : 'DELETE',
    headers: { ...auth(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', block_users: [{ user: waId }] }),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as any;
  const falhou = body?.block_users?.failed_users?.[0]?.errors?.[0];
  if (!res.ok || falhou) {
    const e = falhou ?? body?.error;
    throw new Error(e?.error_data?.details ?? e?.message ?? `WhatsApp ${res.status}`);
  }
  return true;
}

/** Baixa uma mídia recebida (as URLs da Meta exigem o token e expiram). */
export async function downloadMedia(mediaId: string): Promise<{ data: Buffer; mime: string } | null> {
  if (!whatsappEnabled()) return null;
  const meta = await fetch(graph(mediaId), { headers: auth() });
  const info = (await meta.json().catch(() => ({}))) as any;
  if (!meta.ok || !info?.url) return null;
  const file = await fetch(info.url, { headers: auth() });
  if (!file.ok) return null;
  return { data: Buffer.from(await file.arrayBuffer()), mime: info.mime_type ?? 'application/octet-stream' };
}

/** Confere o cabeçalho X-Hub-Signature-256 que a Meta envia nos webhooks. */
export function verifyMetaSignature(rawBody: Buffer | string, header: string | undefined, appSecret: string): boolean {
  if (!header?.startsWith('sha256=')) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const got = header.slice('sha256='.length);
  if (got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got, 'hex'), Buffer.from(expected, 'hex'));
}
