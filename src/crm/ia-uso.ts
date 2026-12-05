import { one, query } from '../db.js';
import { getSetting, setSetting } from './settings.js';
import { notificar } from './push.js';

/**
 * Consumo da API da Anthropic. A API não informa o saldo de créditos, então o CRM soma o custo
 * de cada chamada (tokens × preço oficial) e desconta do saldo que o admin informou.
 */

/** Preço em US$ por milhão de tokens: entrada, saída, leitura de cache, escrita de cache (5 min). */
const PRECOS: Record<string, [number, number, number, number]> = {
  'claude-opus-5-5': [4, 20, 0.2, 5],
  'claude-opus-5': [5, 25, 0.5, 6.25],
  'claude-opus-4-8': [5, 25, 0.5, 6.25],
  'claude-sonnet-5-5': [2, 10, 0.1, 2.5],
  'claude-sonnet-5': [2, 10, 0.2, 2.5],
  'claude-haiku-5-5': [0.1, 0.5, 0.01, 0.125],
};

function preco(modelo: string) {
  const m = Object.keys(PRECOS)
    .sort((a, b) => b.length - a.length)
    .find((k) => modelo.startsWith(k));
  return PRECOS[m ?? 'claude-opus-5-5'];
}

export function custoUsd(modelo: string, u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }) {
  const [i, o, cr, cw] = preco(modelo);
  return ((u.input_tokens ?? 0) * i + (u.output_tokens ?? 0) * o + (u.cache_read_input_tokens ?? 0) * cr + (u.cache_creation_input_tokens ?? 0) * cw) / 1_000_000;
}

export interface SaldoIa {
  valorUsd: number; // saldo informado
  definidoEm: string; // quando foi informado
  alertaUsd: number; // avisa abaixo disso
  avisadoEm?: string | null;
}

export const getSaldo = () => getSetting<SaldoIa | null>('ia_saldo', null);

export async function setSaldo(valorUsd: number, alertaUsd?: number) {
  const atual = await getSaldo();
  await setSetting('ia_saldo', { valorUsd, definidoEm: new Date().toISOString(), alertaUsd: alertaUsd ?? atual?.alertaUsd ?? 5, avisadoEm: null } satisfies SaldoIa);
}

/** Registra uma chamada; se o saldo estimado cair abaixo do alerta, avisa os admins uma vez. */
export async function registrarUso(resp: any, modo: 'atender' | 'organizar', leadId: number | null, modeloPedido: string) {
  const u = resp?.usage;
  if (!u) return;
  const modelo = String(resp.model || modeloPedido);
  try {
    await query(
      'INSERT INTO ia_uso (lead_id, modo, modelo, entrada, saida, cache_leitura, cache_escrita, custo_usd) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [leadId, modo, modelo, u.input_tokens ?? 0, u.output_tokens ?? 0, u.cache_read_input_tokens ?? 0, u.cache_creation_input_tokens ?? 0, custoUsd(modelo, u)],
    );
    const s = await getSaldo();
    if (!s || s.avisadoEm) return;
    const r = await resumoUso();
    if (r.saldoEstimado != null && r.saldoEstimado < s.alertaUsd) {
      await setSetting('ia_saldo', { ...s, avisadoEm: new Date().toISOString() });
      const admins = await query<{ id: number }>("SELECT id FROM usuarios WHERE ativo AND papel = 'admin'");
      void notificar({ tipo: 'avisos', usuarios: admins.map((a) => a.id), titulo: 'Créditos da IA acabando', corpo: `Saldo estimado: US$ ${r.saldoEstimado.toFixed(2)}. Recarregue no Console da Anthropic para a IA não parar.`, url: '/painel/inicio' });
    }
  } catch (err) {
    console.error('[ia-uso]', (err as Error).message);
  }
}

export async function resumoUso() {
  const s = await getSaldo();
  const r = await one<{ hoje: string; mes: string; chamadas_mes: number; desde: string | null }>(
    `SELECT COALESCE(sum(custo_usd) FILTER (WHERE criado_em >= date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'), 0) AS hoje,
            COALESCE(sum(custo_usd) FILTER (WHERE criado_em >= date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo'), 0) AS mes,
            count(*) FILTER (WHERE criado_em >= date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')::int AS chamadas_mes,
            CASE WHEN $1::timestamptz IS NULL THEN NULL ELSE COALESCE(sum(custo_usd) FILTER (WHERE criado_em >= $1::timestamptz), 0) END AS desde
     FROM ia_uso`,
    [s?.definidoEm ?? null],
  );
  return {
    hoje: Number(r?.hoje ?? 0),
    mes: Number(r?.mes ?? 0),
    chamadasMes: r?.chamadas_mes ?? 0,
    saldo: s,
    saldoEstimado: s ? s.valorUsd - Number(r?.desde ?? 0) : null,
  };
}
