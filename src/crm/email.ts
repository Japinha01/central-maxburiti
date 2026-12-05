import { config } from '../config.js';

/** Envio de e-mail pelo Resend (https://resend.com). Sem RESEND_API_KEY, nada é enviado. */
export const emailEnabled = () => Boolean(config.RESEND_API_KEY);

export async function sendEmail(msg: { to: string; subject: string; html: string; text: string }, fetchImpl: typeof fetch = fetch) {
  if (!config.RESEND_API_KEY) throw new Error('e-mail não configurado (falta RESEND_API_KEY)');
  const r = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${config.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: config.EMAIL_FROM, to: [msg.to], subject: msg.subject, html: msg.html, text: msg.text }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) {
    let detalhe = `HTTP ${r.status}`;
    try {
      const j = (await r.json()) as { message?: string };
      if (j.message) detalhe += `: ${j.message}`;
    } catch {
      /* corpo não é JSON */
    }
    throw new Error(detalhe);
  }
  return (await r.json()) as { id: string };
}
