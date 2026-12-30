import type { FastifyInstance } from 'fastify';
import { query } from '../db.js';
import { condominio } from '../perfil.js';
import { formatPhone } from '../crm/leads.js';
import { back, int, render, requireAdmin } from './common.js';
import { lerPlanilha } from '../crm/planilha.js';
import { importarTelefones } from '../crm/moradores.js';
import { confirmarCadastro, gerarUnidades, importarVagas, nomeVinculo, unidadePorTexto, vincularMorador, VINCULOS } from '../crm/unidades.js';
import { podeVerLead } from './routes.js';
import { esc, flash, hora, icon } from './ui.js';
import {
  CATEGORIAS, URGENCIAS, STATUS, anotar, criarChamado, definirResponsavel, fotosDoChamado, getChamado, lerUrgencia, mudarStatus, nomeStatus, nomeUrgencia, type Chamado,
} from '../crm/chamados.js';
import { config } from '../config.js';

/** Telas próprias do modo condomínio: Chamados e Moradores. No CRM de vendas, voltam para o Início. */

export const STATUS_CHAMADO: [string, string][] = STATUS.filter(([k]) => k !== 'cancelado');

interface ChamadoCard {
  id: number;
  protocolo: string;
  categoria: string;
  local: string | null;
  urgencia: string;
  status: string;
  criado_em: Date;
  lead_id: number | null;
  unidade: string | null;
  nome: string | null;
  nome_perfil: string | null;
  wa_id: string | null;
}

interface UnidadeLinha {
  id: number;
  torre: string;
  numero: string;
  vaga: string | null;
  vaga_pavimento: string | null;
  vaga_tipo: string | null;
  moradores: { id: number; nome: string; vinculo: string | null; confirmado: boolean }[];
}

export const opcoesVinculo = (atual: string | null) =>
  VINCULOS.map(([k, n]) => `<option value="${k}" ${k === (atual ?? 'morador') ? 'selected' : ''}>${n}</option>`).join('');

export async function condominioRoutes(app: FastifyInstance) {
  app.get<{ Querystring: Record<string, string> }>('/painel/chamados', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    // Concluídos: só os dos últimos 30 dias, para o quadro não crescer sem fim.
    const chamados = await query<ChamadoCard>(
      `SELECT c.id, c.protocolo, c.categoria, c.local, c.urgencia, c.status, c.criado_em, c.lead_id,
        COALESCE(u.torre || ' ' || u.numero, c.unidade_informada) AS unidade,
        COALESCE(c.nome_informado, l.nome) AS nome, l.nome_perfil, l.wa_id
       FROM chamados c LEFT JOIN unidades u ON u.id = c.unidade_id LEFT JOIN leads l ON l.id = c.lead_id
       WHERE c.status <> 'cancelado' AND (c.status <> 'concluido' OR c.concluido_em > now() - interval '30 days')
       ORDER BY (c.urgencia = 'alta') DESC, c.criado_em DESC LIMIT 400`,
    );
    const quem = (c: ChamadoCard) => c.nome || c.nome_perfil || (c.wa_id ? formatPhone(c.wa_id) : '');
    const card = (c: ChamadoCard) =>
      `<a class="cc ${c.urgencia === 'alta' ? 'alta' : ''}" href="/painel/chamados/${c.id}"><div class="row"><b class="grow">${esc(c.categoria)}</b><small class="muted">${hora(c.criado_em)}</small></div>
<small class="muted">${[c.local, c.unidade && `Apto ${c.unidade}`, quem(c)].filter(Boolean).map(esc).join(' · ')}</small>
<div><small class="muted">Protocolo ${esc(c.protocolo)}${c.urgencia === 'alta' ? ' · <b class="urg">Urgente</b>' : ''}</small></div></a>`;
    const quadro = `<div class="cham">${STATUS_CHAMADO.map(([k, nome]) => {
      const lista = chamados.filter((c) => c.status === k);
      return `<section class="ccol${lista.length ? '' : ' vazia'}"><h3><span>${nome}</span><span class="chip">${lista.length}</span></h3>${lista.map(card).join('') || '<small class="muted">Nenhum.</small>'}</section>`;
    }).join('')}</div>`;
    const body = `<div class="wrap stack">
<div class="row cab"><div class="grow"><h1 class="dup">Chamados</h1><p class="muted" style="margin:4px 0 0">Pedidos de manutenção dos moradores, do aberto ao concluído. Toque num chamado para ver e mudar.</p></div>
<a class="btn sm" href="/painel/chamados/novo">${icon('plus')} Novo chamado</a></div>
${flash(req.query)}
${chamados.length ? '' : `<div class="card">${icon('info')} Nenhum chamado ainda. Os chamados abertos pelo formulário do WhatsApp aparecem aqui.</div>`}
${quadro}
</div>`;
    return render(req, reply, { title: 'Chamados', active: 'chamados', body });
  });

  // ---------------------------------------------------------------- chamado: novo, detalhe e ações
  const dataHora = (d: Date | string | null) =>
    d ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(d)) : '';
  const voltarChamado = (id: number) => `/painel/chamados/${id}`;

  app.get<{ Querystring: Record<string, string> }>('/painel/chamados/novo', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const leadId = int(req.query.lead);
    const lead = leadId
      ? await query<{ id: number; nome: string; responsavel_id: number | null; apto: string | null }>(
          `SELECT l.id, COALESCE(l.nome, l.nome_perfil, l.wa_id) AS nome, l.responsavel_id, u.torre || ' ' || u.numero AS apto
           FROM leads l LEFT JOIN unidades u ON u.id = l.unidade_id WHERE l.id = $1`,
          [leadId],
        ).then((r) => r[0])
      : undefined;
    const ok = lead && podeVerLead(lead, req.usuario!) ? lead : undefined;
    const body = `<div class="wrap stack" style="max-width:640px">
<a href="/painel/chamados" class="muted">${icon('back')} Chamados</a>
<div><h1 class="dup">Novo chamado</h1><p class="muted" style="margin:4px 0 0">Para quando o pedido chega por telefone, na portaria ou pela própria equipe.</p></div>
${flash(req.query)}
<form method="post" action="/painel/chamados" class="card">
${ok ? `<input type="hidden" name="lead" value="${ok.id}"><p style="margin-top:0">Morador: <b>${esc(ok.nome)}</b></p>` : ''}
<label>Assunto</label><select name="categoria">${CATEGORIAS.map((c) => `<option>${esc(c)}</option>`).join('')}</select>
<div class="row" style="gap:10px;flex-wrap:wrap"><div class="grow"><label>Local</label><input name="local" placeholder="Ex.: Elevador social da Torre A" maxlength="120"></div>
<div><label>Apartamento</label><input name="unidade" value="${esc(ok?.apto ?? '')}" placeholder="Ex.: A 302" style="width:120px" maxlength="40"></div></div>
<label class="marca"><input type="checkbox" name="area" value="unidade"><span>Problema dentro do apartamento (assistência da construtora)</span></label>
<label>O que aconteceu</label><textarea name="descricao" maxlength="2000" required></textarea>
<label>Urgência</label><select name="urgencia">${URGENCIAS.map(([k, n]) => `<option value="${k}" ${k === 'media' ? 'selected' : ''}>${n}</option>`).join('')}</select>
<div class="row" style="margin-top:14px"><button>Abrir chamado</button></div>
</form></div>`;
    return render(req, reply, { title: 'Novo chamado', active: 'chamados', body });
  });

  app.post<{ Body: Record<string, string> }>('/painel/chamados', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const b = req.body ?? {};
    const descricao = String(b.descricao ?? '').trim().slice(0, 2000);
    if (!descricao) return back(reply, '/painel/chamados/novo', { erro: 'Conte o que aconteceu.' });
    let leadId = int(b.lead);
    if (leadId) {
      const l = await query<{ id: number; responsavel_id: number | null }>('SELECT id, responsavel_id FROM leads WHERE id = $1', [leadId]).then((r) => r[0]);
      if (!l || !podeVerLead(l, req.usuario!)) leadId = null;
    }
    const categoria = CATEGORIAS.includes(String(b.categoria)) ? String(b.categoria) : 'Outro';
    const c = await criarChamado(
      {
        categoria,
        local: String(b.local ?? '').trim().slice(0, 120),
        unidade: String(b.unidade ?? '').trim().slice(0, 40),
        descricao,
        urgencia: lerUrgencia(b.urgencia),
        nome: '',
        area: b.area === 'unidade' ? 'unidade' : 'comum',
        leadId,
        origem: 'painel',
      },
      req.usuario!.id,
    );
    return back(reply, voltarChamado(c.id), { ok: `Chamado ${c.protocolo} aberto.` });
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>('/painel/chamados/:id', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const id = int(req.params.id);
    const c = id
      ? await query<Chamado & { apto: string | null; lead_nome: string | null; wa_id: string | null; lead_resp: number | null; resp_nome: string | null }>(
          `SELECT c.*, u.torre || ' ' || u.numero AS apto, COALESCE(l.nome, l.nome_perfil) AS lead_nome, l.wa_id, l.responsavel_id AS lead_resp, r.nome AS resp_nome
           FROM chamados c LEFT JOIN unidades u ON u.id = c.unidade_id LEFT JOIN leads l ON l.id = c.lead_id LEFT JOIN usuarios r ON r.id = c.responsavel_id
           WHERE c.id = $1`,
          [id],
        ).then((r) => r[0])
      : undefined;
    if (!c) return reply.code(404).type('text/plain').send('Chamado não encontrado.');
    const eventos = await query<{ tipo: string; texto: string; criado_em: Date; avisou_morador: boolean; nome: string | null }>(
      'SELECT e.tipo, e.texto, e.criado_em, e.avisou_morador, u.nome FROM chamado_eventos e LEFT JOIN usuarios u ON u.id = e.usuario_id WHERE e.chamado_id = $1 ORDER BY e.id DESC',
      [c.id],
    );
    const equipe = await query<{ id: number; nome: string }>("SELECT id, nome FROM usuarios WHERE ativo AND papel <> 'agente' ORDER BY nome");
    const verConversa = !!c.lead_id && podeVerLead({ responsavel_id: c.lead_resp }, req.usuario!);
    const fotos = verConversa ? await fotosDoChamado(c) : [];
    const galeria = fotos.length
      ? `<div class="card"><h2 style="margin-top:0">Fotos do morador</h2><div class="fotos">${fotos
          .map((f) =>
            f.tipo === 'video'
              ? `<video src="/painel/midia/${f.id}" controls preload="metadata"></video>`
              : `<a href="/painel/midia/${f.id}" target="_blank" rel="noopener" title="${esc(dataHora(f.criado_em))}"><img src="/painel/midia/${f.id}" alt="Foto enviada em ${esc(dataHora(f.criado_em))}" loading="lazy"></a>`,
          )
          .join('')}</div><small class="muted">Enviadas na conversa depois da abertura do chamado.</small></div>`
      : '';
    const morador = c.lead_id
      ? podeVerLead({ responsavel_id: c.lead_resp }, req.usuario!)
        ? `<a href="/painel/conversas?lead=${c.lead_id}">${esc(c.nome_informado || c.lead_nome || formatPhone(c.wa_id ?? ''))}</a> <small class="muted">${esc(formatPhone(c.wa_id ?? ''))}</small>`
        : esc(c.nome_informado || c.lead_nome || '')
      : esc(c.nome_informado ?? '') || '<span class="muted">Sem WhatsApp</span>';
    const apto = c.apto ?? (c.unidade_informada ? `${c.unidade_informada} <small class="muted">(não achado na lista)</small>` : '');
    const resp = [c.resp_nome, c.responsavel_externo].filter(Boolean).map(esc).join(' · ') || '<span class="muted">Ninguém ainda</span>';
    const kv = (k: string, v: string) => (v ? `<div>${k}</div><div>${v}</div>` : '');
    const linha = eventos
      .map(
        (e) => `<li><div class="row"><b class="grow">${esc(e.texto)}</b><small class="muted">${dataHora(e.criado_em)}</small></div>
<small class="muted">${[e.nome, e.tipo === 'nota' ? 'nota interna' : '', e.avisou_morador ? '✓ morador avisado' : ''].filter(Boolean).map(esc).join(' · ')}</small></li>`,
      )
      .join('');
    const fechado = c.status === 'concluido' || c.status === 'cancelado';
    const avisar = c.lead_id
      ? `<label class="check"><input type="checkbox" name="avisar" value="1" checked> Avisar o morador no WhatsApp<small class="muted">Fora das 24h após a última mensagem dele, vai pelo modelo aprovado <b>${esc(config.CHAMADO_TEMPLATE)}</b> (sem o recado).</small></label>`
      : '';
    const construtora =
      c.area === 'unidade' && c.status !== 'construtora' && !fechado
        ? `<form method="post" action="/painel/chamados/${c.id}/status" class="card"><input type="hidden" name="status" value="construtora">
<p style="margin-top:0">Problema dentro do apartamento: quem resolve é a assistência técnica da construtora (<a href="${esc(config.CONDOMINIO_PORTAL_CONSTRUTORA)}" target="_blank" rel="noopener">portal</a>).</p>
${avisar}<button class="sec">${icon('swap')} Enviar para a construtora</button></form>`
        : '';
    const body = `<div class="wrap stack">
<a href="/painel/chamados" class="muted">${icon('back')} Chamados</a>
<div><h1>${esc(c.categoria)}</h1>
<p style="margin:6px 0 0"><span class="chip st-${esc(c.status)}">${esc(nomeStatus(c.status))}</span><span class="chip">${c.urgencia === 'alta' ? '<b class="urg">Urgência alta</b>' : `Urgência ${esc(nomeUrgencia(c.urgencia).toLowerCase())}`}</span><span class="chip">${c.area === 'unidade' ? 'Dentro do apartamento' : 'Área comum'}</span><span class="chip">Protocolo ${esc(c.protocolo)}</span></p></div>
${flash(req.query)}
<div class="cdet">
<div class="stack">
<div class="card"><div class="kv">${kv('Morador', morador)}${kv('Apartamento', apto)}${kv('Local', esc(c.local ?? ''))}${kv('Aberto em', `${dataHora(c.criado_em)} <small class="muted">${c.origem === 'painel' ? 'pela equipe' : 'pelo WhatsApp'}</small>`)}${kv('Responsável', resp)}${c.concluido_em ? kv('Concluído em', dataHora(c.concluido_em)) : ''}</div>
${c.descricao ? `<p style="white-space:pre-wrap;margin:14px 0 0">${esc(c.descricao)}</p>` : ''}</div>
${galeria}
<div class="card"><h2 style="margin-top:0">Histórico</h2><ul class="tl">${linha}</ul></div>
</div>
<div class="stack">
<form method="post" action="/painel/chamados/${c.id}/status" class="card"><h2 style="margin-top:0">Situação</h2>
<select name="status">${STATUS.map(([k, n]) => `<option value="${k}" ${k === c.status ? 'selected' : ''}>${n}</option>`).join('')}</select>
<label>Recado para o morador (opcional)</label><textarea name="recado" maxlength="1000" placeholder="Ex.: O técnico do elevador vem amanhã de manhã."></textarea>
${avisar}<button>Salvar</button></form>
${construtora}
<form method="post" action="/painel/chamados/${c.id}/responsavel" class="card"><h2 style="margin-top:0">Responsável</h2>
<select name="usuario"><option value="">— Ninguém da equipe —</option>${equipe.map((u) => `<option value="${u.id}" ${u.id === c.responsavel_id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}</select>
<label>Ou alguém de fora</label><input name="externo" value="${esc(c.responsavel_externo ?? '')}" placeholder="Ex.: Empresa do elevador" maxlength="120">
<div class="row" style="margin-top:10px"><button class="sec">Salvar</button></div></form>
<form method="post" action="/painel/chamados/${c.id}/nota" class="card notaform"><h2 style="margin-top:0">Nota interna</h2>
<textarea name="texto" maxlength="2000" required placeholder="Só a equipe vê."></textarea>
<div class="row" style="margin-top:10px"><button class="sec">Anotar</button></div></form>
</div></div></div>`;
    return render(req, reply, { title: `Chamado ${c.protocolo}`, active: 'chamados', body });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/chamados/:id/status', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const c = await getChamado(int(req.params.id) ?? 0);
    if (!c) return reply.code(404).type('text/plain').send('Chamado não encontrado.');
    const b = req.body ?? {};
    const status = String(b.status ?? '');
    if (!STATUS.some(([k]) => k === status)) return back(reply, voltarChamado(c.id), { erro: 'Escolha a situação.' });
    const r = await mudarStatus(c.id, status, { usuarioId: req.usuario!.id, avisar: b.avisar === '1', recado: String(b.recado ?? '') });
    if (!r.mudou && !r.avisou && !r.erro) return back(reply, voltarChamado(c.id), { ok: 'Nada mudou.' });
    if (r.erro) return back(reply, voltarChamado(c.id), { erro: `${r.mudou ? `Agora: ${nomeStatus(status)}. ` : ''}O morador não foi avisado: ${r.erro}.` });
    return back(reply, voltarChamado(c.id), { ok: `${r.mudou ? `Agora: ${nomeStatus(status)}.` : 'Recado enviado.'}${r.avisou ? ' Morador avisado no WhatsApp.' : ''}` });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/chamados/:id/responsavel', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const c = await getChamado(int(req.params.id) ?? 0);
    if (!c) return reply.code(404).type('text/plain').send('Chamado não encontrado.');
    const uid = int(req.body?.usuario);
    const existe = uid ? await query("SELECT 1 FROM usuarios WHERE id = $1 AND ativo AND papel <> 'agente'", [uid]).then((r) => r.length > 0) : false;
    const mudou = await definirResponsavel(c.id, existe ? uid : null, String(req.body?.externo ?? ''), req.usuario!.id);
    return back(reply, voltarChamado(c.id), { ok: mudou ? 'Responsável salvo.' : 'Nada mudou.' });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/chamados/:id/nota', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const c = await getChamado(int(req.params.id) ?? 0);
    if (!c) return reply.code(404).type('text/plain').send('Chamado não encontrado.');
    const ok = await anotar(c.id, String(req.body?.texto ?? ''), req.usuario!.id);
    return back(reply, voltarChamado(c.id), ok ? { ok: 'Nota salva.' } : { erro: 'Escreva a nota.' });
  });

  app.get<{ Querystring: Record<string, string> }>('/painel/moradores', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const q = String(req.query.q ?? '').trim().slice(0, 80);
    const termo = `%${q}%`;
    const unidades = await query<UnidadeLinha>(
      `SELECT u.id, u.torre, u.numero, u.vaga, u.vaga_pavimento, u.vaga_tipo,
        COALESCE(json_agg(json_build_object('id', l.id, 'nome', COALESCE(l.nome, l.nome_perfil, l.wa_id), 'vinculo', l.vinculo, 'confirmado', l.unidade_confirmada_em IS NOT NULL) ORDER BY l.nome) FILTER (WHERE l.id IS NOT NULL), '[]') AS moradores
       FROM unidades u LEFT JOIN leads l ON l.unidade_id = u.id AND l.bloqueado_em IS NULL
       WHERE $1 = '' OR u.torre || ' ' || u.numero ILIKE $2 OR u.numero ILIKE $2 OR u.vaga ILIKE $2 OR l.nome ILIKE $2 OR l.nome_perfil ILIKE $2 OR l.wa_id LIKE $2
       GROUP BY u.id ORDER BY u.torre, length(u.numero), u.numero`,
      [q, termo],
    );
    const admin = req.usuario!.papel === 'admin';
    const semUnidade = await query<{ id: number; nome: string | null; nome_perfil: string | null; wa_id: string; responsavel_id: number | null }>(
      `SELECT id, nome, nome_perfil, wa_id, responsavel_id FROM leads
       WHERE unidade_id IS NULL AND bloqueado_em IS NULL AND arquivado_em IS NULL AND ($1 OR responsavel_id IS NULL OR responsavel_id = $2)
       ORDER BY ultima_msg_em DESC NULLS LAST, id DESC LIMIT 200`,
      [admin, req.usuario!.id],
    );
    // Cadastros que o morador fez pelo WhatsApp e a equipe ainda não confirmou.
    const aConfirmar = await query<{ id: number; nome: string | null; nome_perfil: string | null; wa_id: string; vinculo: string | null; apto: string; cadastro_em: Date | null }>(
      `SELECT l.id, l.nome, l.nome_perfil, l.wa_id, l.vinculo, u.torre || ' ' || u.numero AS apto,
         (SELECT max(a.criado_em) FROM atividades a WHERE a.lead_id = l.id AND a.tipo = 'unidade') AS cadastro_em
       FROM leads l JOIN unidades u ON u.id = l.unidade_id
       WHERE l.unidade_confirmada_em IS NULL AND l.bloqueado_em IS NULL AND ($1 OR l.responsavel_id IS NULL OR l.responsavel_id = $2)
       ORDER BY l.atualizado_em DESC LIMIT 200`,
      [admin, req.usuario!.id],
    );
    const comMorador = unidades.filter((u) => u.moradores.length).length;
    const morador = (m: UnidadeLinha['moradores'][number]) =>
      `<a href="/painel/conversas?lead=${m.id}">${esc(m.nome)}</a>${m.vinculo ? ` <small class="muted">${esc(nomeVinculo(m.vinculo) ?? '')}</small>` : ''}${m.confirmado ? '' : ' <span class="chip">a confirmar</span>'}`;
    const linhas = unidades
      .map(
        (u) => `<tr><td>${esc(u.torre)}</td><td>${esc(u.numero)}</td><td>${u.moradores.map(morador).join('<br>') || '<span class="muted">—</span>'}</td>
<td>${esc(u.vaga ?? '')}${u.vaga && (u.vaga_pavimento || u.vaga_tipo) ? `<small class="muted so-m">${[u.vaga_pavimento, u.vaga_tipo].filter(Boolean).map((t) => esc(t!)).join(' · ')}</small>` : ''}</td><td>${esc(u.vaga_pavimento ?? '')}</td><td>${esc(u.vaga_tipo ?? '')}</td></tr>`,
      )
      .join('');
    const quem = (l: { nome: string | null; nome_perfil: string | null; wa_id: string }) => l.nome || l.nome_perfil || formatPhone(l.wa_id);
    const confirmar = aConfirmar.length
      ? `<div class="card"><h2 style="margin-top:0">Cadastros para confirmar <span class="chip">${aConfirmar.length}</span></h2>
<p class="muted" style="margin:0 0 10px"><small>O morador informou o apartamento pelo WhatsApp. Confira e confirme. Só quem está confirmado recebe informação sensível, como a senha do Wi-Fi.</small></p>
${aConfirmar
  .map(
    (l) => `<div class="row" style="flex-wrap:wrap;gap:6px;padding:6px 0;border-bottom:1px solid var(--line)">
<a class="grow" style="min-width:160px" href="/painel/conversas?lead=${l.id}">${esc(quem(l))}<br><small class="muted">${esc(formatPhone(l.wa_id))}${l.cadastro_em ? ` · ${esc(hora(l.cadastro_em))}` : ''}</small></a>
<span><b>Apto ${esc(l.apto)}</b>${l.vinculo ? ` <small class="muted">${esc(nomeVinculo(l.vinculo) ?? '')}</small>` : ''}</span>
<form method="post" action="/painel/leads/${l.id}/confirmar"><input type="hidden" name="voltar" value="/painel/moradores"><button class="sm">Confirmar</button></form>
<form method="post" action="/painel/leads/${l.id}/unidade"><input type="hidden" name="unidade" value=""><input type="hidden" name="voltar" value="/painel/moradores"><button class="sec sm" title="Tira a pessoa deste apartamento">Não é deste apto</button></form>
</div>`,
  )
  .join('')}</div>`
      : '';
    const ligar = semUnidade.length
      ? `<div class="card"><h2 style="margin-top:0">Contatos sem apartamento <span class="chip">${semUnidade.length}${semUnidade.length === 200 ? '+' : ''}</span></h2>
<p class="muted" style="margin:0 0 10px"><small>Diga de qual apartamento é cada pessoa. Ex.: A 302.</small></p>
<datalist id="aptos">${unidades.length && !q ? unidades.map((u) => `<option value="${esc(u.torre)} ${esc(u.numero)}">`).join('') : ''}</datalist>
${semUnidade
  .map(
    (l) => `<form method="post" action="/painel/leads/${l.id}/unidade" class="row" style="flex-wrap:wrap;gap:6px;padding:6px 0;border-bottom:1px solid var(--line)">
<a class="grow" style="min-width:160px" href="/painel/conversas?lead=${l.id}">${esc(quem(l))}<br><small class="muted">${esc(formatPhone(l.wa_id))}</small></a>
<input name="unidade" list="aptos" placeholder="Apto" required style="width:110px" aria-label="Apartamento">
<select name="vinculo" style="width:auto" aria-label="Vínculo">${opcoesVinculo(null)}</select>
<input type="hidden" name="voltar" value="/painel/moradores">
<button class="sec sm">Ligar</button></form>`,
  )
  .join('')}</div>`
      : '';
    const importar = admin
      ? `<details class="card"${unidades.length || q ? '' : ' open'}><summary><b>${icon('download')} Importar planilha de vagas</b></summary>
<p class="muted"><small>Excel (.xlsx) ou .csv. A primeira linha tem os títulos: <b>Torre</b>, <b>Apto</b>, <b>Vaga</b>, <b>Pavimento</b>, <b>Tipo</b> e <b>Área</b>.
Se tiver <b>Nome</b>, <b>Telefone</b> e <b>Vínculo</b> (proprietário ou inquilino), a pessoa já fica ligada ao apartamento.
Os apartamentos da planilha são atualizados; nenhum é apagado.</small></p>
<form method="post" action="/painel/moradores/importar" enctype="multipart/form-data" class="row" style="flex-wrap:wrap;gap:8px" data-wait="Importando…">
<input type="file" name="planilha" accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required class="grow">
<button>Importar</button></form>
${unidades.length ? '' : `<form method="post" action="/painel/moradores/gerar" style="margin-top:10px"><button class="sec sm">Criar só a lista de apartamentos, sem vagas</button></form>`}
</details>`
      : '';
    const telefones = admin
      ? `<details class="card" id="importar-telefones"><summary><b>${icon('download')} Importar telefones</b></summary>
<p class="muted"><small>Cole os números, um por linha, com DDD (pode colar o export do bot antigo do jeito que veio). Eles entram na lista de contatos
para receber avisos e aparecem em <b>Contatos sem apartamento</b>. Ninguém recebe mensagem agora, e quem já está na lista não muda.</small></p>
<form method="post" action="/painel/moradores/telefones" class="stack" style="gap:8px" data-wait="Importando…">
<textarea name="telefones" rows="6" required placeholder="(62) 99999-8888&#10;5562988887777"></textarea>
<div class="row" style="justify-content:flex-end"><button>Importar telefones</button></div></form>
</details>`
      : '';
    const body = `<div class="wrap stack">
<div><h1 class="dup">Moradores</h1><p class="muted" style="margin:4px 0 0">Apartamentos, vagas de garagem e quem fala pelo WhatsApp.</p></div>
${flash(req.query)}
${confirmar}
${ligar}
<div class="card">
<form method="get" action="/painel/moradores" class="search" style="margin-bottom:10px">${icon('search')}<input name="q" value="${esc(q)}" placeholder="Buscar por nome, torre, apartamento ou vaga"></form>
${
  unidades.length
    ? `<p class="muted" style="margin:0 0 8px"><small>${unidades.length} apartamento(s) · ${comMorador} com morador no WhatsApp</small></p>
<div style="overflow-x:auto"><table class="tab aptos"><thead><tr><th>Torre</th><th>Apto</th><th>Morador</th><th>Vaga</th><th>Pavimento</th><th>Tipo</th></tr></thead><tbody>${linhas}</tbody></table></div>`
    : q
      ? '<p class="muted">Nada encontrado.</p>'
      : '<p class="muted">Nenhum apartamento cadastrado ainda. A lista de apartamentos e vagas entra pela planilha de vagas.</p>'
}
</div>
${importar}
${telefones}
</div>`;
    return render(req, reply, { title: 'Moradores', active: 'moradores', body });
  });

  app.post('/painel/moradores/importar', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    if (!requireAdmin(req, reply)) return;
    let arquivo: { data: Buffer; nome: string } | undefined;
    try {
      if (req.isMultipart()) {
        for await (const part of req.parts()) {
          if (part.type === 'file') {
            const data = await part.toBuffer();
            if (data.length) arquivo = { data, nome: part.filename ?? '' };
          }
        }
      }
      if (!arquivo) return back(reply, '/painel/moradores', { erro: 'Escolha a planilha (.xlsx ou .csv).' });
      const r = await importarVagas(lerPlanilha(arquivo.data, arquivo.nome), req.usuario!.id);
      const partes = [`${r.unidades} apartamento(s) importado(s)${r.novas ? `, ${r.novas} novo(s)` : ''}`];
      if (r.moradores) partes.push(`${r.moradores} morador(es) ligado(s) ao apartamento`);
      let msg = partes.join(' · ') + '.';
      if (r.ignoradas.length) {
        msg += ` ${r.ignoradas.length} linha(s) com problema: ${r.ignoradas.slice(0, 5).map((x) => `linha ${x.linha}: ${x.motivo}`).join('; ')}${r.ignoradas.length > 5 ? '…' : ''}.`;
      }
      return back(reply, '/painel/moradores', { ok: msg });
    } catch (err) {
      return back(reply, '/painel/moradores', { erro: `Planilha não importada: ${(err as Error).message}` });
    }
  });

  app.post<{ Body: Record<string, string> }>('/painel/moradores/telefones', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    if (!requireAdmin(req, reply)) return;
    const r = await importarTelefones(String(req.body?.telefones ?? '').slice(0, 200_000), req.usuario!.id);
    if (!r.novos && !r.existentes) return back(reply, '/painel/moradores', { erro: 'Nenhum telefone encontrado. Cole um número por linha, com DDD.' });
    let msg = `${r.novos} contato(s) novo(s)${r.existentes ? `, ${r.existentes} já estava(m) na lista` : ''}.`;
    if (r.invalidos.length) msg += ` ${r.invalidos.length} não parece(m) telefone: ${r.invalidos.slice(0, 5).join(', ')}${r.invalidos.length > 5 ? '…' : ''}.`;
    return back(reply, '/painel/moradores', { ok: msg });
  });

  app.post('/painel/moradores/gerar', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    if (!requireAdmin(req, reply)) return;
    const n = await gerarUnidades();
    return back(reply, '/painel/moradores', { ok: `${n} apartamento(s) criado(s). As vagas entram depois pela planilha.` });
  });

  /** Confirma o apartamento que o morador informou no cadastro pelo WhatsApp. */
  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/confirmar', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const id = int(req.params.id);
    const lead = id ? await query<{ id: number; responsavel_id: number | null }>('SELECT id, responsavel_id FROM leads WHERE id = $1', [id]).then((r) => r[0]) : undefined;
    if (!lead || !podeVerLead(lead, req.usuario!)) return reply.code(404).type('text/plain').send('Não encontrado.');
    const voltar = req.body?.voltar === '/painel/moradores' ? '/painel/moradores' : `/painel/conversas?lead=${lead.id}`;
    const ok = await confirmarCadastro(lead.id, req.usuario!.id);
    return back(reply, voltar, ok ? { ok: 'Apartamento confirmado.' } : { erro: 'Nada para confirmar.' });
  });

  /** Liga o contato ao apartamento (pela ficha da conversa ou pela lista de contatos sem apartamento). */
  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/unidade', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const id = int(req.params.id);
    const lead = id ? await query<{ id: number; responsavel_id: number | null }>('SELECT id, responsavel_id FROM leads WHERE id = $1', [id]).then((r) => r[0]) : undefined;
    if (!lead || !podeVerLead(lead, req.usuario!)) return reply.code(404).type('text/plain').send('Não encontrado.');
    const b = req.body ?? {};
    const voltar = b.voltar === '/painel/moradores' ? '/painel/moradores' : `/painel/conversas?lead=${lead.id}`;
    const texto = String(b.unidade ?? '').trim();
    if (!texto) {
      await vincularMorador(lead.id, null, null, req.usuario!.id);
      return back(reply, voltar, { ok: 'Tirado do apartamento.' });
    }
    const u = await unidadePorTexto(texto);
    if (!u) return back(reply, voltar, { erro: `Apartamento "${texto.slice(0, 30)}" não encontrado. Escreva a torre e o número, ex.: A 302.` });
    await vincularMorador(lead.id, u.id, String(b.vinculo ?? 'morador'), req.usuario!.id);
    return back(reply, voltar, { ok: `Ligado ao apartamento ${u.torre} ${u.numero}.` });
  });
}
