import { config } from '../config.js';
import { query } from '../db.js';
import { condominio } from '../perfil.js';
import { agenteAtivo, handleWithAgente } from './agente.js';
import { botAtivo } from './fluxo.js';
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

/** Horas sem a equipe falar na conversa para ela ser considerada encerrada (a IA responde na hora). */
export const HORAS_ENCERRADA = 2;

/**
 * Morador escreveu numa conversa pausada em que a equipe (ou a transferência) não fala há mais de HORAS_ENCERRADA:
 * o atendimento já tinha acabado e alguém esqueceu de reativar. Volta para a fila na hora, sem esperar os minutos.
 * Vale também com a IA desligada: aí quem responde é o menu (Typebot), e a conversa não fica parada para sempre.
 * Devolve o lead atualizado (ou o mesmo, se nada mudou).
 */
export async function retomarConversaEncerrada<T extends Lead>(lead: T): Promise<T> {
  if (!(lead.repasse_pausado || lead.responsavel_id) || lead.bloqueado_em || lead.nao_lead_em) return lead;
  if (minutosRetorno() <= 0) return lead;
  const ia = await agenteAtivo();
  if (!ia && !(await botAtivo())) return lead;
  const r = await query<{ ultima: Date | null }>("SELECT max(criado_em) AS ultima FROM mensagens WHERE lead_id = $1 AND direcao <> 'entrada'", [lead.id]);
  const ultima = r[0]?.ultima;
  if (!ultima && !ia) return lead; // ninguém falou ainda: conversa que a equipe acabou de assumir
  if (ultima && new Date(ultima).getTime() > Date.now() - HORAS_ENCERRADA * 3600_000) return lead;
  await query('UPDATE leads SET repasse_pausado = false, responsavel_id = NULL, atualizado_em = now() WHERE id = $1', [lead.id]);
  await logActivity(lead.id, 'repasse', `${ia ? 'Assistente' : 'Bot'} voltou: a equipe não falava na conversa havia mais de ${HORAS_ENCERRADA} h`);
  return { ...lead, repasse_pausado: false, responsavel_id: null };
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
