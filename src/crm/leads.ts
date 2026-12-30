import { one, pool, query, tx, type Db } from '../db.js';
import type { IncomingMessage, StatusUpdate } from '../whatsapp/webhook.js';
import * as wa from '../whatsapp/client.js';
import { notificar } from './push.js';

export interface Lead {
  id: number;
  wa_id: string;
  nome_perfil: string | null;
  nome: string | null;
  empresa: string | null;
  email: string | null;
  origem: string | null;
  valor_centavos: number | null;
  etiquetas: string[];
  observacoes: string | null;
  projeto_id: number | null;
  responsavel_id: number | null;
  etapa_id: number | null;
  posicao: number;
  repasse_pausado: boolean;
  nao_lidas: number;
  ultima_entrada_em: Date | null;
  ultima_msg_em: Date | null;
  ultima_msg_texto: string | null;
  arquivado_em?: Date | null;
  nao_lead_em?: Date | null;
  optout_em?: Date | null;
  anuncio_em?: Date | null;
  anuncio_titulo?: string | null;
  nao_lead_motivo?: string | null;
  bloqueado_em?: Date | null;
  /** Modo condomínio: apartamento do morador. */
  unidade_id?: number | null;
  vinculo?: string | null;
  /** Cadastro feito pelo morador fica sem confirmação até a equipe confirmar. */
  unidade_confirmada_em?: Date | null;
  cadastro_pedido_em?: Date | null;
  cadastro_pedidos?: number;
  /** Morador pediu a equipe (menu "Falar com…" ou assistente): fica em destaque até alguém responder. */
  pedido_setor?: string | null;
  pedido_em?: Date | null;
  criado_em: Date;
}

export const displayName = (l: Pick<Lead, 'nome' | 'nome_perfil' | 'wa_id'>) => l.nome || l.nome_perfil || formatPhone(l.wa_id);

export function formatPhone(waId: string): string {
  const d = waId.replace(/\D/g, '');
  if (d.startsWith('55') && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    const rest = d.slice(4);
    return `(${ddd}) ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}`;
  }
  return '+' + d;
}

/** Normaliza o que a pessoa digitar ("(62) 99999-8888") para o formato da Meta. */
export function normalizePhone(input: string): string | null {
  let d = input.replace(/\D/g, '');
  if (d.length === 10 || d.length === 11) d = '55' + d;
  return d.length >= 10 && d.length <= 15 ? d : null;
}

/** Janela de 24h da Meta: fora dela só dá para mandar template. */
export const windowOpen = (l: Pick<Lead, 'ultima_entrada_em'>, now = new Date()) =>
  Boolean(l.ultima_entrada_em && now.getTime() - new Date(l.ultima_entrada_em).getTime() < 24 * 3600 * 1000);

export async function upsertLead(waId: string, profileName?: string, db: Db = pool): Promise<Lead> {
  const res = await db.query(
    `INSERT INTO leads (wa_id, nome_perfil) VALUES ($1, $2)
     ON CONFLICT (wa_id) DO UPDATE SET nome_perfil = COALESCE(EXCLUDED.nome_perfil, leads.nome_perfil)
     RETURNING *`,
    [waId, profileName ?? null],
  );
  return res.rows[0];
}

export async function getLead(id: number): Promise<Lead | undefined> {
  return one<Lead>('SELECT * FROM leads WHERE id = $1', [id]);
}

const preview = (tipo: string, texto?: string | null) => (texto ? texto.slice(0, 140) : `[${tipo}]`);

export async function recordIncoming(m: IncomingMessage): Promise<{ lead: Lead; inserted: boolean }> {
  return tx(async (db) => {
    const lead = await upsertLead(m.from, m.profileName, db);
    const ins = await db.query(
      `INSERT INTO mensagens (lead_id, wa_message_id, direcao, tipo, texto, midia_id, midia_mime, midia_nome, criado_em, dados)
       VALUES ($1, $2, 'entrada', $3, $4, $5, $6, $7, COALESCE($8, now()), $9)
       ON CONFLICT (wa_message_id) DO NOTHING RETURNING id`,
      [lead.id, m.waMessageId, m.type, m.text ?? null, m.mediaId ?? null, m.mediaMime ?? null, m.mediaName ?? null, m.timestamp ?? null, m.contatos ? JSON.stringify({ contatos: m.contatos }) : null],
    );
    const inserted = ins.rowCount === 1;
    if (inserted) {
      await db.query(
        `UPDATE leads SET nao_lidas = nao_lidas + 1, ultima_entrada_em = now(), ultima_msg_em = now(),
           ultima_msg_texto = $2, arquivado_em = NULL, atualizado_em = now() WHERE id = $1`,
        [lead.id, preview(m.type, m.text)],
      );
      // Anúncio "Clique para WhatsApp": a Meta não cobra as mensagens por até 7 dias.
      if (m.anuncio) {
        await db.query(
          "UPDATE leads SET anuncio_em = now(), anuncio_titulo = $2, origem = COALESCE(NULLIF(origem, ''), 'Anúncio (Clique para WhatsApp)') WHERE id = $1",
          [lead.id, m.anuncio.titulo ?? null],
        );
      }
    }
    return { lead, inserted };
  });
}

/**
 * Status de mensagens enviadas. Mensagens que a automação (Make/Typebot) mandou chegam aqui sem texto;
 * criamos um registro para elas aparecerem na conversa, e o Make pode completar o texto pela API.
 */
export async function applyStatus(s: StatusUpdate) {
  const upd = await query('UPDATE mensagens SET status = $2, erro = COALESCE($3, erro) WHERE wa_message_id = $1 RETURNING id', [
    s.waMessageId,
    s.status,
    s.error ?? null,
  ]);
  if (upd.length || !s.recipient || s.status === 'deleted') return;
  await tx(async (db) => {
    const lead = await upsertLead(s.recipient, undefined, db);
    await db.query(
      `INSERT INTO mensagens (lead_id, wa_message_id, direcao, tipo, texto, status, erro)
       VALUES ($1, $2, 'automacao', 'text', NULL, $3, $4) ON CONFLICT (wa_message_id) DO NOTHING`,
      [lead.id, s.waMessageId, s.status, s.error ?? null],
    );
    await db.query('UPDATE leads SET ultima_msg_em = GREATEST(ultima_msg_em, now()) WHERE id = $1 AND ultima_msg_em IS NOT NULL', [lead.id]);
  });
}

/** Grava uma mensagem enviada (pelo painel ou pela automação). Completa o registro se o status chegou antes. */
export async function recordOutgoing(
  leadId: number,
  msg: { usuarioId?: number; waMessageId?: string; direcao: 'saida' | 'automacao'; tipo: string; texto?: string | null; midiaId?: string; midiaMime?: string; midiaNome?: string; status?: string; erro?: string },
) {
  await tx(async (db) => {
    // Trava o contato ANTES de gravar a mensagem, na mesma ordem de recordIncoming e applyStatus (contato, depois mensagem).
    // Na ordem inversa, o status "sent" da Meta chegando junto com este registro dava "deadlock detected".
    await db.query('UPDATE leads SET ultima_msg_em = now(), ultima_msg_texto = $2, atualizado_em = now() WHERE id = $1', [
      leadId,
      (msg.direcao === 'saida' ? 'Você: ' : 'Bot: ') + preview(msg.tipo, msg.texto),
    ]);
    await db.query(
      `INSERT INTO mensagens (lead_id, wa_message_id, direcao, tipo, texto, midia_id, midia_mime, midia_nome, status, erro, usuario_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (wa_message_id) DO UPDATE SET direcao = EXCLUDED.direcao, tipo = EXCLUDED.tipo, usuario_id = COALESCE(EXCLUDED.usuario_id, mensagens.usuario_id),
         texto = COALESCE(EXCLUDED.texto, mensagens.texto), midia_id = COALESCE(EXCLUDED.midia_id, mensagens.midia_id),
         midia_mime = COALESCE(EXCLUDED.midia_mime, mensagens.midia_mime), midia_nome = COALESCE(EXCLUDED.midia_nome, mensagens.midia_nome)`,
      [leadId, msg.waMessageId ?? null, msg.direcao, msg.tipo, msg.texto ?? null, msg.midiaId ?? null, msg.midiaMime ?? null, msg.midiaNome ?? null, msg.status ?? null, msg.erro ?? null, msg.usuarioId ?? null],
    );
    // Quem da equipe responde uma conversa sem dono vira o dono, e o bot/agente para de responder.
    // O agente de IA não vira dono: a conversa dele fica visível para toda a equipe.
    const humano = msg.usuarioId ? (await db.query("SELECT 1 FROM usuarios WHERE id = $1 AND papel <> 'agente'", [msg.usuarioId])).rowCount : 0;
    if (humano && msg.direcao === 'saida') await db.query('UPDATE leads SET repasse_pausado = true WHERE id = $1 AND NOT repasse_pausado', [leadId]);
    if (humano) {
      const r = await db.query('UPDATE leads SET responsavel_id = $2 WHERE id = $1 AND responsavel_id IS NULL RETURNING id', [leadId, msg.usuarioId]);
      if (r.rowCount) {
        const u = (await db.query('SELECT nome FROM usuarios WHERE id = $1', [msg.usuarioId])).rows[0];
        await db.query('INSERT INTO atividades (lead_id, tipo, texto, usuario_id) VALUES ($1, $2, $3, $4)', [leadId, 'responsavel', `${u?.nome ?? 'Alguém'} assumiu a conversa`, msg.usuarioId]);
      }
    }
  });
}

/** "*Japa*: " — o cliente vê quem da equipe respondeu. */
async function assinatura(usuarioId?: number): Promise<string> {
  if (!usuarioId) return '';
  const u = await one<{ nome: string }>('SELECT nome FROM usuarios WHERE id = $1', [usuarioId]);
  const primeiro = u?.nome.trim().split(/\s+/)[0];
  return primeiro ? `*${primeiro}*: ` : '';
}

/** Comentário interno da equipe no lead (aparece na conversa, não vai para o cliente). */
export async function addNote(leadId: number, usuarioId: number, texto: string) {
  await query("INSERT INTO mensagens (lead_id, direcao, tipo, texto, usuario_id) VALUES ($1, 'nota', 'text', $2, $3)", [leadId, texto, usuarioId]);
}

/** Alguém da equipe respondeu: o pedido de atendimento sai do destaque. */
export async function pedidoAtendido(leadId: number) {
  await query('UPDATE leads SET pedido_setor = NULL, pedido_em = NULL WHERE id = $1 AND pedido_em IS NOT NULL', [leadId]);
}

export async function sendTextToLead(lead: Lead, texto: string, usuarioId?: number) {
  try {
    const r = await wa.sendText(lead.wa_id, (await assinatura(usuarioId)) + texto);
    await recordOutgoing(lead.id, { usuarioId, waMessageId: r.id, direcao: 'saida', tipo: 'text', texto, status: r.simulated ? 'simulado' : 'enviando' });
    if (usuarioId) await pedidoAtendido(lead.id);
  } catch (err) {
    await recordOutgoing(lead.id, { usuarioId, direcao: 'saida', tipo: 'text', texto, status: 'failed', erro: (err as Error).message });
    throw err;
  }
}

export async function sendTemplateToLead(lead: Lead, name: string, lang?: string, usuarioId?: number, params: string[] = [], corpo?: string) {
  const texto = corpo ? wa.preencherTemplate(corpo, params) : `[template: ${name}]`;
  try {
    const r = await wa.sendTemplate(lead.wa_id, name, lang || 'pt_BR', params);
    await recordOutgoing(lead.id, { usuarioId, waMessageId: r.id, direcao: 'saida', tipo: 'template', texto, status: r.simulated ? 'simulado' : 'enviando' });
    if (usuarioId) await pedidoAtendido(lead.id);
  } catch (err) {
    await recordOutgoing(lead.id, { usuarioId, direcao: 'saida', tipo: 'template', texto, status: 'failed', erro: (err as Error).message });
    throw err;
  }
}

export async function sendFileToLead(lead: Lead, file: { data: Buffer; mime: string; filename: string }, caption?: string, usuarioId?: number, opts: { voz?: boolean } = {}) {
  const tipo = wa.mediaKind(file.mime);
  try {
    const r = await wa.sendMedia(lead.wa_id, file, caption ? (await assinatura(usuarioId)) + caption : undefined, opts);
    await recordOutgoing(lead.id, {
      usuarioId,
      waMessageId: r.id,
      direcao: 'saida',
      tipo,
      texto: caption || null,
      midiaId: r.mediaId,
      midiaMime: file.mime,
      midiaNome: file.filename,
      status: r.simulated ? 'simulado' : 'enviando',
    });
    if (usuarioId) await pedidoAtendido(lead.id);
  } catch (err) {
    await recordOutgoing(lead.id, { usuarioId, direcao: 'saida', tipo, texto: caption || null, midiaNome: file.filename, status: 'failed', erro: (err as Error).message });
    throw err;
  }
}

export async function logActivity(leadId: number, tipo: string, texto: string, db: Db = pool, usuarioId?: number) {
  await db.query('INSERT INTO atividades (lead_id, tipo, texto, usuario_id) VALUES ($1, $2, $3, $4)', [leadId, tipo, texto, usuarioId ?? null]);
}

/**
 * Move o lead para um projeto/etapa (ou tira de todos com projetoId null).
 * Sem etapa informada, entra na primeira etapa do projeto. Posição: fim da coluna, ou a posição pedida.
 */
export async function moveLead(leadId: number, projetoId: number | null, etapaId?: number | null, posicao?: number, usuarioId?: number) {
  return tx(async (db) => {
    const lead = (await db.query('SELECT * FROM leads WHERE id = $1 FOR UPDATE', [leadId])).rows[0] as Lead | undefined;
    if (!lead) throw new Error('Lead não encontrado');

    let etapa: { id: number; nome: string; projeto_id: number } | undefined;
    let projeto: { id: number; nome: string } | undefined;
    if (projetoId != null) {
      projeto = (await db.query('SELECT id, nome FROM projetos WHERE id = $1', [projetoId])).rows[0];
      if (!projeto) throw new Error('Projeto não encontrado');
      etapa = etapaId
        ? (await db.query('SELECT id, nome, projeto_id FROM etapas WHERE id = $1 AND projeto_id = $2', [etapaId, projetoId])).rows[0]
        : (await db.query('SELECT id, nome, projeto_id FROM etapas WHERE projeto_id = $1 ORDER BY ordem, id LIMIT 1', [projetoId])).rows[0];
      if (etapaId && !etapa) throw new Error('Etapa não pertence ao projeto');
    }
    const novaEtapa = etapa?.id ?? null;

    // Reordena a coluna de destino com o card na posição pedida.
    const colunaIds: number[] = novaEtapa
      ? (await db.query('SELECT id FROM leads WHERE etapa_id = $1 AND id <> $2 ORDER BY posicao, id', [novaEtapa, leadId])).rows.map((r: any) => r.id)
      : [];
    const pos = posicao == null ? colunaIds.length : Math.max(0, Math.min(posicao, colunaIds.length));
    colunaIds.splice(pos, 0, leadId);

    await db.query('UPDATE leads SET projeto_id = $2, etapa_id = $3, atualizado_em = now() WHERE id = $1', [leadId, projeto?.id ?? null, novaEtapa]);
    if (novaEtapa) {
      await db.query('UPDATE leads SET posicao = x.pos FROM unnest($1::bigint[]) WITH ORDINALITY AS x(id, pos) WHERE leads.id = x.id', [colunaIds]);
    }

    if (lead.projeto_id !== (projeto?.id ?? null)) {
      await logActivity(leadId, 'projeto', projeto ? `Entrou no projeto ${projeto.nome} (${etapa?.nome ?? 'sem etapa'})` : 'Saiu do projeto', db, usuarioId);
    } else if (lead.etapa_id !== novaEtapa && etapa) {
      await logActivity(leadId, 'etapa', `Etapa: ${etapa.nome}`, db, usuarioId);
    }
  });
}

export async function markRead(leadId: number) {
  await query('UPDATE leads SET nao_lidas = 0 WHERE id = $1 AND nao_lidas <> 0', [leadId]);
}

/** Leads com mensagem de algum desses números estão com o repasse pausado? */
/** Números bloqueados no CRM: as mensagens deles não entram, não notificam e não vão para o bot. */
export async function blockedNumbers(waIds: string[]): Promise<Set<string>> {
  if (!waIds.length) return new Set();
  const rows = await query<{ wa_id: string }>('SELECT wa_id FROM leads WHERE bloqueado_em IS NOT NULL AND wa_id = ANY($1)', [waIds]);
  return new Set(rows.map((r) => r.wa_id));
}

/** Bloqueia ou desbloqueia. Tenta também na Meta (ela só aceita quem escreveu nas últimas 24h); o bloqueio no CRM vale de qualquer jeito. */
export async function setBloqueio(lead: Lead, bloquear: boolean, usuarioId?: number): Promise<{ meta: boolean; erroMeta?: string }> {
  let meta = false;
  let erroMeta: string | undefined;
  try {
    meta = await wa.blockUser(lead.wa_id, bloquear);
  } catch (err) {
    erroMeta = (err as Error).message;
  }
  await query(
    bloquear
      ? 'UPDATE leads SET bloqueado_em = now(), repasse_pausado = true, nao_lidas = 0, atualizado_em = now() WHERE id = $1'
      : 'UPDATE leads SET bloqueado_em = NULL, atualizado_em = now() WHERE id = $1',
    [lead.id],
  );
  await logActivity(lead.id, 'bloqueio', bloquear ? 'Contato bloqueado' : 'Contato desbloqueado', pool, usuarioId);
  return { meta, erroMeta };
}

/** Marca (ou desmarca) que o contato não é lead: sai do funil e dos números, e bot/IA não respondem. */
export async function setNaoLead(leadId: number, naoLead: boolean, motivo: string | null, usuarioId?: number) {
  if (naoLead) {
    await moveLead(leadId, null, undefined, undefined, usuarioId);
    await query('UPDATE leads SET nao_lead_em = now(), nao_lead_motivo = $2, repasse_pausado = true, atualizado_em = now() WHERE id = $1', [leadId, motivo?.trim().slice(0, 300) || null]);
  } else await query('UPDATE leads SET nao_lead_em = NULL, nao_lead_motivo = NULL, atualizado_em = now() WHERE id = $1', [leadId]);
  await logActivity(leadId, 'nao_lead', naoLead ? `Marcado como "não é lead"${motivo ? `: ${motivo.trim().slice(0, 300)}` : ''}` : 'Voltou a ser lead', pool, usuarioId);
}

/** Põe uma etiqueta no lead, se ele ainda não tiver. */
export async function etiquetar(leadId: number, etiqueta: string) {
  const t = etiqueta.trim().slice(0, 60);
  if (t) await query('UPDATE leads SET etiquetas = array_append(etiquetas, $2) WHERE id = $1 AND NOT ($2 = ANY(etiquetas))', [leadId, t]);
}

/** Primeiro funil da equipe ativo (para onde vão as conversas passadas pela IA). */
export const funilEquipe = () => one<{ id: number; nome: string }>("SELECT id, nome FROM projetos WHERE tipo = 'equipe' AND NOT arquivado ORDER BY ordem, id LIMIT 1");

/** A equipe mexeu nas observações ou escreveu nota: a IA reorganiza a ficha daqui a pouco. */
export async function pedirOrganizacao(leadId: number) {
  await query('UPDATE leads SET organizar_pedido_em = now() WHERE id = $1', [leadId]);
}

export async function setArquivado(leadId: number, arquivar: boolean, usuarioId?: number) {
  await query(arquivar ? 'UPDATE leads SET arquivado_em = now(), nao_lidas = 0 WHERE id = $1' : 'UPDATE leads SET arquivado_em = NULL WHERE id = $1', [leadId]);
  await logActivity(leadId, 'arquivo', arquivar ? 'Conversa arquivada' : 'Conversa desarquivada', pool, usuarioId);
}

export async function pausedNumbers(waIds: string[]): Promise<Set<string>> {
  if (!waIds.length) return new Set();
  const rows = await query<{ wa_id: string }>('SELECT wa_id FROM leads WHERE repasse_pausado AND wa_id = ANY($1)', [waIds]);
  return new Set(rows.map((r) => r.wa_id));
}

/** Passa a conversa para outro atendente (ou para "sem dono"), com nota opcional e aviso para quem recebe. */
export async function transferLead(leadId: number, paraId: number | null, deId: number, nota?: string) {
  let avisar: { usuario: number; texto: string } | undefined;
  await tx(async (db) => {
    const para = paraId ? (await db.query('SELECT id, nome FROM usuarios WHERE id = $1 AND ativo', [paraId])).rows[0] : null;
    if (paraId && !para) throw new Error('Atendente não encontrado');
    const de = (await db.query('SELECT nome FROM usuarios WHERE id = $1', [deId])).rows[0];
    await db.query('UPDATE leads SET responsavel_id = $2, atualizado_em = now() WHERE id = $1', [leadId, para?.id ?? null]);
    const n = nota?.trim() ? ` — "${nota.trim().slice(0, 500)}"` : '';
    const texto = para ? `${de?.nome ?? 'Alguém'} transferiu para ${para.nome}${n}` : `${de?.nome ?? 'Alguém'} devolveu para a fila (sem dono)${n}`;
    await logActivity(leadId, 'transferencia', texto, db, deId);
    if (para && para.id !== deId) {
      await db.query('INSERT INTO avisos (usuario_id, lead_id, texto) VALUES ($1, $2, $3)', [para.id, leadId, texto]);
      avisar = { usuario: para.id, texto };
    }
  });
  if (avisar) {
    const l = await getLead(leadId);
    void notificar({ tipo: 'avisos', leadId, usuarios: [avisar.usuario], titulo: `Transferida para você: ${l ? displayName(l) : 'conversa'}`, corpo: avisar.texto, url: `/painel/conversas?lead=${leadId}` });
  }
}
