import { config } from '../config.js';
import { query } from '../db.js';
import { condominio } from '../perfil.js';
import { agenteAtivo, handleWithAgente } from './agente.js';
import { logActivity, type Lead } from './leads.js';

/** Minutos sem resposta da equipe até o assistente voltar (0 = desligado). Padrão: 20 no condomínio, desligado no CRM. */
export const minutosRetorno = () => config.BOT_RETORNO_MINUTOS ?? (condominio ? 20 : 0);

/**
 * Conversa pausada (a equipe respondeu ou assumiu) em que o morador escreveu e ninguém da equipe respondeu
 * em N minutos: volta para a fila e o assistente de IA responde. Só olha mensagens das últimas 6 horas,
 * para não responder conversa antiga. Depois que o assistente responde, a última mensagem deixa de ser do
 * morador, então não repete até ele escrever de novo.
 */
export async function devolverAoAssistente(): Promise<number> {
  const min = minutosRetorno();
  if (min <= 0 || !(await agenteAtivo())) return 0;
  const leads = await query<Lead>(
    `SELECT l.* FROM leads l
     JOIN LATERAL (SELECT direcao, tipo, criado_em FROM mensagens WHERE lead_id = l.id ORDER BY id DESC LIMIT 1) u ON true
     WHERE (l.repasse_pausado OR l.responsavel_id IS NOT NULL) AND l.bloqueado_em IS NULL AND l.nao_lead_em IS NULL
       AND u.direcao = 'entrada' AND u.tipo <> 'reaction'
       AND u.criado_em < now() - make_interval(mins => $1) AND u.criado_em > now() - interval '6 hours'
     LIMIT 50`,
    [min],
  );
  for (const l of leads) {
    await query('UPDATE leads SET repasse_pausado = false, responsavel_id = NULL, atualizado_em = now() WHERE id = $1', [l.id]);
    await logActivity(l.id, 'repasse', `Assistente voltou: ${min} min sem resposta da equipe`);
    void handleWithAgente({ ...l, repasse_pausado: false, responsavel_id: null });
  }
  return leads.length;
}

let timer: NodeJS.Timeout | undefined;
export function iniciarRetorno(intervaloMs = 60_000) {
  if (timer || minutosRetorno() <= 0) return;
  let rodando = false;
  timer = setInterval(() => {
    if (rodando) return;
    rodando = true;
    devolverAoAssistente()
      .catch((err) => console.error('[retorno]', err))
      .finally(() => (rodando = false));
  }, intervaloMs);
  timer.unref();
}
