import { one, query } from '../db.js';
import * as wa from '../whatsapp/client.js';
import { logActivity, recordOutgoing, type Lead } from './leads.js';

/** Quem recebe: filtros opcionais por projeto, etapa, etiqueta e atividade recente. */
export interface FiltroPublico {
  projeto?: number | null;
  etapa?: number | null;
  etiqueta?: string | null;
  /** Só quem mandou mensagem nos últimos N dias (0 = todos). */
  dias?: number | null;
  /** Modo condomínio: só moradores desta torre (pelo apartamento ligado). */
  torre?: string | null;
  /** Modo condomínio: proprietário, inquilino, morador ou outro. */
  vinculo?: string | null;
  /** Modo condomínio: com apartamento, só confirmados ou sem apartamento. */
  cadastro?: 'com' | 'confirmado' | 'sem' | null;
}

export interface Transmissao {
  id: number;
  nome: string;
  template: string;
  idioma: string;
  corpo: string | null;
  params: string[];
  filtro: FiltroPublico;
  status: 'enviando' | 'concluida' | 'cancelada';
  criado_por: number | null;
  criado_em: Date;
  concluida_em: Date | null;
}

/** Palavras que tiram o contato das próximas transmissões. */
export const PALAVRAS_SAIR = /^\s*(sair|parar|pare|stop|cancelar|descadastrar|n[aã]o quero mais)\s*[.!]*\s*$/i;

/** Contatos que podem receber transmissão: não bloqueados, não "não é lead" e que não pediram para sair. */
function wherePublico(f: FiltroPublico): { sql: string; args: unknown[] } {
  const args: unknown[] = [];
  const cond = ['l.bloqueado_em IS NULL', 'l.nao_lead_em IS NULL', 'l.optout_em IS NULL'];
  if (f.projeto) cond.push(`l.projeto_id = $${args.push(f.projeto)}`);
  if (f.etapa) cond.push(`l.etapa_id = $${args.push(f.etapa)}`);
  if (f.etiqueta) cond.push(`$${args.push(f.etiqueta)} = ANY(l.etiquetas)`);
  if (f.dias && f.dias > 0) cond.push(`l.ultima_entrada_em >= now() - make_interval(days => $${args.push(Math.floor(f.dias))})`);
  if (f.torre) cond.push(`l.unidade_id IN (SELECT id FROM unidades WHERE torre = $${args.push(f.torre)})`);
  if (f.vinculo) cond.push(`l.vinculo = $${args.push(f.vinculo)}`);
  if (f.cadastro === 'com') cond.push('l.unidade_id IS NOT NULL');
  if (f.cadastro === 'confirmado') cond.push('l.unidade_id IS NOT NULL AND l.unidade_confirmada_em IS NOT NULL');
  if (f.cadastro === 'sem') cond.push('l.unidade_id IS NULL');
  return { sql: cond.join(' AND '), args };
}

export async function contarPublico(f: FiltroPublico): Promise<{ total: number; sairam: number }> {
  const w = wherePublico(f);
  const total = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM leads l WHERE ${w.sql}`, w.args))?.n ?? 0;
  const s = wherePublico({ ...f });
  const sairam = (await one<{ n: number }>(`SELECT count(*)::int AS n FROM leads l WHERE ${s.sql.replace('l.optout_em IS NULL', 'l.optout_em IS NOT NULL')}`, s.args))?.n ?? 0;
  return { total, sairam };
}

const VINCULO_PLURAL: Record<string, string> = { proprietario: 'proprietários', inquilino: 'inquilinos', morador: 'moradores', outro: 'outros' };
const CADASTRO_NOME: Record<string, string> = { com: 'com apartamento', confirmado: 'com apartamento confirmado', sem: 'sem apartamento' };

/** Resumo do público em palavras, para a tela do aviso: "Torre A · proprietários · com apartamento". */
export function descreverPublico(f: FiltroPublico): string {
  const partes: string[] = [];
  if (f.torre) partes.push(`Torre ${f.torre}`);
  if (f.vinculo) partes.push(VINCULO_PLURAL[f.vinculo] ?? f.vinculo);
  if (f.cadastro) partes.push(CADASTRO_NOME[f.cadastro] ?? f.cadastro);
  if (f.etiqueta) partes.push(`#${f.etiqueta}`);
  if (f.dias) partes.push(f.dias === 1 ? 'falou nas últimas 24h' : `falou nos últimos ${f.dias} dias`);
  return partes.length ? partes.join(' · ') : 'Todos';
}

/** Troca {nome} pelo primeiro nome do contato. */
export const paramsDoLead = (params: string[], lead: Lead) => {
  // Sem nome salvo nem nome do WhatsApp, evita mandar o telefone no lugar do nome.
  const primeiro = (lead.nome || lead.nome_perfil || '').trim().split(/\s+/)[0] || 'tudo bem';
  return params.map((p) => p.replace(/\{nome\}/gi, primeiro));
};

/** Cria a transmissão com a fila de envios. O envio acontece aos poucos em `processarTransmissoes`. */
export async function criarTransmissao(t: { nome: string; template: string; idioma: string; corpo: string | null; params: string[]; filtro: FiltroPublico }, usuarioId: number): Promise<{ id: number; total: number }> {
  const w = wherePublico(t.filtro);
  const r = await one<{ id: number }>(
    'INSERT INTO transmissoes (nome, template, idioma, corpo, params, filtro, criado_por) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id',
    [t.nome, t.template, t.idioma, t.corpo, JSON.stringify(t.params), JSON.stringify(t.filtro), usuarioId],
  );
  const ins = await query(`INSERT INTO transmissao_envios (transmissao_id, lead_id) SELECT $${w.args.length + 1}, l.id FROM leads l WHERE ${w.sql} ORDER BY l.id RETURNING id`, [...w.args, r!.id]);
  if (!ins.length) await query("UPDATE transmissoes SET status = 'concluida', concluida_em = now() WHERE id = $1", [r!.id]);
  void processarTransmissoes();
  return { id: r!.id, total: ins.length };
}

export async function cancelarTransmissao(id: number) {
  await query("UPDATE transmissoes SET status = 'cancelada', concluida_em = now() WHERE id = $1 AND status = 'enviando'", [id]);
  await query("UPDATE transmissao_envios SET status = 'pulado', erro = 'transmissão cancelada' WHERE transmissao_id = $1 AND status = 'pendente'", [id]);
}

/** Ritmo do envio. A Meta aceita bem mais, mas assim o painel não trava e falhas aparecem cedo. */
export const transmissaoTempos = { porRodada: 20, intervaloMs: 3000 };

let rodando = false;
/** Envia o próximo lote de cada transmissão em andamento. */
export async function processarTransmissoes(): Promise<number> {
  if (rodando) return 0;
  rodando = true;
  let enviados = 0;
  try {
    const pend = await query<{ envio: number; lead_id: number; transmissao_id: number }>(
      `SELECT e.id AS envio, e.lead_id, e.transmissao_id FROM transmissao_envios e JOIN transmissoes t ON t.id = e.transmissao_id
       WHERE e.status = 'pendente' AND t.status = 'enviando' ORDER BY e.transmissao_id, e.id LIMIT $1`,
      [transmissaoTempos.porRodada],
    );
    const cache = new Map<number, Transmissao>();
    for (const p of pend) {
      let t = cache.get(p.transmissao_id);
      if (!t) {
        t = (await one<Transmissao>('SELECT * FROM transmissoes WHERE id = $1', [p.transmissao_id]))!;
        cache.set(t.id, t);
      }
      const lead = await one<Lead & { optout_em: Date | null }>('SELECT * FROM leads WHERE id = $1', [p.lead_id]);
      // Pode ter mudado desde que a fila foi montada.
      if (!lead || lead.bloqueado_em || lead.nao_lead_em || lead.optout_em) {
        await query("UPDATE transmissao_envios SET status = 'pulado', erro = 'contato saiu da lista' WHERE id = $1", [p.envio]);
        continue;
      }
      const params = paramsDoLead(t.params, lead);
      const texto = t.corpo ? wa.preencherTemplate(t.corpo, params) : `[template: ${t.template}]`;
      try {
        const r = await wa.sendTemplate(lead.wa_id, t.template, t.idioma, params);
        // Sai como automação: não vira dono nem pausa o atendimento automático do contato.
        await recordOutgoing(lead.id, { waMessageId: r.id, direcao: 'automacao', tipo: 'template', texto, status: r.simulated ? 'simulado' : 'enviando' });
        await query("UPDATE transmissao_envios SET status = 'enviado', wa_message_id = $2, enviado_em = now() WHERE id = $1", [p.envio, r.id ?? null]);
        enviados++;
      } catch (err) {
        const erro = (err as Error).message.slice(0, 500);
        await recordOutgoing(lead.id, { direcao: 'automacao', tipo: 'template', texto, status: 'failed', erro });
        await query("UPDATE transmissao_envios SET status = 'falhou', erro = $2, enviado_em = now() WHERE id = $1", [p.envio, erro]);
      }
    }
    await query(
      `UPDATE transmissoes t SET status = 'concluida', concluida_em = now() WHERE t.status = 'enviando'
       AND NOT EXISTS (SELECT 1 FROM transmissao_envios e WHERE e.transmissao_id = t.id AND e.status = 'pendente')`,
    );
  } catch (err) {
    console.error('[transmissao]', (err as Error).message);
  } finally {
    rodando = false;
  }
  return enviados;
}

export function iniciarTransmissoes() {
  const loop = async () => {
    await processarTransmissoes();
    setTimeout(loop, transmissaoTempos.intervaloMs).unref();
  };
  setTimeout(loop, 5000).unref();
}

/** O contato respondeu SAIR: não recebe mais transmissões (a conversa normal continua). */
export async function registrarSaida(leadId: number) {
  const r = await query('UPDATE leads SET optout_em = now() WHERE id = $1 AND optout_em IS NULL RETURNING id', [leadId]);
  if (r.length) await logActivity(leadId, 'optout', 'Pediu para não receber transmissões');
}

export async function setOptout(leadId: number, sair: boolean, usuarioId?: number) {
  await query(sair ? 'UPDATE leads SET optout_em = now() WHERE id = $1' : 'UPDATE leads SET optout_em = NULL WHERE id = $1', [leadId]);
  await logActivity(leadId, 'optout', sair ? 'Fora das transmissões' : 'Voltou a receber transmissões', undefined, usuarioId);
}

/** Números por situação: na fila, enviado, entregue, lido, falhou, pulado. */
export async function resumoEnvios(id: number) {
  return (
    (await one<{ total: number; pendente: number; enviado: number; entregue: number; lido: number; falhou: number; pulado: number; respondeu: number }>(
      `SELECT count(*)::int AS total,
        count(*) FILTER (WHERE e.status = 'pendente')::int AS pendente,
        count(*) FILTER (WHERE e.status = 'enviado')::int AS enviado,
        count(*) FILTER (WHERE e.status = 'enviado' AND m.status IN ('delivered', 'read'))::int AS entregue,
        count(*) FILTER (WHERE e.status = 'enviado' AND m.status = 'read')::int AS lido,
        count(*) FILTER (WHERE e.status = 'falhou' OR m.status = 'failed')::int AS falhou,
        count(*) FILTER (WHERE e.status = 'pulado')::int AS pulado,
        count(*) FILTER (WHERE e.status = 'enviado' AND EXISTS (SELECT 1 FROM mensagens r WHERE r.lead_id = e.lead_id AND r.direcao = 'entrada' AND r.id > m.id))::int AS respondeu
       FROM transmissao_envios e LEFT JOIN mensagens m ON m.wa_message_id = e.wa_message_id WHERE e.transmissao_id = $1`,
      [id],
    )) ?? { total: 0, pendente: 0, enviado: 0, entregue: 0, lido: 0, falhou: 0, pulado: 0, respondeu: 0 }
  );
}
