import webpush from 'web-push';
import { config } from '../config.js';
import { one, query } from '../db.js';
import { getSetting, setSetting } from './settings.js';

/**
 * Notificações push do app (Web Push com chaves VAPID).
 * Sem VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY no .env, o CRM gera um par na primeira vez e guarda no banco.
 */

export type TipoPush = 'mensagens' | 'agente' | 'avisos';
export const TIPOS: { tipo: TipoPush; nome: string; desc: string }[] = [
  { tipo: 'mensagens', nome: 'Mensagens de clientes', desc: 'Conversa com mensagem nova (no máximo uma notificação a cada 5 minutos por conversa).' },
  { tipo: 'agente', nome: 'Funil', desc: 'Quando o agente move um card de etapa.' },
  { tipo: 'avisos', nome: 'Avisos', desc: 'Conversas transferidas para você e clientes prontos para testar ou fechar.' },
];

export interface Aviso {
  tipo: TipoPush;
  titulo: string;
  corpo: string;
  url: string;
  leadId?: number;
  /** Só para estes usuários (ex.: quem recebeu o aviso). Sem isso, vai para quem pode ver o lead. */
  usuarios?: number[];
  /** Junta notificações seguidas do mesmo tipo e conversa: no máximo uma a cada X ms. */
  agruparMs?: number;
}

const ultimas = new Map<string, number>();
export const limparAgrupamento = () => ultimas.clear();

type Enviar = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<unknown>;
let enviarInjetado: Enviar | undefined;
export function setPushSender(f: Enviar | undefined) {
  enviarInjetado = f;
}

let chaves: { publicKey: string; privateKey: string } | undefined;
export async function vapid(): Promise<{ publicKey: string; privateKey: string }> {
  if (chaves) return chaves;
  if (config.VAPID_PUBLIC_KEY && config.VAPID_PRIVATE_KEY) chaves = { publicKey: config.VAPID_PUBLIC_KEY, privateKey: config.VAPID_PRIVATE_KEY };
  else {
    chaves = await getSetting<{ publicKey: string; privateKey: string } | null>('vapid', null) ?? undefined;
    if (!chaves) {
      chaves = webpush.generateVAPIDKeys();
      await setSetting('vapid', chaves);
    }
  }
  return chaves;
}

async function enviar(sub: Parameters<Enviar>[0], payload: string) {
  if (enviarInjetado) return enviarInjetado(sub, payload);
  const k = await vapid();
  return webpush.sendNotification(sub, payload, {
    vapidDetails: { subject: config.PUBLIC_URL.startsWith('https://') ? config.PUBLIC_URL : 'mailto:contato@japax01.com.br', publicKey: k.publicKey, privateKey: k.privateKey },
    TTL: 3600,
    urgency: 'high',
  });
}

/** Manda a notificação para os aparelhos inscritos que querem esse tipo. Nunca lança erro. */
export async function notificar(a: Aviso): Promise<void> {
  if (a.agruparMs && a.leadId) {
    const k = `${a.tipo}:${a.leadId}`;
    const agora = Date.now();
    if (agora - (ultimas.get(k) ?? 0) < a.agruparMs) return;
    ultimas.set(k, agora);
    if (ultimas.size > 5000) ultimas.clear();
  }
  try {
    const lead = a.leadId ? await one<{ responsavel_id: number | null }>('SELECT responsavel_id FROM leads WHERE id = $1', [a.leadId]) : undefined;
    const subs = await query<{ id: number; endpoint: string; p256dh: string; auth: string }>(
      `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_inscricoes s JOIN usuarios u ON u.id = s.usuario_id
       WHERE u.ativo AND COALESCE((s.prefs ->> $1)::boolean, true)
         AND ($2::bigint[] IS NULL OR u.id = ANY($2))
         AND (u.papel = 'admin' OR $3::bigint IS NULL OR u.id = $3 OR $4::boolean)`,
      [a.tipo, a.usuarios ?? null, lead?.responsavel_id ?? null, !lead],
    );
    const payload = JSON.stringify({ title: a.titulo.slice(0, 80), body: a.corpo.slice(0, 240), url: a.url, tag: a.leadId ? `lead-${a.leadId}` : a.tipo });
    await Promise.all(
      subs.map(async (s) => {
        try {
          await enviar({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
        } catch (err) {
          const st = (err as any)?.statusCode;
          if (st === 404 || st === 410) await query('DELETE FROM push_inscricoes WHERE id = $1', [s.id]); // aparelho saiu
          else console.error('[push]', st ?? '', (err as Error).message);
        }
      }),
    );
  } catch (err) {
    console.error('[push]', (err as Error).message);
  }
}
