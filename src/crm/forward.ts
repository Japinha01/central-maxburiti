import { config } from '../config.js';
import { query } from '../db.js';

/**
 * Repassa o webhook da Meta, com os mesmos bytes e a mesma assinatura, para o Make (ou outro destino).
 * Assim o fluxo Make + Typebot continua funcionando como se recebesse direto da Meta.
 */
export async function forwardWebhook(
  eventId: number,
  rawBody: Buffer,
  signature: string | undefined,
  opts: { paused?: boolean; fetchImpl?: typeof fetch; retryDelaysMs?: number[] } = {},
): Promise<string> {
  const urls = config.FORWARD_WEBHOOK_URLS;
  let result: string;
  if (!urls.length) {
    result = 'desligado';
  } else if (opts.paused) {
    result = 'pausado';
  } else {
    const errors: string[] = [];
    await Promise.all(
      urls.map(async (url) => {
        const err = await postWithRetry(url, rawBody, signature, opts.fetchImpl ?? fetch, opts.retryDelaysMs ?? [1000, 5000, 20000]);
        if (err) errors.push(`${new URL(url).host}: ${err}`);
      }),
    );
    result = errors.length ? errors.join('; ') : 'ok';
  }
  await query('UPDATE eventos_webhook SET repasse = $2, repassado_em = now() WHERE id = $1', [eventId, result]);
  return result;
}

async function postWithRetry(url: string, body: Buffer, signature: string | undefined, f: typeof fetch, delays: number[]): Promise<string | null> {
  let last = '';
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      const res = await f(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(signature ? { 'X-Hub-Signature-256': signature } : {}) },
        body: new Uint8Array(body),
        signal: AbortSignal.timeout(15000),
      });
      if (res.ok) return null;
      last = `HTTP ${res.status}`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) return last; // não adianta tentar de novo
    } catch (err) {
      last = (err as Error).message;
    }
    if (attempt < delays.length) await new Promise((r) => setTimeout(r, delays[attempt]));
  }
  return last;
}
