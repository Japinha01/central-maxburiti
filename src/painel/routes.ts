import { nomeStatus } from '../crm/chamados.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { condominio, marca, termo } from '../perfil.js';
import { opcoesVinculo } from './condominio.js';
import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import {
  displayName,
  formatPhone,
  getLead,
  addNote,
  logActivity,
  markRead,
  moveLead,
  normalizePhone,
  recordIncoming,
  sendFileToLead,
  sendTemplateToLead,
  sendTextToLead,
  setArquivado,
  setNaoLead,
  pedirOrganizacao,
  setBloqueio,
  transferLead,
  upsertLead,
  windowOpen,
  type Lead,
} from '../crm/leads.js';
import { resetBotSession } from '../crm/typebot.js';
import { botAtivo } from '../crm/fluxo.js';
import { agenteAtivo, agenteConfigurado, agenteUsuario, digitando, organizarLead } from '../crm/agente.js';
import { custoTemplate, downloadMedia, listTemplates, reais } from '../whatsapp/client.js';
import { prepararVoz } from '../crm/audio.js';
import { resumoUso, setSaldo } from '../crm/ia-uso.js';
import type { Cartao } from '../whatsapp/webhook.js';
import {
  bootstrapAdmin,
  currentUser,
  endSession,
  limparFalhas,
  loginBloqueado,
  registrarFalha,
  sameOrigin,
  startSession,
  verifyPassword,
} from './auth.js';
import { back, int, naoLidasTotal, projetosNav, render, requireAdmin, safeNext } from './common.js';
import { ORIGEM_LISTA } from '../crm/moradores.js';
import {
  authPage,
  brandHtml,
  avatar,
  brl,
  brlCurto,
  dataHora,
  diaKey,
  diaLabel,
  esc,
  flash,
  hora,
  icon,
  parseBrl,
  plogo,
  soHora,
  type ProjetoNav,
} from './ui.js';

interface Etapa {
  id: number;
  projeto_id: number;
  nome: string;
  ordem: number;
  tipo: 'aberta' | 'ganho' | 'perdido';
}
interface UsuarioMin {
  id: number;
  nome: string;
}

const todasEtapas = () => query<Etapa>('SELECT * FROM etapas ORDER BY projeto_id, ordem, id');
const atendentes = () => query<UsuarioMin>("SELECT id, nome FROM usuarios WHERE ativo AND papel <> 'agente' ORDER BY nome");
const hash = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h);
};
const wantsJson = (req: FastifyRequest) => Boolean(req.headers.accept?.includes('application/json'));

// ------------------------------------------------------------------ conversas

type Filtro = { f: string; q: string; p: number | null };
type LeadLista = Lead & { projeto_nome: string | null; projeto_cor: string | null; logo_versao: number | null; tem_logo: boolean; etapa_nome: string | null; resp_nome: string | null; unidade_nome: string | null };

function filtroDe(q: Record<string, string>): Filtro {
  return { f: q.f || 'todas', q: q.q || '', p: int(q.p) };
}
function filtroQs(f: Filtro, extra: Record<string, string | number> = {}) {
  const u = new URLSearchParams();
  if (f.f !== 'todas') u.set('f', f.f);
  if (f.q) u.set('q', f.q);
  if (f.p) u.set('p', String(f.p));
  for (const [k, v] of Object.entries(extra)) u.set(k, String(v));
  const s = u.toString();
  return s ? `?${s}` : '';
}

/** Atendente só vê conversas sem dono ou dele; admin vê todas. */
type Quem = { id: number; papel: string };
export const podeVerLead = (l: { responsavel_id: number | null }, u: Quem) => u.papel === 'admin' || l.responsavel_id == null || l.responsavel_id === u.id;

async function listarLeads(f: Filtro, quem: Quem) {
  const usuarioId = quem.id;
  const where: string[] = [];
  const params: unknown[] = [];
  const add = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.f === 'minhas') where.push(`l.responsavel_id = ${add(usuarioId)}`);
  if (f.f === 'sem_dono') where.push('l.responsavel_id IS NULL AND l.repasse_pausado');
  if (f.f === 'nao_lidas') where.push('l.nao_lidas > 0');
  if (f.f === 'bot') where.push('NOT l.repasse_pausado');
  // Arquivadas e bloqueadas só aparecem no filtro delas.
  if (f.f === 'arquivadas') where.push('l.arquivado_em IS NOT NULL AND l.bloqueado_em IS NULL');
  else if (f.f === 'bloqueadas') where.push('l.bloqueado_em IS NOT NULL');
  else if (f.f === 'nao_lead') where.push('l.nao_lead_em IS NOT NULL AND l.arquivado_em IS NULL AND l.bloqueado_em IS NULL');
  else where.push('l.arquivado_em IS NULL AND l.bloqueado_em IS NULL');
  if (f.f === 'nao_lidas' || f.f === 'sem_dono' || f.f === 'bot') where.push('l.nao_lead_em IS NULL');
  if (f.p) where.push(`l.projeto_id = ${add(f.p)}`);
  if (quem.papel !== 'admin') where.push(`(l.responsavel_id IS NULL OR l.responsavel_id = ${add(usuarioId)})`);
  // Contato da lista de telefones importada (Moradores) que ainda não trocou mensagem só aparece na busca.
  if (!f.q.trim()) where.push(`NOT (l.ultima_msg_em IS NULL AND l.origem IS NOT DISTINCT FROM ${add(ORIGEM_LISTA)})`);
  if (f.q.trim()) {
    const i = add(`%${f.q.trim()}%`);
    where.push(`(l.nome ILIKE ${i} OR l.nome_perfil ILIKE ${i} OR l.wa_id LIKE ${i} OR l.empresa ILIKE ${i} OR array_to_string(l.etiquetas, ' ') ILIKE ${i} OR un.torre || ' ' || un.numero ILIKE ${i} OR un.numero ILIKE ${i})`);
  }
  return query<LeadLista>(
    `SELECT l.*, p.nome AS projeto_nome, p.cor AS projeto_cor, p.logo_versao, p.logo IS NOT NULL AS tem_logo, e.nome AS etapa_nome, u.nome AS resp_nome, un.torre || ' ' || un.numero AS unidade_nome
     FROM leads l LEFT JOIN projetos p ON p.id = l.projeto_id LEFT JOIN etapas e ON e.id = l.etapa_id LEFT JOIN usuarios u ON u.id = l.responsavel_id
     LEFT JOIN unidades un ON un.id = l.unidade_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY l.ultima_msg_em DESC NULLS LAST, l.id DESC LIMIT 300`,
    params,
  );
}

function listaHtml(leads: LeadLista[], ativo: number | null, f: Filtro) {
  if (!leads.length) return `<div class="empty">${icon('chat')}Nenhuma conversa aqui.</div>`;
  return leads
    .map((l) => {
      const proj = condominio
        ? l.unidade_nome
          ? `<span class="chip">${icon('building', 'style="width:11px;height:11px"')}Apto ${esc(l.unidade_nome)}</span>`
          : ''
        : l.projeto_nome
        ? `<span class="chip">${plogo({ id: l.projeto_id!, nome: l.projeto_nome, cor: l.projeto_cor ?? '#6d4cff', logo_versao: l.logo_versao ?? 0, tem_logo: l.tem_logo }, 'xs')}${esc(l.projeto_nome)}${l.etapa_nome ? ` · ${esc(l.etapa_nome)}` : ''}</span>`
        : '';
      const dono = l.resp_nome ? `<span class="chip">${icon('user', 'style="width:11px;height:11px"')}${esc(l.resp_nome.split(' ')[0])}</span>` : l.repasse_pausado ? '<span class="chip bot">sem dono</span>' : '';
      const bot = l.nao_lead_em && !l.bloqueado_em ? `<span class="chip">não é lead</span>` : l.bloqueado_em ? `<span class="chip bloq">${icon('lock', 'style="width:11px;height:11px"')}bloqueado</span>` : l.arquivado_em ? `<span class="chip">${icon('folder', 'style="width:11px;height:11px"')}arquivada</span>` : !l.repasse_pausado ? '<span class="chip ok">bot</span>' : '';
      const pedido = l.pedido_setor ? `<span class="chip pedido">🙋 Pediu ${esc(l.pedido_setor)} · ${hora(l.pedido_em ?? null)}</span>` : '';
      return `<a class="item ${l.id === ativo ? 'on' : ''} ${l.nao_lidas ? 'unread' : ''} ${l.pedido_setor ? 'pedido' : ''}" href="/painel/conversas${filtroQs(f, { lead: l.id })}">
  ${avatar(displayName(l), l.id)}
  <div class="body">
    <div class="l1"><span class="name">${esc(displayName(l))}</span><small class="muted">${hora(l.ultima_msg_em)}</small></div>
    <div class="l2"><span class="prev">${esc(l.ultima_msg_texto ?? '')}</span>${l.nao_lidas ? `<span class="badge">${l.nao_lidas}</span>` : ''}</div>
    <div>${pedido}${bot}${dono}${proj}</div>
  </div>
</a>`;
    })
    .join('');
}

/** Faixa laranja no topo da conversa enquanto o pedido do morador pela equipe não for respondido. */
function pedidoBanner(lead: Lead, dono?: string) {
  if (!lead.pedido_setor) return '';
  const para = dono ? ` Está com <b>${esc(dono)}</b>.` : ' Ainda <b>sem dono</b>: atribua na ficha.';
  return `<div class="pedidobar" role="status">🙋 <span><b>Pediu para falar com ${esc(lead.pedido_setor)}</b> às ${hora(lead.pedido_em ?? null)}. O bot parou de responder e o morador espera a equipe.${para} Some quando alguém responder.</span></div>`;
}

const querJson = (req: FastifyRequest) => String(req.headers.accept ?? '').includes('application/json');

/** Quanto tempo falta para fechar a janela de 24h (depois dela só template, que é pago) e se veio de anúncio (grátis por até 7 dias). */
function janelaHtml(lead: Lead) {
  const chips: string[] = [];
  if (lead.anuncio_em && Date.now() - new Date(lead.anuncio_em).getTime() < 7 * 86_400_000) {
    const ate = new Date(new Date(lead.anuncio_em).getTime() + 7 * 86_400_000);
    chips.push(`<span class="chip ok" title="${esc(lead.anuncio_titulo ?? 'Veio de anúncio Clique para WhatsApp')}">📣 Anúncio: grátis até ${ate.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit' })}</span>`);
  }
  if (lead.ultima_entrada_em) {
    const resta = new Date(lead.ultima_entrada_em).getTime() + 86_400_000 - Date.now();
    if (resta > 0) {
      const h = Math.floor(resta / 3_600_000);
      const txt = h >= 1 ? `${h}h` : `${Math.max(1, Math.round(resta / 60_000))} min`;
      chips.push(`<span class="chip ${h < 2 ? 'bot' : 'ok'}" title="Responder dentro da janela é de graça. Depois dela, só template pago.">⏱ Janela fecha em ${txt}</span>`);
    } else chips.push('<span class="chip" title="Para falar com o cliente agora, só com template (pago).">Janela fechada</span>');
  }
  return chips.length ? `<div class="janela">${chips.join('')}</div>` : '';
}

async function templateForm(lead: Lead, base: string) {
  const aviso = lead.ultima_entrada_em
    ? 'Passaram 24h desde a última mensagem do cliente. A Meta só deixa enviar um template aprovado até ele responder.'
    : 'Este contato ainda não te mandou mensagem. Para puxar a conversa, a Meta exige um template aprovado. Quando ele responder, a conversa libera.';
  const tpls = await listTemplates();
  const primeiro = displayName(lead).split(' ')[0];
  if (!tpls.length) {
    return `<div class="flash erro">${icon('info')}${aviso}</div>
  <form method="post" action="${base}/template" class="row"><input name="template" placeholder="nome_do_template" class="grow" style="width:auto" required>
  <input name="idioma" value="pt_BR" style="width:90px"><button>Enviar template</button></form>`;
  }
  return `<div class="flash erro">${icon('info')}${aviso}</div>
<form method="post" action="${base}/template" class="tplform" data-nome="${esc(primeiro)}">
  <select name="template" required><option value="">Escolha um template…</option>${tpls
    .map((t) => `<option value="${esc(t.name)}|${esc(t.language)}" data-body="${esc(t.body)}" data-vars="${t.vars}">${esc(t.name)} · ${t.category === 'MARKETING' ? 'marketing' : t.category === 'UTILITY' ? 'utilidade' : esc(t.category.toLowerCase())} · ${reais(custoTemplate(t.category))}</option>`)
    .join('')}</select>
  <div class="tplvars"></div><div class="tplprev" hidden></div>
  <div class="row" style="justify-content:flex-end"><button>${icon('send')}Enviar template</button></div></form>`;
}

interface Mensagem {
  id: number;
  dados?: { contatos?: Cartao[] } | null;
  direcao: 'entrada' | 'saida' | 'automacao' | 'nota';
  tipo: string;
  texto: string | null;
  midia_id: string | null;
  midia_mime: string | null;
  midia_nome: string | null;
  status: string | null;
  erro: string | null;
  criado_em: Date;
  usuario_nome: string | null;
  usuario_id: number | null;
  editado_em: Date | null;
}

type Viewer = { id: number; papel: string };
const podeEditarNota = (m: { usuario_id: number | null }, v: Viewer) => v.papel === 'admin' || m.usuario_id === v.id;

const STATUS: Record<string, string> = { enviando: '🕓', sent: '✓', delivered: '✓✓', read: '✓✓ lida', failed: '⚠ falhou', simulado: 'simulado' };

const TIPO_TEL: Record<string, string> = { CELL: 'celular', MAIN: 'principal', WORK: 'trabalho', HOME: 'casa', IPHONE: 'celular' };

function cartaoHtml(msgId: number, i: number, c: Cartao) {
  const tel = c.telefones.map((t) => `<div>${icon('phone', 'style="width:12px;height:12px"')} ${esc(t.wa_id ? formatPhone(t.wa_id) : t.numero)}${t.tipo ? ` <small class="muted">${esc(TIPO_TEL[t.tipo.toUpperCase()] ?? t.tipo.toLowerCase())}</small>` : ''}</div>`).join('');
  const extra = [c.empresa, c.cargo].filter(Boolean).map((s) => esc(s!)).join(' · ');
  const pode = c.telefones.some((t) => t.wa_id || normalizePhone(t.numero));
  return `<div class="cartao"><div class="row">${avatar(c.nome, msgId * 10 + i, 'sm')}<div class="grow"><b>${esc(c.nome)}</b>${extra ? `<br><small class="muted">${extra}</small>` : ''}</div></div>
${tel}${c.emails.map((e) => `<div>${icon('mail', 'style="width:12px;height:12px"')} ${esc(e)}</div>`).join('')}
${pode ? `<form method="post" action="/painel/mensagens/${msgId}/contato/${i}"><button class="sec sm">${icon('chat')}Abrir conversa</button></form>` : ''}</div>`;
}

function mensagemHtml(m: Mensagem, v: Viewer) {
  if (m.direcao === 'nota') {
    const editar = podeEditarNota(m, v) ? `<button type="button" class="link" data-edit-nota="${m.id}">${icon('edit', 'style="width:12px;height:12px"')}Editar</button>` : '';
    return `<div class="msg nota" data-id="${m.id}"><div class="nh">${icon('lock', 'style="width:12px;height:12px"')} Nota interna · ${esc(m.usuario_nome ?? 'equipe')}${editar}</div><div class="nt">${esc(m.texto)}</div><div class="meta">${soHora(m.criado_em)}${m.editado_em ? ' · editada' : ''}</div></div>`;
  }
  let corpo = '';
  if (m.midia_id || m.midia_nome) {
    const src = `/painel/midia/${m.id}`;
    if (!m.midia_id) corpo += `<div class="muted">📎 ${esc(m.midia_nome)}</div>`;
    else if (m.tipo === 'image' || m.tipo === 'sticker') corpo += `<a href="${src}" target="_blank"><img src="${src}" alt="imagem" loading="lazy"></a>`;
    else if (m.tipo === 'video') corpo += `<video src="${src}" controls preload="none"></video>`;
    else if (m.tipo === 'audio') corpo += `<audio src="${src}" controls preload="none"></audio>`;
    else corpo += `<a href="${src}" target="_blank">📎 ${esc(m.midia_nome ?? 'arquivo')}</a>`;
  }
  if (m.tipo === 'contacts' && m.dados?.contatos?.length) {
    corpo = m.dados.contatos.map((c, i) => cartaoHtml(m.id, i, c)).join('');
    m = { ...m, texto: null };
  }
  if (m.texto) corpo += (corpo ? '\n' : '') + esc(m.texto).replace(/\*([^*\n]+)\*/g, '<b>$1</b>');
  if (!corpo) corpo = m.direcao === 'automacao' ? '<span class="muted">(mensagem enviada pela automação)</span>' : `<span class="muted">[${esc(m.tipo)}]</span>`;
  const quem = m.direcao === 'automacao' ? (m.usuario_nome ? `✨ ${esc(m.usuario_nome.split(' ')[0])} · ` : '🤖 bot · ') : m.direcao === 'saida' && m.usuario_nome ? `${esc(m.usuario_nome.split(' ')[0])} · ` : '';
  const st = m.direcao !== 'entrada' && m.status ? ` ${STATUS[m.status] ?? esc(m.status)}` : '';
  return `<div class="msg ${m.direcao} ${m.status === 'failed' ? 'failed' : ''}">${corpo}<div class="meta">${quem}${soHora(m.criado_em)}${st}</div>${m.erro ? `<div class="err">${esc(m.erro)}</div>` : ''}</div>`;
}

async function mensagensHtml(leadId: number, v: Viewer) {
  const msgs = await query<Mensagem>(
    `SELECT * FROM (SELECT m.*, u.nome AS usuario_nome FROM mensagens m LEFT JOIN usuarios u ON u.id = m.usuario_id
     WHERE m.lead_id = $1 ORDER BY m.id DESC LIMIT 300) x ORDER BY id`,
    [leadId],
  );
  if (!msgs.length) return `<div class="empty">${icon('chat')}Sem mensagens ainda.</div>`;
  let ultimoDia = '';
  return msgs
    .map((m) => {
      const k = diaKey(m.criado_em);
      const sep = k !== ultimoDia ? `<div class="day">${diaLabel(m.criado_em)}</div>` : '';
      ultimoDia = k;
      return sep + mensagemHtml(m, v);
    })
    .join('');
}

function seletorEtapa(projetos: ProjetoNav[], etapas: Etapa[], lead: Pick<Lead, 'etapa_id'>) {
  const opts = projetos
    .map(
      (p) =>
        `<optgroup label="${esc(p.nome)}">${etapas
          .filter((e) => e.projeto_id === p.id)
          .map((e) => `<option value="${p.id}:${e.id}" ${lead.etapa_id === e.id ? 'selected' : ''}>${esc(p.nome)} › ${esc(e.nome)}</option>`)
          .join('')}</optgroup>`,
    )
    .join('');
  return `<select name="destino" onchange="this.form.submit()"><option value="">— sem projeto —</option>${opts}</select>`;
}

async function fichaHtml(lead: Lead, projetos: ProjetoNav[], etapas: Etapa[], usuarios: UsuarioMin[], botOn: boolean, admin = false) {
  const atividades = await query<{ texto: string; criado_em: Date }>('SELECT texto, criado_em FROM atividades WHERE lead_id = $1 ORDER BY id DESC LIMIT 30', [lead.id]);
  const base = `/painel/leads/${lead.id}`;
  const dono = usuarios.find((u) => u.id === lead.responsavel_id);
  const ap = condominio
    ? await one<{ nome: string; vinculo: string | null; vaga: string | null; confirmado: boolean }>(
        `SELECT u.torre || ' ' || u.numero AS nome, l.vinculo, u.vaga, l.unidade_confirmada_em IS NOT NULL AS confirmado FROM leads l JOIN unidades u ON u.id = l.unidade_id WHERE l.id = $1`,
        [lead.id],
      )
    : undefined;
  const chamados = condominio
    ? await query<{ id: number; categoria: string; status: string; protocolo: string }>('SELECT id, categoria, status, protocolo FROM chamados WHERE lead_id = $1 ORDER BY id DESC LIMIT 5', [lead.id])
    : [];
  const botTxt = lead.repasse_pausado
    ? `${icon('pause')}<span class="grow">Bot pausado: atendimento humano.</span>`
    : `${icon('play')}<span class="grow">${botOn ? 'O bot está atendendo.' : 'Mensagens seguem para a automação.'}</span>`;
  return `
<div class="head">${avatar(displayName(lead), lead.id)}<div class="grow"><b>${esc(displayName(lead))}</b><div class="muted">${esc(formatPhone(lead.wa_id))} · <a href="https://wa.me/${esc(lead.wa_id)}" target="_blank" rel="noopener">wa.me</a></div></div>
<button class="ghost icon" data-toggle-ficha title="Fechar">${icon('back')}</button></div>

<h3>Responsável</h3>
<form method="post" action="${base}/transferir">
  <div class="row"><select name="para" class="grow" style="width:auto">
    <option value="">— Sem dono (fila) —</option>
    ${usuarios.map((u) => `<option value="${u.id}" ${u.id === lead.responsavel_id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}
  </select></div>
  <input name="nota" placeholder="Nota para quem recebe (opcional)" style="margin-top:6px">
  <div class="row" style="margin-top:6px"><button class="sec sm">${icon('swap')}${dono ? 'Transferir' : 'Atribuir'}</button></div>
</form>

${
    condominio
      ? ''
      : `<h3>Projeto e etapa</h3>
<form method="post" action="${base}/mover">${seletorEtapa(projetos, etapas, lead)}<noscript><button class="sm">Mover</button></noscript></form>
`
  }
<h3>Bot</h3>
<form method="post" action="${base}/repasse" class="botbox">${botTxt}<button class="sec sm">${lead.repasse_pausado ? 'Reativar' : 'Pausar'}</button></form>

${
    condominio
      ? `<h3>Apartamento</h3>
<form method="post" action="${base}/unidade" class="row" style="flex-wrap:wrap;gap:6px">
  <input name="unidade" value="${esc(ap?.nome ?? '')}" placeholder="Ex.: A 302" style="width:110px" aria-label="Apartamento">
  <select name="vinculo" style="width:auto" aria-label="Vínculo">${opcoesVinculo(ap?.vinculo ?? null)}</select>
  <button class="sec sm">Salvar</button>
</form>
${
  ap && !ap.confirmado
    ? `<form method="post" action="${base}/confirmar" class="row" style="gap:6px;align-items:center;margin-top:6px"><small class="grow">Informado pelo morador no WhatsApp, falta confirmar.</small><button class="sm">Confirmar</button></form>`
    : ''
}
${ap?.vaga ? `<p class="muted" style="margin:6px 0 0"><small>Vaga ${esc(ap.vaga)}</small></p>` : ''}
<div class="row" style="justify-content:space-between;align-items:center;margin-top:18px"><h3 style="margin:0">Chamados</h3><a class="btn sec sm" href="/painel/chamados/novo?lead=${lead.id}">${icon('plus')}Novo</a></div>
${
  chamados.length
    ? chamados.map((c) => `<a href="/painel/chamados/${c.id}" style="display:block;padding:4px 0"><b>${esc(c.categoria)}</b> <small class="muted">${esc(nomeStatus(c.status))} · ${esc(c.protocolo)}</small></a>`).join('')
    : '<p class="muted" style="margin:6px 0 0"><small>Nenhum chamado.</small></p>'
}`
      : ''
  }
<div class="row" style="justify-content:space-between;align-items:center;margin-top:18px"><h3 style="margin:0">Dados do ${termo.contato}</h3>${
    agenteConfigurado() && !condominio
      ? `<form method="post" action="${base}/organizar" data-wait="Lendo a conversa…"><button class="sec sm" title="A IA lê a conversa e preenche ficha, valor, etapa e uma nota interna. Não escreve para o cliente.">✨ Organizar com IA</button></form>`
      : ''
  }</div>
<form method="post" action="${base}/ficha">
  <label>Nome</label><input name="nome" value="${esc(lead.nome ?? '')}" placeholder="${esc(lead.nome_perfil ?? '')}">
  ${condominio ? '' : `<label>Empresa</label><input name="empresa" value="${esc(lead.empresa ?? '')}">`}
  <label>E-mail</label><input name="email" type="email" value="${esc(lead.email ?? '')}">
  ${
    condominio
      ? ''
      : `<label>Origem</label><input name="origem" value="${esc(lead.origem ?? '')}" placeholder="Instagram, indicação, anúncio…" list="origens">
  <datalist id="origens"><option>Instagram</option><option>Indicação</option><option>Anúncio</option><option>YouTube</option><option>Site</option><option>WhatsApp (bot)</option></datalist>
  <label>Valor estimado (R$)</label><input name="valor" inputmode="decimal" value="${lead.valor_centavos != null ? esc((lead.valor_centavos / 100).toFixed(2).replace('.', ',')) : ''}">`
  }
  <label>Etiquetas (separe por vírgula)</label><input name="etiquetas" value="${esc(lead.etiquetas.join(', '))}">
  <label>Observações</label><textarea name="observacoes">${esc(lead.observacoes ?? '')}</textarea>
  <div class="row" style="margin-top:10px"><button>Salvar</button></div>
</form>

<h3>Contato</h3>
<form method="post" action="${base}/arquivar" class="row" style="flex-wrap:wrap;gap:6px">
  ${
    condominio
      ? ''
      : lead.nao_lead_em
      ? `<button class="sec sm" name="acao" value="lead" formaction="${base}/nao-lead">${icon('user')}É lead</button>`
      : `<button class="sec sm" name="acao" value="nao_lead" formaction="${base}/nao-lead" data-confirm="Marcar ${esc(displayName(lead))} como &quot;não é lead&quot;? Sai do funil e dos números, e o bot/IA param de responder. A conversa continua.">${icon('user')}Não é lead</button>`
  }
  ${
    lead.optout_em
      ? `<button class="sec sm" name="sair" value="0" formaction="${base}/optout" title="Pediu para não receber ${termo.transmissoes} em ${dataHora(lead.optout_em)}">${icon('rocket')}Voltar ${condominio ? 'aos avisos' : 'às transmissões'}</button>`
      : `<button class="sec sm" name="sair" value="1" formaction="${base}/optout">${icon('rocket')}Tirar ${condominio ? 'dos avisos' : 'das transmissões'}</button>`
  }
  ${
    lead.arquivado_em
      ? `<button class="sec sm" name="acao" value="desarquivar">${icon('folder')}Desarquivar</button>`
      : `<button class="sec sm" name="acao" value="arquivar">${icon('folder')}Arquivar</button>`
  }${
    admin
      ? lead.bloqueado_em
        ? `<button class="sec sm" name="acao" value="desbloquear" formaction="${base}/bloquear">${icon('lock')}Desbloquear</button>`
        : `<button class="danger sm" name="acao" value="bloquear" formaction="${base}/bloquear" data-confirm="Bloquear ${esc(displayName(lead))}? As mensagens desse número deixam de entrar no CRM e nem o bot nem a IA respondem mais. Dá para desbloquear depois.">${icon('lock')}Bloquear</button>`
      : ''
  }
</form>
<p class="muted" style="margin:6px 0 0"><small>${
    lead.nao_lead_em
      ? `Não é lead${lead.nao_lead_motivo ? `: ${esc(lead.nao_lead_motivo)}` : ''}. `
      : ''
  }${
    lead.bloqueado_em
      ? `Bloqueado em ${dataHora(lead.bloqueado_em)}. Mensagens desse número são ignoradas.`
      : lead.arquivado_em
        ? `Arquivada: fica fora da lista e volta sozinha se ${condominio ? 'o morador' : 'o cliente'} escrever.`
        : `Arquivar tira da lista até ${condominio ? 'o morador' : 'o cliente'} escrever de novo. Bloquear ignora as mensagens do número.`
  }</small></p>

<h3>Histórico</h3>
${atividades.map((a) => `<div class="act">${esc(a.texto)}<br>${dataHora(a.criado_em)}</div>`).join('') || '<div class="muted">Nada ainda.</div>'}
<div class="act">Primeiro contato: ${dataHora(lead.criado_em)}</div>${
    admin
      ? `
<details class="perigo"><summary>Apagar conversa</summary>
<p class="muted"><small>Apaga do painel. O que já foi entregue continua no WhatsApp ${condominio ? 'do morador' : 'do cliente'}.</small></p>
<form method="post" action="${base}/limpar" class="row">
  <button class="sec sm" name="acao" value="limpar" data-confirm="Apagar todas as mensagens e o histórico desta conversa? O contato continua na lista. Não dá para desfazer.">${icon('trash')}Limpar mensagens</button>
  <button class="danger sm" name="acao" value="contato" data-confirm="Apagar o contato ${esc(displayName(lead))} com todas as mensagens? Não dá para desfazer.">${icon('trash')}Apagar contato</button>
</form></details>`
      : ''
  }`;
}

const usd = (v: number) => `US$ ${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Card do admin: gasto da IA e saldo estimado (a API da Anthropic não informa o saldo real). */
async function cardIa() {
  const r = await resumoUso();
  const baixo = r.saldo && r.saldoEstimado != null && r.saldoEstimado < r.saldo.alertaUsd;
  return `<div class="card" id="ia-uso"><div class="row" style="margin-bottom:6px"><h2 class="grow" style="margin:0">✨ Créditos da IA</h2><a class="btn ghost sm" href="https://console.anthropic.com/settings/billing" target="_blank" rel="noopener">Console da Anthropic</a></div>
<div class="stats" style="margin:0">
  <div class="stat"><div class="k">Gasto hoje</div><div class="v">${usd(r.hoje)}</div></div>
  <div class="stat"><div class="k">Gasto no mês</div><div class="v">${usd(r.mes)}</div><small class="muted">${r.chamadasMes} chamada(s)</small></div>
  <div class="stat"><div class="k">Saldo estimado</div><div class="v" ${baixo ? 'style="color:var(--danger)"' : ''}>${r.saldoEstimado != null ? usd(r.saldoEstimado) : '—'}</div>${r.saldo ? `<small class="muted">informado ${usd(r.saldo.valorUsd)} em ${dataHora(r.saldo.definidoEm)}</small>` : '<small class="muted">informe o saldo abaixo</small>'}</div>
</div>
<details style="margin-top:10px"><summary class="muted">${r.saldo ? 'Recarreguei: atualizar o saldo' : 'Informar o saldo atual'}</summary>
<form method="post" action="/painel/ia/saldo" class="row" style="flex-wrap:wrap;gap:8px;margin-top:8px">
  <label style="margin:0" class="grow">Saldo no Console (US$)<input name="saldo" inputmode="decimal" required placeholder="Ex.: 20,00"></label>
  <label style="margin:0">Avisar abaixo de (US$)<input name="alerta" inputmode="decimal" value="${r.saldo?.alertaUsd ?? 5}"></label>
  <button class="sm" style="align-self:flex-end">Salvar</button>
</form></details>
<p class="muted" style="margin:8px 0 0"><small>A Anthropic não informa o saldo pela API: o CRM soma o custo de cada resposta da IA (pelo preço oficial) e desconta do saldo que você informou. Não inclui uso fora do CRM com a mesma conta.</small></p></div>`;
}

// ------------------------------------------------------------------ rotas

export async function painelRoutes(app: FastifyInstance) {
  await bootstrapAdmin();

  app.addHook('onRequest', async (req, reply) => {
    const url = req.url;
    if (!url.startsWith('/painel') && url !== '/sair') return;
    req.usuario = await currentUser(req);
    if (!req.usuario) {
      if (req.method === 'GET' && !wantsJson(req)) return reply.redirect(`/entrar?volta=${encodeURIComponent(url)}`, 303);
      return reply.code(401).send({ erro: 'login necessário' });
    }
    if (req.method !== 'GET' && !sameOrigin(req)) return reply.code(403).send('Origem inválida');
  });

  // ---- login
  app.get<{ Querystring: Record<string, string> }>('/entrar', async (req, reply) => {
    if (await currentUser(req)) return reply.redirect(safeNext(req.query.volta), 303);
    const semAdmin = !(await one("SELECT 1 FROM usuarios WHERE papel <> 'agente' LIMIT 1"));
    const body = `<form class="card" method="post" action="/entrar">
  <div class="brand">${brandHtml('')}</div>
  <h1 style="margin-bottom:4px">Entrar</h1><p class="muted" style="margin:0 0 6px">Use seu usuário e senha ${condominio ? 'da Central' : 'do CRM'}.</p>
  ${flash(req.query)}${semAdmin ? '<div class="flash erro">Defina ADMIN_PASSWORD no .env para criar o primeiro acesso.</div>' : ''}
  <input type="hidden" name="volta" value="${esc(safeNext(req.query.volta))}">
  <label for="u">Usuário</label><input id="u" name="usuario" autocomplete="username" autocapitalize="none" required autofocus>
  <label for="s">Senha</label><input id="s" name="senha" type="password" autocomplete="current-password" required>
  <button>${icon('lock')}Entrar</button>
</form>`;
    return reply.type('text/html; charset=utf-8').header('Cache-Control', 'no-store').send(authPage('Entrar', body));
  });

  app.post<{ Body: Record<string, string> }>('/entrar', async (req, reply) => {
    if (!sameOrigin(req)) return reply.code(403).send('Origem inválida');
    const volta = safeNext(req.body?.volta);
    const qs = (erro: string) => `/entrar?volta=${encodeURIComponent(volta)}&erro=${encodeURIComponent(erro)}`;
    if (loginBloqueado(req.ip)) return reply.redirect(qs('Muitas tentativas. Espere alguns minutos.'), 303);
    const u = await one<{ id: number; senha_hash: string; ativo: boolean }>("SELECT id, senha_hash, ativo FROM usuarios WHERE usuario = $1 AND papel <> 'agente'", [
      String(req.body?.usuario ?? '').trim().toLowerCase(),
    ]);
    if (!u || !u.ativo || !(await verifyPassword(String(req.body?.senha ?? ''), u.senha_hash))) {
      registrarFalha(req.ip);
      return reply.redirect(qs('Usuário ou senha incorretos.'), 303);
    }
    limparFalhas(req.ip);
    await startSession(reply, u.id, req.headers['user-agent']);
    return reply.redirect(volta, 303);
  });

  app.post('/sair', async (req, reply) => {
    await endSession(req, reply);
    return reply.redirect('/entrar?ok=' + encodeURIComponent('Você saiu.'), 303);
  });

  app.get('/painel', async (_req, reply) => reply.redirect('/painel/inicio'));

  // ---- início
  app.get('/painel/inicio', async (req, reply) => {
    const me = req.usuario!;
    const [k] = await query<{ hoje: number; nao_lidas: number; sem_dono: number; minhas: number; funil: number; ganhos_mes: number; leads_mes: number }>(
      `SELECT
        (SELECT count(DISTINCT lead_id)::int FROM mensagens WHERE direcao = 'entrada' AND criado_em >= date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo') AS hoje,
        (SELECT count(*)::int FROM leads WHERE nao_lidas > 0 AND arquivado_em IS NULL AND bloqueado_em IS NULL AND ($2 = 'admin' OR responsavel_id IS NULL OR responsavel_id = $1)) AS nao_lidas,
        (SELECT count(*)::int FROM leads WHERE responsavel_id IS NULL AND repasse_pausado AND arquivado_em IS NULL AND bloqueado_em IS NULL) AS sem_dono,
        (SELECT count(*)::int FROM leads WHERE responsavel_id = $1) AS minhas,
        (SELECT COALESCE(sum(l.valor_centavos), 0)::bigint FROM leads l JOIN etapas e ON e.id = l.etapa_id WHERE e.tipo = 'aberta') AS funil,
        (SELECT COALESCE(sum(l.valor_centavos), 0)::bigint FROM leads l JOIN etapas e ON e.id = l.etapa_id WHERE e.tipo = 'ganho' AND l.atualizado_em >= date_trunc('month', now())) AS ganhos_mes,
        (SELECT count(*)::int FROM leads WHERE criado_em >= date_trunc('month', now()) AND nao_lead_em IS NULL AND bloqueado_em IS NULL) AS leads_mes`,
      [me.id, me.papel],
    );
    const cham = condominio
      ? (await one<{ aberto: number; andamento: number; construtora: number }>(
          `SELECT count(*) FILTER (WHERE status = 'aberto')::int AS aberto, count(*) FILTER (WHERE status = 'andamento')::int AS andamento,
            count(*) FILTER (WHERE status = 'construtora')::int AS construtora FROM chamados`,
        ))!
      : null;
    const porProjeto = condominio ? [] : await query<ProjetoNav & { abertos: number; ganhos: number; perdidos: number; valor: number }>(
      `SELECT p.id, p.nome, p.cor, p.tipo, p.logo_versao, p.logo IS NOT NULL AS tem_logo,
        count(*) FILTER (WHERE e.tipo = 'aberta')::int AS abertos, count(*) FILTER (WHERE e.tipo = 'ganho')::int AS ganhos,
        count(*) FILTER (WHERE e.tipo = 'perdido')::int AS perdidos, COALESCE(sum(l.valor_centavos) FILTER (WHERE e.tipo = 'aberta'), 0)::bigint AS valor
       FROM projetos p LEFT JOIN leads l ON l.projeto_id = p.id LEFT JOIN etapas e ON e.id = l.etapa_id
       WHERE NOT p.arquivado GROUP BY p.id ORDER BY p.ordem, p.id`,
    );
    const avisos = await query<{ id: number; lead_id: number; texto: string; criado_em: Date }>(
      'SELECT id, lead_id, texto, criado_em FROM avisos WHERE usuario_id = $1 AND NOT lido ORDER BY id DESC LIMIT 10',
      [me.id],
    );
    const recentes = await listarLeads({ f: 'nao_lidas', q: '', p: null }, me);

    const stat = (k: string, v: string, href?: string) => `<${href ? `a href="${href}"` : 'div'} class="card stat pcard"><div class="k">${k}</div><div class="v">${v}</div></${href ? 'a' : 'div'}>`;
    const primeiroNome = me.nome.split(' ')[0];
    const body = `<div class="wrap stack">
<div><h1 style="font-size:24px">Olá, ${esc(primeiroNome)} 👋</h1><p class="muted" style="margin:4px 0 0">Resumo do atendimento ${esc(marca.quem)}.</p></div>
${avisos.length ? `<div class="card" id="avisos"><h2>${icon('bell')} Transferidas para você</h2><div class="list-simple">${avisos.map((a) => `<a href="/painel/conversas?lead=${a.lead_id}">${icon('swap')}<span class="grow">${esc(a.texto)}</span><small class="muted">${hora(a.criado_em)}</small></a>`).join('')}</div></div>` : ''}
<div class="stats">
  ${stat('Conversas hoje', String(k.hoje), '/painel/conversas')}
  ${stat('Não lidas', String(k.nao_lidas), '/painel/conversas?f=nao_lidas')}
  ${stat('Sem dono', String(k.sem_dono), '/painel/conversas?f=sem_dono')}
  ${stat('Minhas conversas', String(k.minhas), '/painel/conversas?f=minhas')}
  ${
    cham
      ? `${stat('Chamados abertos', String(cham.aberto), '/painel/chamados')}
  ${stat('Em andamento', String(cham.andamento), '/painel/chamados')}
  ${stat('Com a construtora', String(cham.construtora), '/painel/chamados')}`
      : `${stat('No funil', brlCurto(Number(k.funil)))}
  ${stat('Fechado no mês', brlCurto(Number(k.ganhos_mes)))}
  ${stat('Leads novos no mês', String(k.leads_mes))}`
  }
</div>
${condominio ? '' : `<div><h2>Projetos</h2><div class="pgrid">${porProjeto
      .map((p) => {
        const total = p.abertos + p.ganhos + p.perdidos;
        const pct = (n: number) => (total ? (n / total) * 100 : 0);
        return `<a class="card pcard" href="/painel/projetos/${p.id}"><div class="row">${plogo(p, 'lg')}<div class="grow"><b>${esc(p.nome)}</b><div class="muted"><small>${p.abertos} em aberto · ${brl(Number(p.valor)) || 'R$ 0,00'}</small></div></div></div>
<div class="bar"><i style="width:${pct(p.abertos)}%;background:var(--accent)"></i><i style="width:${pct(p.ganhos)}%;background:var(--ok)"></i><i style="width:${pct(p.perdidos)}%;background:var(--danger)"></i></div>
<div class="row" style="margin-top:8px"><small class="muted">${p.ganhos} fechados · ${p.perdidos} perdidos</small></div></a>`;
      })
      .join('')}</div></div>`}
<div class="card"><div class="row" style="margin-bottom:6px"><h2 class="grow" style="margin:0">Esperando resposta</h2><a href="/painel/conversas?f=nao_lidas" class="btn sec sm">Ver todas</a></div>
${recentes.length ? `<div class="list-simple">${recentes.slice(0, 6).map((l) => `<a href="/painel/conversas?lead=${l.id}">${avatar(displayName(l), l.id, 'sm')}<span class="grow"><b>${esc(displayName(l))}</b><br><small class="muted">${esc(l.ultima_msg_texto ?? '')}</small></span><span class="badge">${l.nao_lidas}</span></a>`).join('')}</div>` : `<div class="muted">Tudo respondido. 🎉</div>`}</div>
${me.papel === 'admin' && agenteConfigurado() ? await cardIa() : ''}
<div class="card" data-hide-standalone><div class="row">${icon('download')}<div class="grow"><b>Instale o app</b><div class="muted"><small>Use ${condominio ? 'a Central' : 'o CRM'} como aplicativo no celular ou no computador.</small></div></div><a class="btn sec sm" href="/painel/configuracoes?aba=app">Como instalar</a></div></div>
</div>`;
    return render(req, reply, { title: 'Início', active: 'inicio', body });
  });

  // ---- conversas
  app.get<{ Querystring: Record<string, string> }>('/painel/conversas', async (req, reply) => {
    const q = req.query;
    const me = req.usuario!;
    const f = filtroDe(q);
    const [projetos, etapas, leads, usuarios, botOn] = await Promise.all([projetosNav(), todasEtapas(), listarLeads(f, me), atendentes(), botAtivo().then(async (b) => b || (await agenteAtivo()))]);
    const leadId = int(q.lead);
    const achado = leadId ? await getLead(leadId) : undefined;
    const lead = achado && podeVerLead(achado, me) ? achado : undefined;
    if (lead) {
      if (lead.nao_lidas) await markRead(lead.id);
      await query('UPDATE avisos SET lido = true WHERE usuario_id = $1 AND lead_id = $2 AND NOT lido', [me.id, lead.id]);
    }
    const lista = listaHtml(
      leads.map((l) => (l.id === lead?.id ? { ...l, nao_lidas: 0 } : l)),
      lead?.id ?? null,
      f,
    );
    const pill = (v: string, t: string) => `<a class="${f.f === v ? 'on' : ''}" href="/painel/conversas${filtroQs({ ...f, f: v })}">${t}</a>`;

    let chat = achado && !lead
      ? `<div class="empty">${icon('lock')}Esta conversa está com ${esc((await one<{ nome: string }>('SELECT nome FROM usuarios WHERE id = $1', [achado.responsavel_id]))?.nome ?? 'outra pessoa')}. Ela só aparece para você se for transferida.</div>`
      : `<div class="empty">${icon('chat')}Escolha uma conversa.</div>`;
    let ficha = `<div class="empty">${icon('user')}A ficha do ${termo.contato} aparece aqui.</div>`;
    if (lead) {
      const msgs = await mensagensHtml(lead.id, req.usuario!);
      const aberta = windowOpen(lead);
      const base = `/painel/leads/${lead.id}`;
      const dono = usuarios.find((u) => u.id === lead.responsavel_id);
      chat = `
<div class="chathead"><a class="btn ghost icon back" href="/painel/conversas${filtroQs(f)}" aria-label="Voltar">${icon('back')}</a>${avatar(displayName(lead), lead.id)}
<div class="t"><b>${esc(displayName(lead))}</b><small class="muted">${esc(formatPhone(lead.wa_id))}${dono ? ` · com ${esc(dono.nome)}` : lead.repasse_pausado ? ' · sem dono' : ' · com o bot'}</small>${janelaHtml(lead)}</div>
<button class="sec sm" data-toggle-ficha>${icon('info')}Ficha</button></div>
${pedidoBanner(lead, dono?.nome)}
<div class="msgs" id="msgs" data-h="${hash(msgs)}">${msgs}</div>
<div class="compose">${flash(q)}
<div class="ctabs"><button type="button" class="on" data-ctab="msg">${icon('chat')}Mensagem</button><button type="button" data-ctab="nota">${icon('lock')}Nota interna</button></div>
<div data-cpane="msg">${
        aberta
          ? `<div class="file-name" id="envio-arquivo"></div><form id="envio" method="post" action="${base}/enviar" enctype="multipart/form-data">
  <label class="btn sec icon attach" title="Anexar arquivo">${icon('clip')}<input type="file" name="arquivo"></label>
  <textarea name="texto" rows="1" placeholder="Mensagem (sai como *${esc(req.usuario!.nome.split(' ')[0])}*: …)" class="grow"></textarea>
  <div class="rec" aria-live="polite"><button type="button" class="ghost icon" id="rec-cancel" aria-label="Descartar áudio">${icon('trash')}</button><span class="dot"></span><b id="rec-t">0:00</b><small class="muted grow" id="rec-dica"></small><button type="button" class="send" id="rec-send" aria-label="Enviar áudio">${icon('send')}</button></div>
  <button type="button" class="send" id="mic" aria-label="Gravar áudio" title="Toque para gravar, ou segure e solte para enviar" hidden>${icon('mic')}</button>
  <button class="send" id="envio-btn" aria-label="Enviar">${icon('send')}</button></form>`
          : await templateForm(lead, base)
      }</div>
<div data-cpane="nota" hidden><form method="post" action="${base}/nota" class="notaform">
  <textarea name="texto" rows="1" placeholder="Comentário só para a equipe…" class="grow" required></textarea>
  <button class="send nota" aria-label="Salvar nota">${icon('check')}</button></form></div>
</div>`;
      ficha = `<div class="ficha">${await fichaHtml(lead, projetos, etapas, usuarios, botOn, me.papel === 'admin')}</div>`;
    }

    const body = `<div class="inbox ${lead ? 'hasLead' : ''}">
<section class="listcol">
  <div class="filters">
    <form method="get" action="/painel/conversas" class="search">${icon('search')}<input name="q" value="${esc(f.q)}" placeholder="${condominio ? 'Buscar nome, número ou apartamento' : 'Buscar nome, número, etiqueta'}">
      ${f.f !== 'todas' ? `<input type="hidden" name="f" value="${esc(f.f)}">` : ''}${f.p ? `<input type="hidden" name="p" value="${f.p}">` : ''}</form>
    <div class="pills">${pill('todas', 'Todas')}${pill('minhas', 'Minhas')}${pill('sem_dono', 'Sem dono')}${pill('nao_lidas', 'Não lidas')}${botOn ? pill('bot', 'Com o bot') : ''}${condominio ? '' : pill('nao_lead', 'Não é lead')}${pill('arquivadas', 'Arquivadas')}${me.papel === 'admin' || f.f === 'bloqueadas' ? pill('bloqueadas', 'Bloqueadas') : ''}</div>
    ${condominio ? '' : `<select class="projsel" data-nav aria-label="Filtrar por projeto"><option value="/painel/conversas${filtroQs({ ...f, p: null })}">Todos os projetos</option>${projetos
      .map((p) => `<option value="/painel/conversas${filtroQs({ ...f, p: p.id })}" ${f.p === p.id ? 'selected' : ''}>${esc(p.nome)}</option>`)
      .join('')}</select>`}
  </div>
  <div class="list" id="lista" data-h="${hash(lista)}">${lista}</div>
  <details style="padding:12px;border-top:1px solid var(--line)"><summary class="muted">${icon('plus', 'style="width:14px;height:14px;vertical-align:-2px"')} Nova conversa</summary>
    <form method="post" action="/painel/leads/novo"><label>Telefone com DDD</label><input name="telefone" required placeholder="62 99999-8888" inputmode="tel"><label>Nome</label><input name="nome"><button style="margin-top:10px">Abrir conversa</button></form>
  </details>
  ${config.DEMO_MODE ? `<details style="padding:12px;border-top:1px solid var(--line)"><summary class="muted">Simular mensagem recebida</summary><form method="post" action="/painel/demo/receber"><label>Telefone</label><input name="telefone" required><label>Nome</label><input name="nome"><label>Mensagem</label><textarea name="texto" required></textarea><button style="margin-top:10px">Simular</button></form></details>` : ''}
</section>
<section class="chatcol">${chat}</section>
<section class="fichacol">${ficha}</section>
</div>`;
    return render(req, reply, { title: lead ? displayName(lead) : 'Conversas', active: 'conversas', body, full: true, hideTopMobile: Boolean(lead) });
  });

  app.get<{ Querystring: Record<string, string> }>('/painel/conversas/atualizar', async (req) => {
    const f = filtroDe(req.query);
    const pedido = int(req.query.lead);
    const alvo = pedido ? await getLead(pedido) : undefined;
    const leadId = alvo && podeVerLead(alvo, req.usuario!) ? alvo.id : null;
    if (leadId) await markRead(leadId);
    const lista = listaHtml(await listarLeads(f, req.usuario!), leadId, f);
    const msgs = leadId ? await mensagensHtml(leadId, req.usuario!) : null;
    return { lista, listaHash: hash(lista), msgs, msgsHash: msgs == null ? null : hash(msgs), digitando: leadId && digitando.has(leadId) ? ((await agenteUsuario())?.nome.trim().split(/\s+/)[0] ?? 'Assistente') : false, naoLidas: await naoLidasTotal(req.usuario!) };
  });

  // ---- ações no lead
  const leadOr404 = async (req: FastifyRequest<{ Params: { id: string } }>, reply: FastifyReply) => {
    const lead = await getLead(Number(req.params.id));
    if (!lead) reply.code(404).send('Lead não encontrado');
    else if (!podeVerLead(lead, req.usuario!)) {
      reply.code(403).send('Esta conversa está com outra pessoa da equipe.');
      return undefined;
    }
    return lead;
  };
  const conversa = (id: number) => `/painel/conversas?lead=${id}`;

  app.post<{ Params: { id: string } }>('/painel/leads/:id/enviar', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    let texto = '';
    let voz = false;
    let arquivo: { data: Buffer; mime: string; filename: string } | undefined;
    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          const data = await part.toBuffer();
          if (data.length) arquivo = { data, mime: part.mimetype || 'application/octet-stream', filename: part.filename || 'arquivo' };
        } else if (part.fieldname === 'texto') texto = String(part.value ?? '');
        else if (part.fieldname === 'voz') voz = String(part.value ?? '') === '1';
      }
    } else texto = String((req.body as any)?.texto ?? '');
    texto = texto.trim();
    const json = querJson(req);
    if (!texto && !arquivo) return json ? { ok: false, erro: 'Mensagem vazia.' } : back(reply, conversa(lead.id));
    try {
      if (arquivo && voz) {
        const audio = await prepararVoz(arquivo);
        await sendFileToLead(lead, audio, undefined, req.usuario!.id, { voz: audio.voz });
      } else if (arquivo) await sendFileToLead(lead, arquivo, texto || undefined, req.usuario!.id);
      else await sendTextToLead(lead, texto, req.usuario!.id);
    } catch (err) {
      const erro = `Não foi enviado: ${(err as Error).message}`;
      return json ? reply.code(502).send({ ok: false, erro }) : back(reply, conversa(lead.id), { erro });
    }
    return json ? { ok: true } : back(reply, conversa(lead.id));
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/nota', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    const texto = String(req.body?.texto ?? '').trim().slice(0, 4000);
    if (texto) {
      await addNote(lead.id, req.usuario!.id, texto);
      await pedirOrganizacao(lead.id);
    }
    return querJson(req) ? { ok: !!texto } : back(reply, conversa(lead.id));
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/mensagens/:id/nota', async (req, reply) => {
    const m = await one<{ id: number; lead_id: number; usuario_id: number | null }>("SELECT id, lead_id, usuario_id FROM mensagens WHERE id = $1 AND direcao = 'nota'", [Number(req.params.id) || 0]);
    if (!m) return reply.code(404).send({ ok: false, erro: 'Nota não encontrada.' });
    if (!podeEditarNota(m, req.usuario!)) return reply.code(403).send({ ok: false, erro: 'Só quem escreveu a nota (ou um administrador) pode editar.' });
    const texto = String(req.body?.texto ?? '').trim().slice(0, 4000);
    if (!texto) return reply.code(400).send({ ok: false, erro: 'A nota não pode ficar vazia.' });
    await query('UPDATE mensagens SET texto = $2, editado_em = now() WHERE id = $1', [m.id, texto]);
    return querJson(req) ? { ok: true } : back(reply, conversa(m.lead_id));
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/template', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    const b = req.body ?? {};
    let [nome, idioma] = String(b.template ?? '').trim().split('|');
    idioma = (idioma || String(b.idioma ?? 'pt_BR')).trim();
    if (!/^[a-z0-9_]+$/.test(nome ?? '')) return back(reply, conversa(lead.id), { erro: 'Escolha um template (nome com letras minúsculas, números e _).' });
    const tpl = (await listTemplates()).find((t) => t.name === nome && t.language === idioma);
    const params: string[] = [];
    for (let i = 1; i <= (tpl?.vars ?? 0); i++) {
      const v = String(b[`p${i}`] ?? '').trim();
      if (!v) return back(reply, conversa(lead.id), { erro: `Preencha a variável {{${i}}} do template.` });
      params.push(v.slice(0, 500));
    }
    try {
      await sendTemplateToLead(lead, nome, idioma, req.usuario!.id, params, tpl?.body);
    } catch (err) {
      return back(reply, conversa(lead.id), { erro: `Template não enviado: ${(err as Error).message}` });
    }
    return back(reply, conversa(lead.id), { ok: 'Template enviado.' });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/ficha', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    const b = req.body ?? {};
    // Campo que não veio no formulário (ex.: empresa e valor no modo condomínio) fica como está.
    const t = (k: keyof Lead & string) => (k in b ? String(b[k] ?? '').trim() || null : ((lead[k] as string | null) ?? null));
    const etiquetas = 'etiquetas' in b ? [...new Set(String(b.etiquetas ?? '').split(',').map((s) => s.trim().replace(/^#/, '')).filter(Boolean))] : lead.etiquetas;
    const valor = 'valor' in b ? parseBrl(b.valor) : lead.valor_centavos;
    await query(
      `UPDATE leads SET nome = $2, empresa = $3, email = $4, origem = $5, valor_centavos = $6, etiquetas = $7, observacoes = $8, atualizado_em = now() WHERE id = $1`,
      [lead.id, t('nome'), t('empresa'), t('email'), t('origem'), valor, etiquetas, t('observacoes')],
    );
    if ((lead.valor_centavos ?? null) !== valor && valor != null) await logActivity(lead.id, 'valor', `Valor estimado: ${brl(valor)}`, undefined, req.usuario!.id);
    if ((lead.observacoes ?? null) !== t('observacoes') && t('observacoes')) await pedirOrganizacao(lead.id);
    return back(reply, conversa(lead.id), { ok: 'Ficha salva.' });
  });

  app.post<{ Params: { id: string }; Body: Record<string, any> }>('/painel/leads/:id/mover', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    const b = req.body ?? {};
    let projetoId: number | null;
    let etapaId: number | null;
    if (typeof b.destino === 'string') {
      const [p, e] = b.destino.split(':');
      projetoId = int(p);
      etapaId = int(e);
    } else {
      projetoId = int(b.projeto_id);
      etapaId = int(b.etapa_id);
    }
    const posicao = b.posicao != null && b.posicao !== '' ? Number(b.posicao) : undefined;
    try {
      await moveLead(lead.id, projetoId, etapaId, Number.isFinite(posicao) ? posicao : undefined, req.usuario!.id);
    } catch (err) {
      if (wantsJson(req)) return reply.code(400).send({ erro: (err as Error).message });
      return back(reply, conversa(lead.id), { erro: (err as Error).message });
    }
    if (wantsJson(req)) return { ok: true };
    return back(reply, conversa(lead.id));
  });

  app.post<{ Params: { id: string } }>('/painel/leads/:id/repasse', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    await query('UPDATE leads SET repasse_pausado = NOT repasse_pausado, pedido_setor = CASE WHEN repasse_pausado THEN NULL ELSE pedido_setor END, pedido_em = CASE WHEN repasse_pausado THEN NULL ELSE pedido_em END WHERE id = $1', [lead.id]);
    if (lead.repasse_pausado) await resetBotSession(lead.id); // reativado: o bot recomeça o fluxo na próxima mensagem
    await logActivity(lead.id, 'repasse', lead.repasse_pausado ? 'Bot reativado' : 'Bot pausado (atendimento humano)', undefined, req.usuario!.id);
    return back(reply, conversa(lead.id));
  });

  // Conversa de teste: limpa as mensagens (o contato fica) ou apaga o contato inteiro. Só admin.
  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/limpar', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    if (req.body?.acao === 'contato') {
      await query('DELETE FROM leads WHERE id = $1', [lead.id]);
      return back(reply, '/painel/conversas', { ok: `${displayName(lead)} foi apagado.` });
    }
    await tx(async (db) => {
      await db.query('DELETE FROM mensagens WHERE lead_id = $1', [lead.id]);
      await db.query('DELETE FROM atividades WHERE lead_id = $1', [lead.id]);
      await db.query('DELETE FROM bot_sessoes WHERE lead_id = $1', [lead.id]);
      await db.query('DELETE FROM avisos WHERE lead_id = $1', [lead.id]);
      await db.query('UPDATE leads SET nao_lidas = 0, ultima_msg_texto = NULL, atualizado_em = now() WHERE id = $1', [lead.id]);
    });
    return back(reply, conversa(lead.id), { ok: 'Conversa limpa.' });
  });

  app.post<{ Body: Record<string, string> }>('/painel/ia/saldo', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const num = (v: unknown) => Number(String(v ?? '').replace(/[^\d,.-]/g, '').replace(/\.(?=.*[.,])/g, '').replace(',', '.'));
    const saldo = num(req.body?.saldo);
    const alerta = num(req.body?.alerta);
    if (!Number.isFinite(saldo) || saldo < 0) return back(reply, '/painel/inicio', { erro: 'Saldo inválido.' });
    await setSaldo(saldo, Number.isFinite(alerta) && alerta >= 0 ? alerta : undefined);
    return back(reply, '/painel/inicio', { ok: 'Saldo da IA atualizado.' });
  });

  app.post<{ Params: { id: string } }>('/painel/leads/:id/organizar', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    try {
      return back(reply, conversa(lead.id), { ok: await organizarLead(lead.id) });
    } catch (err) {
      return back(reply, conversa(lead.id), { erro: `Não deu para organizar: ${(err as Error).message}` });
    }
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/nao-lead', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    const nao = req.body?.acao !== 'lead';
    await setNaoLead(lead.id, nao, nao ? `marcado por ${req.usuario!.nome.split(' ')[0]}` : null, req.usuario!.id);
    return back(reply, conversa(lead.id), { ok: nao ? `${displayName(lead)} não conta mais como lead.` : `${displayName(lead)} voltou a ser lead.` });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/arquivar', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    const arquivar = req.body?.acao !== 'desarquivar';
    await setArquivado(lead.id, arquivar, req.usuario!.id);
    return arquivar ? back(reply, '/painel/conversas', { ok: `Conversa com ${displayName(lead)} arquivada. Ela volta se o cliente escrever.` }) : back(reply, conversa(lead.id), { ok: 'Conversa desarquivada.' });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/bloquear', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    const bloquear = req.body?.acao !== 'desbloquear';
    const r = await setBloqueio(lead, bloquear, req.usuario!.id);
    if (!bloquear) return back(reply, conversa(lead.id), { ok: r.erroMeta ? `Desbloqueado no CRM. No WhatsApp não deu: ${r.erroMeta}` : 'Contato desbloqueado.' });
    const ok = r.meta
      ? `${displayName(lead)} foi bloqueado no CRM e no WhatsApp.`
      : r.erroMeta
        ? `${displayName(lead)} foi bloqueado no CRM: as mensagens dele são ignoradas. No WhatsApp a Meta não aceitou (${r.erroMeta}); ela só bloqueia quem escreveu nas últimas 24h.`
        : `${displayName(lead)} foi bloqueado no CRM.`;
    return back(reply, '/painel/conversas', { ok });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/transferir', async (req, reply) => {
    const lead = await leadOr404(req, reply);
    if (!lead) return;
    const para = int(req.body?.para);
    if (para === lead.responsavel_id && !String(req.body?.nota ?? '').trim()) return back(reply, conversa(lead.id));
    try {
      await transferLead(lead.id, para, req.usuario!.id, req.body?.nota);
    } catch (err) {
      if (wantsJson(req)) return reply.code(400).send({ erro: (err as Error).message });
      return back(reply, conversa(lead.id), { erro: (err as Error).message });
    }
    if (wantsJson(req)) return reply.send({ ok: true });
    const ok = para ? 'Conversa transferida.' : 'Conversa devolvida para a fila.';
    const aindaVe = podeVerLead({ responsavel_id: para }, req.usuario!);
    return back(reply, aindaVe ? conversa(lead.id) : '/painel/conversas', { ok });
  });

  app.post<{ Body: Record<string, string> }>('/painel/leads/novo', async (req, reply) => {
    const waId = normalizePhone(String(req.body?.telefone ?? ''));
    if (!waId) return back(reply, '/painel/conversas', { erro: 'Telefone inválido.' });
    const lead = await upsertLead(waId);
    const nome = String(req.body?.nome ?? '').trim();
    if (nome && !lead.nome) await query('UPDATE leads SET nome = $2 WHERE id = $1', [lead.id, nome]);
    await query('UPDATE leads SET ultima_msg_em = COALESCE(ultima_msg_em, now()), repasse_pausado = true, responsavel_id = COALESCE(responsavel_id, $2) WHERE id = $1', [
      lead.id,
      req.usuario!.id,
    ]);
    return back(reply, conversa(lead.id));
  });

  // Cartão de contato compartilhado: cria (ou abre) o lead com os dados do cartão.
  app.post<{ Params: { id: string; i: string } }>('/painel/mensagens/:id/contato/:i', async (req, reply) => {
    const m = await one<{ lead_id: number; dados: { contatos?: Cartao[] } | null }>("SELECT lead_id, dados FROM mensagens WHERE id = $1 AND tipo = 'contacts'", [int(req.params.id)]);
    const origem = m ? await getLead(m.lead_id) : undefined;
    if (!m || !origem || !podeVerLead(origem, req.usuario!)) return reply.code(404).send('Contato não encontrado');
    const c = m.dados?.contatos?.[Number(req.params.i)];
    const tel = c?.telefones.find((t) => t.wa_id) ?? c?.telefones.find((t) => normalizePhone(t.numero));
    const waId = tel?.wa_id || (tel ? normalizePhone(tel.numero) : null);
    if (!c || !waId) return back(reply, conversa(m.lead_id), { erro: 'Esse cartão não tem um telefone válido.' });
    const lead = await upsertLead(waId);
    const novo = !lead.ultima_msg_em && !lead.nome;
    await query(
      `UPDATE leads SET nome = COALESCE(nome, NULLIF($2, '')), empresa = COALESCE(empresa, $3), email = COALESCE(email, $4),
         origem = COALESCE(origem, $5), ultima_msg_em = COALESCE(ultima_msg_em, now()), repasse_pausado = true,
         responsavel_id = COALESCE(responsavel_id, $6), atualizado_em = now() WHERE id = $1`,
      [lead.id, c.nome === 'Contato' ? '' : c.nome, c.empresa ?? null, c.emails[0] ?? null, `Indicação de ${displayName(origem)}`, req.usuario!.id],
    );
    if (novo) await logActivity(lead.id, 'criado', `Criado a partir do contato que ${displayName(origem)} compartilhou`, undefined, req.usuario!.id);
    const atual = await getLead(lead.id);
    if (atual && !podeVerLead(atual, req.usuario!)) return back(reply, conversa(m.lead_id), { erro: 'Esse contato já existe e está com outra pessoa da equipe.' });
    return back(reply, conversa(lead.id), { ok: novo ? `${c.nome} foi adicionado aos contatos.` : undefined });
  });

  app.get<{ Params: { id: string } }>('/painel/midia/:id', async (req, reply) => {
    const m = await one<Mensagem & { responsavel_id: number | null }>('SELECT m.*, l.responsavel_id FROM mensagens m JOIN leads l ON l.id = m.lead_id WHERE m.id = $1', [Number(req.params.id)]);
    if (!m?.midia_id) return reply.code(404).send('Sem mídia');
    if (!podeVerLead(m, req.usuario!)) return reply.code(403).send('Esta conversa está com outra pessoa da equipe.');
    const file = await downloadMedia(m.midia_id);
    if (!file) return reply.code(404).send('Mídia indisponível (a Meta guarda por tempo limitado).');
    const nome = (m.midia_nome ?? `arquivo-${m.id}`).replace(/[^\w.\- ]/g, '_');
    return reply
      .header('Content-Type', file.mime)
      .header('Cache-Control', 'private, max-age=86400')
      .header('Content-Disposition', `${m.tipo === 'document' ? 'attachment' : 'inline'}; filename="${nome}"`)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'")
      .send(file.data);
  });

  if (config.DEMO_MODE) {
    app.post<{ Body: Record<string, string> }>('/painel/demo/receber', async (req, reply) => {
      const waId = normalizePhone(String(req.body?.telefone ?? ''));
      const texto = String(req.body?.texto ?? '').trim();
      if (!waId || !texto) return back(reply, '/painel/conversas', { erro: 'Informe telefone e mensagem.' });
      const { lead } = await recordIncoming({
        waMessageId: `demo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        from: waId,
        profileName: String(req.body?.nome ?? '').trim() || undefined,
        type: 'text',
        text: texto,
      });
      return back(reply, conversa(lead.id));
    });
  }

  // ---- funil (kanban)
  app.get('/painel/funil', async (_req, reply) => {
    if (condominio) return reply.redirect('/painel/chamados', 303); // sem funil de vendas no condomínio
    const p = await one<{ id: number }>("SELECT id FROM projetos WHERE NOT arquivado ORDER BY tipo = 'equipe', ordem, id LIMIT 1");
    return reply.redirect(p ? `/painel/projetos/${p.id}` : '/painel/configuracoes', 303);
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>('/painel/projetos/:id', async (req, reply) => {
    if (condominio) return reply.redirect('/painel/chamados', 303);
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return reply.code(404).send('Projeto não encontrado');
    const projetos = await projetosNav();
    const projeto = await one<ProjetoNav & { arquivado: boolean }>('SELECT id, nome, cor, tipo, logo_versao, logo IS NOT NULL AS tem_logo, arquivado FROM projetos WHERE id = $1', [id]);
    const porAtendente = req.query.ver === 'atendentes';
    if (!projeto) return reply.code(404).send('Projeto não encontrado');
    const etapas = await query<Etapa>('SELECT * FROM etapas WHERE projeto_id = $1 ORDER BY ordem, id', [projeto.id]);
    const leads = await query<Lead & { resp_nome: string | null }>(
      `SELECT l.*, u.nome AS resp_nome FROM leads l LEFT JOIN usuarios u ON u.id = l.responsavel_id WHERE l.projeto_id = $1 AND l.bloqueado_em IS NULL
       AND ($2 = 'admin' OR l.responsavel_id IS NULL OR l.responsavel_id = $3) ORDER BY l.posicao, l.id`,
      [projeto.id, req.usuario!.papel, req.usuario!.id],
    );
    const busca = (req.query.q ?? '').trim().toLowerCase();
    const visivel = (l: Lead) => !busca || [displayName(l), l.wa_id, l.empresa ?? '', ...l.etiquetas].some((s) => s.toLowerCase().includes(busca));
    const total = (ls: Lead[]) => ls.reduce((s, l) => s + (l.valor_centavos ?? 0), 0);
    const tipoDe = (l: Lead) => etapas.find((e) => e.id === l.etapa_id)?.tipo;
    const abertos = leads.filter((l) => tipoDe(l) === 'aberta');
    const ganhos = leads.filter((l) => tipoDe(l) === 'ganho');
    const perdidos = leads.filter((l) => tipoDe(l) === 'perdido');
    const conv = ganhos.length + perdidos.length ? Math.round((ganhos.length / (ganhos.length + perdidos.length)) * 100) : null;
    const semEtapa = leads.filter((l) => !tipoDe(l));

    const card = (l: Lead & { resp_nome: string | null }) => `<a class="kcard" draggable="true" data-id="${l.id}" href="${conversa(l.id)}">
  <div class="l1">${avatar(displayName(l), l.id, 'sm')}<b>${esc(displayName(l))}</b>${l.nao_lidas ? `<span class="badge">${l.nao_lidas}</span>` : ''}</div>
  ${l.empresa ? `<div class="muted" style="margin-top:4px"><small>${esc(l.empresa)}</small></div>` : ''}
  <div class="prev">${esc(l.ultima_msg_texto ?? '')}</div>
  <div class="l3">${porAtendente && l.etapa_id ? `<span class="chip">${esc(etapas.find((e) => e.id === l.etapa_id)?.nome ?? '')}</span>` : ''}${l.valor_centavos != null ? `<span class="chip">${brl(l.valor_centavos)}</span>` : ''}${l.resp_nome ? `<span class="chip">${esc(l.resp_nome.split(' ')[0])}</span>` : ''}${l.etiquetas
    .slice(0, 3)
    .map((t) => `<span class="chip">#${esc(t)}</span>`)
    .join('')}<span class="when">${hora(l.ultima_msg_em)}</span></div>
  <select aria-label="Mover para">${etapas.map((e) => `<option value="${e.id}" ${e.id === l.etapa_id ? 'selected' : ''}>→ ${esc(e.nome)}</option>`).join('')}</select>
</a>`;
    const coluna = (e: Etapa) => {
      const ls = leads.filter((l) => l.etapa_id === e.id);
      return `<div class="col ${e.tipo}"><div class="ch"><span class="dot"></span>${esc(e.nome)}<span class="n">${ls.length}</span></div>
<div class="sum">${total(ls) ? brl(total(ls)) : '&nbsp;'}</div>
<div class="cards" data-etapa="${e.id}">${ls.filter(visivel).map(card).join('')}</div></div>`;
    };
    const colunaResp = (u: { id: number | null; nome: string }) => {
      const ls = leads.filter((l) => (l.responsavel_id ?? null) === u.id);
      return `<div class="col aberta"><div class="ch"><span class="dot"></span>${esc(u.nome)}<span class="n">${ls.length}</span></div>
<div class="sum">${total(ls) ? brl(total(ls)) : '&nbsp;'}</div>
<div class="cards" data-resp="${u.id ?? ''}">${ls.filter(visivel).map(card).join('')}</div></div>`;
    };
    const pessoas: { id: number | null; nome: string }[] = porAtendente ? await atendentes() : [];
    // Quem tem card aqui mas saiu da equipe continua aparecendo, para nenhum card sumir do quadro.
    if (porAtendente) for (const l of leads) if (l.responsavel_id && !pessoas.some((u) => u.id === l.responsavel_id)) pessoas.push({ id: l.responsavel_id, nome: l.resp_nome ?? 'Ex-atendente' });
    const qs = (ver: string) => {
      const u = new URLSearchParams();
      if (ver) u.set('ver', ver);
      if (req.query.q) u.set('q', req.query.q);
      const t = u.toString();
      return `/painel/projetos/${projeto.id}${t ? `?${t}` : ''}`;
    };
    const visao = `<div class="seg"><a class="${porAtendente ? '' : 'on'}" href="${qs('')}">Por etapa</a><a class="${porAtendente ? 'on' : ''}" href="${qs('atendentes')}">Por atendente</a></div>`;
    const tabs = projetos.filter((p) => (p.tipo === 'equipe') === (projeto.tipo === 'equipe'));
    const body = `
<div class="boardhead">${plogo(projeto, 'lg')}<div class="grow"><h1>${esc(projeto.nome)}</h1>
  <div class="kpis" style="margin-top:6px"><div><b>${abertos.length}</b>em aberto</div><div><b>${brl(total(abertos)) || 'R$ 0,00'}</b>no funil</div><div><b>${ganhos.length}</b>fechados (${brl(total(ganhos)) || 'R$ 0,00'})</div>${conv != null ? `<div><b>${conv}%</b>conversão</div>` : ''}</div></div>
  ${visao}
  <form method="get" class="search" style="width:220px">${porAtendente ? '<input type="hidden" name="ver" value="atendentes">' : ''}${icon('search')}<input name="q" value="${esc(req.query.q ?? '')}" placeholder="Filtrar cards"></form>
  <a class="btn sec" href="/painel/conversas?p=${projeto.id}">${icon('chat')}Conversas</a></div>
${tabs.length > 1 ? `<div class="ptabs">${tabs.map((p) => `<a class="${p.id === projeto.id ? 'on' : ''}" href="/painel/projetos/${p.id}${porAtendente ? '?ver=atendentes' : ''}">${plogo(p, 'xs')}${esc(p.nome)}</a>`).join('')}</div>` : ''}
${semEtapa.length && !porAtendente ? `<div class="flash erro" style="margin:0 24px 10px">${semEtapa.length} lead(s) sem etapa: abra a ficha e escolha uma etapa.</div>` : ''}
${
  porAtendente
    ? `<div class="board" data-projeto="${projeto.id}" data-ver="atendentes">${[{ id: null, nome: 'Sem dono' }, ...pessoas].map(colunaResp).join('')}</div>`
    : `<div class="board" data-projeto="${projeto.id}">${etapas.map(coluna).join('') || `<div class="empty">Este projeto não tem etapas. <a href="/painel/configuracoes?aba=projetos">Criar etapas</a></div>`}</div>`
}`;
    return render(req, reply, { title: projeto.nome, active: `p${projeto.id}`, body, full: true, hideTopMobile: false });
  });

  app.get<{ Params: { id: string } }>('/painel/projetos/:id/logo', async (req, reply) => {
    const p = await one<{ logo: Buffer | null; logo_mime: string | null }>('SELECT logo, logo_mime FROM projetos WHERE id = $1', [Number(req.params.id)]);
    if (!p?.logo) return reply.code(404).send('Sem logo');
    return reply
      .header('Content-Type', p.logo_mime ?? 'image/png')
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      .send(p.logo);
  });
}
