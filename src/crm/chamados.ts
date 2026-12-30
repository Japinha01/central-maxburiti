import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import * as wa from '../whatsapp/client.js';
import type { Formulario } from '../whatsapp/webhook.js';
import { getLead, recordOutgoing, windowOpen, type Lead } from './leads.js';
import { lerUnidade } from './unidades.js';

/**
 * Chamados de manutenção (modo condomínio): abertos pelo formulário do WhatsApp (Flow "Abrir Chamado")
 * ou pela equipe no painel. Cada mudança fica na linha do tempo (chamado_eventos) e pode ser avisada ao morador.
 */

export const STATUS: [string, string][] = [
  ['aberto', 'Aberto'],
  ['andamento', 'Em andamento'],
  ['construtora', 'Com a construtora'],
  ['concluido', 'Concluído'],
  ['cancelado', 'Cancelado'],
];
export const nomeStatus = (s: string) => STATUS.find(([k]) => k === s)?.[1] ?? s;

export const URGENCIAS: [string, string][] = [
  ['baixa', 'Baixa'],
  ['media', 'Média'],
  ['alta', 'Alta'],
];
export const nomeUrgencia = (u: string) => URGENCIAS.find(([k]) => k === u)?.[1] ?? u;

/** Categorias do formulário atual (Flow "Abrir Chamado"). */
export const CATEGORIAS = ['Elétrica', 'Hidráulica', 'Elevador', 'Portão/portaria', 'Interfone/câmeras', 'Infiltração', 'Limpeza', 'Jardim', 'Piscina/lazer', 'Outro'];

export interface Chamado {
  id: number;
  protocolo: string;
  lead_id: number | null;
  unidade_id: number | null;
  nome_informado: string | null;
  unidade_informada: string | null;
  categoria: string;
  local: string | null;
  area: 'comum' | 'unidade';
  urgencia: string;
  status: string;
  descricao: string | null;
  responsavel_id: number | null;
  responsavel_externo: string | null;
  origem: string;
  criado_em: Date;
  atualizado_em: Date;
  concluido_em: Date | null;
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const txt = (v: unknown, n: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, n) : '');

/**
 * Opção de lista do Flow: pode vir como o título ("Elétrica") ou como o id da opção ("1_Eletrica", "portao_portaria").
 * Volta o nome da lista conhecida, ou o texto arrumado.
 */
export function lerOpcao(v: unknown, conhecidas: string[] = []): string {
  const bruto = txt(v, 120);
  if (!bruto) return '';
  const limpo = bruto.replace(/^\d+[_\-.\s]+/, '').replace(/_/g, ' ').trim();
  const chave = (s: string) => semAcento(s).replace(/[^a-z0-9]/g, '');
  const achou = conhecidas.find((c) => chave(c) === chave(limpo) || chave(c) === chave(bruto));
  if (achou) return achou;
  return limpo.charAt(0).toUpperCase() + limpo.slice(1);
}

export function lerUrgencia(v: unknown): 'baixa' | 'media' | 'alta' {
  const u = semAcento(txt(v, 40));
  if (/alta|urgente|emergencia/.test(u)) return 'alta';
  if (/baixa|pode esperar/.test(u)) return 'baixa';
  return 'media';
}

/** Problema dentro do apartamento vai para a assistência técnica da construtora; o resto é área comum. */
export const ehDaUnidade = (local: string) => /minha unidade|meu apartamento|dentro do (apto|apartamento)|^unidade$|^apartamento$/.test(semAcento(local));

export interface DadosChamado {
  categoria: string;
  local: string;
  unidade: string;
  descricao: string;
  urgencia: 'baixa' | 'media' | 'alta';
  nome: string;
  area: 'comum' | 'unidade';
}

/** Campos do Flow de chamado: categoria, local, unidade, descricao, urgencia, nome. */
export function lerChamado(f: Formulario): DadosChamado {
  const d = f.dados;
  const local = lerOpcao(d.local);
  const areaInformada = semAcento(txt(d.area, 40));
  return {
    categoria: lerOpcao(d.categoria, CATEGORIAS) || 'Outro',
    local,
    unidade: txt(d.unidade ?? d.apartamento ?? d.apto, 40),
    descricao: txt(d.descricao ?? d.relato, 2000),
    urgencia: lerUrgencia(d.urgencia),
    nome: txt(d.nome, 120),
    area: /unidade|apart/.test(areaInformada) || ehDaUnidade(local) ? 'unidade' : 'comum',
  };
}

/** O formulário é de chamado? Vaga e cadastro têm token próprio (etapa 4). */
export const ehFormularioDeChamado = (f: Formulario) =>
  !/^(vaga|cadastro)/i.test(f.token) && (/^chamado/i.test(f.token) || 'categoria' in f.dados || 'descricao' in f.dados);

/** Texto curto que aparece na conversa no lugar de "[resposta de formulário]". */
export const resumoChamado = (c: DadosChamado) =>
  `📝 Chamado: ${c.categoria}${c.local ? ` · ${c.local}` : ''}${c.unidade ? ` · Apto ${c.unidade}` : ''}${c.descricao ? `\n${c.descricao}` : ''}`;

/** Protocolo AAMMDDHHmm no horário de Brasília (o mesmo formato do bot atual). */
export function protocoloDe(d = new Date()): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Sao_Paulo', year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}${p.month}${p.day}${p.hour}${p.minute}`;
}

async function unidadeDoTexto(texto: string): Promise<number | null> {
  const u = texto ? lerUnidade(texto) : null;
  if (!u) return null;
  return (await one<{ id: number }>('SELECT id FROM unidades WHERE torre = $1 AND numero = $2', [u.torre, u.numero]))?.id ?? null;
}

export async function evento(chamadoId: number, tipo: string, texto: string, usuarioId?: number | null, avisou = false) {
  await query('INSERT INTO chamado_eventos (chamado_id, tipo, texto, usuario_id, avisou_morador) VALUES ($1, $2, $3, $4, $5)', [chamadoId, tipo, texto, usuarioId ?? null, avisou]);
}

/** Cria o chamado com protocolo único (se repetir no mesmo minuto, ganha -2, -3…). */
export async function criarChamado(
  c: DadosChamado & { leadId: number | null; origem: 'whatsapp' | 'painel' | 'ia' },
  usuarioId?: number,
): Promise<Chamado> {
  const lead = c.leadId ? await getLead(c.leadId) : undefined;
  // O apartamento escrito no formulário vale mais; sem ele, o apartamento já ligado ao morador.
  const unidadeId = (await unidadeDoTexto(c.unidade)) ?? lead?.unidade_id ?? null;
  const base = protocoloDe();
  for (let i = 1; ; i++) {
    const protocolo = i === 1 ? base : `${base}-${i}`;
    try {
      const novo = await tx(async (db) => {
        const r = await db.query<Chamado>(
          `INSERT INTO chamados (protocolo, lead_id, unidade_id, nome_informado, unidade_informada, categoria, local, area, urgencia, descricao, origem)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
          [protocolo, c.leadId, unidadeId, c.nome || null, c.unidade || null, c.categoria, c.local || null, c.area, c.urgencia, c.descricao || null, c.origem],
        );
        const quem = c.origem === 'painel' ? 'Aberto pela equipe' : 'Aberto pelo morador no WhatsApp';
        await db.query('INSERT INTO chamado_eventos (chamado_id, tipo, texto, usuario_id) VALUES ($1, $2, $3, $4)', [r.rows[0].id, 'aberto', quem, usuarioId ?? null]);
        return r.rows[0];
      });
      return novo;
    } catch (err) {
      if ((err as any)?.code !== '23505' || i > 50) throw err;
    }
  }
}

export async function enviarAoMorador(lead: Lead, texto: string, envio: () => Promise<wa.SendResult>, opts: { usuarioId?: number; tipo?: string; direcao?: 'saida' | 'automacao' }) {
  const direcao = opts.direcao ?? 'saida';
  let r: wa.SendResult;
  try {
    r = await envio();
  } catch (err) {
    const erro = (err as Error).message;
    await recordOutgoing(lead.id, { usuarioId: opts.usuarioId, direcao, tipo: opts.tipo ?? 'text', texto, status: 'failed', erro });
    return { ok: false as const, erro };
  }
  // A mensagem já saiu: um erro ao gravar não pode virar "falhou" na conversa (o morador recebeu).
  try {
    await recordOutgoing(lead.id, { usuarioId: opts.usuarioId, waMessageId: r.id, direcao, tipo: opts.tipo ?? 'text', texto, status: r.simulated ? 'simulado' : 'enviando' });
  } catch (err) {
    console.error('Mensagem enviada, mas não gravada na conversa:', (err as Error).message);
  }
  return { ok: true as const };
}

/** Resposta automática ao morador logo depois do formulário. */
export async function confirmarAoMorador(lead: Lead, c: Chamado) {
  let t = `✅ Chamado registrado!\n\n*Protocolo:* ${c.protocolo}\n*Assunto:* ${c.categoria}${c.local ? `\n*Local:* ${c.local}` : ''}\n\nA administração já recebeu e você é avisado aqui quando houver novidade. Se quiser, mande fotos nesta conversa.`;
  if (c.area === 'unidade') {
    t += `\n\nProblema dentro do apartamento é atendido pela assistência técnica da construtora. Registre também no portal: ${config.CONDOMINIO_PORTAL_CONSTRUTORA}`;
  }
  return enviarAoMorador(lead, t, () => wa.sendText(lead.wa_id, t), { direcao: 'automacao' });
}

const FRASE_STATUS: Record<string, string> = {
  aberto: 'foi reaberto',
  andamento: 'está em andamento: a equipe já está cuidando',
  construtora: 'foi encaminhado para a assistência técnica da construtora',
  concluido: 'foi concluído. Obrigado por avisar!',
  cancelado: 'foi cancelado',
};

export const textoAviso = (c: Pick<Chamado, 'protocolo' | 'categoria'>, status: string, recado?: string) =>
  `Seu chamado *${c.protocolo}* (${c.categoria}) ${FRASE_STATUS[status] ?? `mudou para ${nomeStatus(status)}`}.${recado ? `\n\n${recado}` : ''}`;

/**
 * Avisa o morador da mudança. Na janela de 24h vai como texto (com o recado da equipe);
 * fora dela, só pelo template de utilidade (CHAMADO_TEMPLATE), que não leva o recado.
 */
export async function avisarMorador(c: Chamado, status: string, recado: string, usuarioId?: number): Promise<{ ok: boolean; erro?: string }> {
  const lead = c.lead_id ? await getLead(c.lead_id) : undefined;
  if (!lead) return { ok: false, erro: 'chamado sem morador no WhatsApp' };
  if (lead.bloqueado_em) return { ok: false, erro: 'contato bloqueado' };
  if (windowOpen(lead)) {
    const t = textoAviso(c, status, recado);
    return enviarAoMorador(lead, t, () => wa.sendText(lead.wa_id, t), { usuarioId });
  }
  if (!config.CHAMADO_TEMPLATE) return { ok: false, erro: 'fora da janela de 24h e sem template de aviso' };
  const params = [c.protocolo, c.categoria, nomeStatus(status)];
  const t = `[template ${config.CHAMADO_TEMPLATE}] ${textoAviso(c, status)}`;
  return enviarAoMorador(lead, t, () => wa.sendTemplate(lead.wa_id, config.CHAMADO_TEMPLATE, 'pt_BR', params), { usuarioId, tipo: 'template' });
}

export async function getChamado(id: number) {
  return one<Chamado>('SELECT * FROM chamados WHERE id = $1', [id]);
}

/** Muda o status, registra na linha do tempo e (se pedido) avisa o morador. */
export async function mudarStatus(id: number, status: string, opts: { usuarioId?: number; avisar?: boolean; recado?: string } = {}) {
  if (!STATUS.some(([k]) => k === status)) throw new Error('status inválido');
  const antes = await getChamado(id);
  if (!antes) throw new Error('chamado não encontrado');
  const recado = (opts.recado ?? '').trim().slice(0, 1000);
  if (antes.status === status && !recado) return { mudou: false, avisou: false as boolean, erro: undefined as string | undefined };
  const c =
    antes.status === status
      ? antes
      : (await one<Chamado>(
          `UPDATE chamados SET status = $2, atualizado_em = now(),
             concluido_em = CASE WHEN $2 = 'concluido' THEN now() WHEN $2 = 'cancelado' THEN concluido_em ELSE NULL END,
             responsavel_externo = CASE WHEN $2 = 'construtora' AND COALESCE(responsavel_externo, '') = '' AND responsavel_id IS NULL THEN 'Construtora' ELSE responsavel_externo END
           WHERE id = $1 RETURNING *`,
          [id, status],
        ))!;
  let r: { ok: boolean; erro?: string } = { ok: false };
  if (opts.avisar) r = await avisarMorador(c, status, recado, opts.usuarioId);
  const texto =
    (antes.status === status ? `Recado: ${recado}` : `${nomeStatus(antes.status)} → ${nomeStatus(status)}${recado ? ` · Recado: ${recado}` : ''}`) +
    (opts.avisar && !r.ok ? ` (morador não avisado: ${r.erro})` : '');
  await evento(id, antes.status === status ? 'aviso' : 'status', texto, opts.usuarioId, r.ok);
  return { mudou: antes.status !== status, avisou: r.ok, erro: opts.avisar && !r.ok ? r.erro : undefined };
}

/** Responsável: alguém da equipe ou alguém de fora (ex.: "Empresa do elevador"). */
export async function definirResponsavel(id: number, usuario: number | null, externo: string, usuarioId?: number) {
  const ext = externo.trim().slice(0, 120) || null;
  const antes = await getChamado(id);
  if (!antes) throw new Error('chamado não encontrado');
  if (antes.responsavel_id === usuario && (antes.responsavel_externo ?? null) === ext) return false;
  await query('UPDATE chamados SET responsavel_id = $2, responsavel_externo = $3, atualizado_em = now() WHERE id = $1', [id, usuario, ext]);
  const nome = usuario ? (await one<{ nome: string }>('SELECT nome FROM usuarios WHERE id = $1', [usuario]))?.nome : null;
  const quem = [nome, ext].filter(Boolean).join(' · ');
  await evento(id, 'responsavel', quem ? `Responsável: ${quem}` : 'Sem responsável', usuarioId);
  return true;
}

export async function anotar(id: number, texto: string, usuarioId?: number) {
  const t = texto.trim().slice(0, 2000);
  if (!t) return false;
  await evento(id, 'nota', t, usuarioId);
  await query('UPDATE chamados SET atualizado_em = now() WHERE id = $1', [id]);
  return true;
}

/** Botão "Abrir Chamado" do menu: manda o formulário (se o ID do Flow estiver configurado). */
export const BOTAO_CHAMADO = /^\s*abrir\s+chamado\s*$/i;

export async function enviarFormularioChamado(lead: Lead) {
  if (!config.WA_FLOW_CHAMADO_ID) return false;
  const corpo = 'Preencha o formulário para registrar seu chamado. A administração recebe na hora.';
  await enviarAoMorador(
    lead,
    `${corpo}\n[formulário: Abrir formulário]`,
    () => wa.sendFlow(lead.wa_id, { flowId: config.WA_FLOW_CHAMADO_ID!, token: `chamado-${lead.wa_id}`, corpo, botao: 'Abrir formulário', tela: 'CHAMADO' }),
    { direcao: 'automacao', tipo: 'interactive' },
  );
  return true;
}

/**
 * Fotos (e vídeos) que o morador mandou na conversa depois de abrir o chamado: do momento da abertura até o próximo
 * chamado dele, a conclusão (mais 1 dia) ou 30 dias, o que vier primeiro. A confirmação pede "mande fotos nesta conversa".
 */
export async function fotosDoChamado(c: Pick<Chamado, 'id' | 'lead_id' | 'criado_em' | 'concluido_em'>) {
  if (!c.lead_id) return [];
  return query<{ id: number; tipo: string; texto: string | null; criado_em: Date }>(
    `SELECT m.id, m.tipo, m.texto, m.criado_em FROM mensagens m
     WHERE m.lead_id = $1 AND m.direcao = 'entrada' AND m.tipo IN ('image', 'video') AND m.midia_id IS NOT NULL
       AND m.criado_em >= $2::timestamptz - interval '1 minute' -- a hora da mensagem vem da Meta, em segundos
       AND m.criado_em < LEAST(
         $2::timestamptz + interval '30 days',
         COALESCE($3::timestamptz + interval '1 day', 'infinity'),
         COALESCE((SELECT min(o.criado_em) FROM chamados o WHERE o.lead_id = $1 AND o.criado_em > $2 AND o.id <> $4), 'infinity'))
     ORDER BY m.id LIMIT 24`,
    [c.lead_id, c.criado_em, c.concluido_em ?? null, c.id],
  );
}
