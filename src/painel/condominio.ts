import type { FastifyInstance } from 'fastify';
import { query } from '../db.js';
import { condominio } from '../perfil.js';
import { formatPhone } from '../crm/leads.js';
import { back, int, render, requireAdmin } from './common.js';
import { lerPlanilha } from '../crm/planilha.js';
import { gerarUnidades, importarVagas, nomeVinculo, unidadePorTexto, vincularMorador, VINCULOS } from '../crm/unidades.js';
import { podeVerLead } from './routes.js';
import { esc, flash, hora, icon } from './ui.js';

/** Telas próprias do modo condomínio: Chamados e Moradores. No CRM de vendas, voltam para o Início. */

export const STATUS_CHAMADO: [string, string][] = [
  ['aberto', 'Aberto'],
  ['andamento', 'Em andamento'],
  ['construtora', 'Com a construtora'],
  ['concluido', 'Concluído'],
];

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
  moradores: { id: number; nome: string; vinculo: string | null }[];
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
    const card = (c: ChamadoCard) => {
      const tag = c.lead_id ? 'a' : 'div';
      const href = c.lead_id ? ` href="/painel/conversas?lead=${c.lead_id}"` : '';
      return `<${tag} class="cc ${c.urgencia === 'alta' ? 'alta' : ''}"${href}><div class="row"><b class="grow">${esc(c.categoria)}</b><small class="muted">${hora(c.criado_em)}</small></div>
<small class="muted">${[c.local, c.unidade && `Apto ${c.unidade}`, quem(c)].filter(Boolean).map(esc).join(' · ')}</small>
<div><small class="muted">Protocolo ${esc(c.protocolo)}</small></div></${tag}>`;
    };
    const quadro = `<div class="cham">${STATUS_CHAMADO.map(([k, nome]) => {
      const lista = chamados.filter((c) => c.status === k);
      return `<section class="ccol"><h3><span>${nome}</span><span class="chip">${lista.length}</span></h3>${lista.map(card).join('') || '<small class="muted">Nenhum.</small>'}</section>`;
    }).join('')}</div>`;
    const body = `<div class="wrap stack">
<div><h1>Chamados</h1><p class="muted" style="margin:4px 0 0">Pedidos de manutenção dos moradores, do aberto ao concluído.</p></div>
${flash(req.query)}
${chamados.length ? '' : `<div class="card">${icon('info')} Nenhum chamado ainda. Os chamados abertos pelo formulário do WhatsApp aparecem aqui.</div>`}
${quadro}
</div>`;
    return render(req, reply, { title: 'Chamados', active: 'chamados', body });
  });

  app.get<{ Querystring: Record<string, string> }>('/painel/moradores', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    const q = String(req.query.q ?? '').trim().slice(0, 80);
    const termo = `%${q}%`;
    const unidades = await query<UnidadeLinha>(
      `SELECT u.id, u.torre, u.numero, u.vaga, u.vaga_pavimento, u.vaga_tipo,
        COALESCE(json_agg(json_build_object('id', l.id, 'nome', COALESCE(l.nome, l.nome_perfil, l.wa_id), 'vinculo', l.vinculo) ORDER BY l.nome) FILTER (WHERE l.id IS NOT NULL), '[]') AS moradores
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
    const comMorador = unidades.filter((u) => u.moradores.length).length;
    const morador = (m: UnidadeLinha['moradores'][number]) =>
      `<a href="/painel/conversas?lead=${m.id}">${esc(m.nome)}</a>${m.vinculo ? ` <small class="muted">${esc(nomeVinculo(m.vinculo) ?? '')}</small>` : ''}`;
    const linhas = unidades
      .map(
        (u) => `<tr><td>${esc(u.torre)}</td><td>${esc(u.numero)}</td><td>${u.moradores.map(morador).join('<br>') || '<span class="muted">—</span>'}</td>
<td>${esc(u.vaga ?? '')}</td><td>${esc(u.vaga_pavimento ?? '')}</td><td>${esc(u.vaga_tipo ?? '')}</td></tr>`,
      )
      .join('');
    const quem = (l: (typeof semUnidade)[number]) => l.nome || l.nome_perfil || formatPhone(l.wa_id);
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
    const body = `<div class="wrap stack">
<div><h1>Moradores</h1><p class="muted" style="margin:4px 0 0">Apartamentos, vagas de garagem e quem fala pelo WhatsApp.</p></div>
${flash(req.query)}
${ligar}
<div class="card">
<form method="get" action="/painel/moradores" class="search" style="margin-bottom:10px">${icon('search')}<input name="q" value="${esc(q)}" placeholder="Buscar por nome, torre, apartamento ou vaga"></form>
${
  unidades.length
    ? `<p class="muted" style="margin:0 0 8px"><small>${unidades.length} apartamento(s) · ${comMorador} com morador no WhatsApp</small></p>
<div style="overflow-x:auto"><table class="tab"><thead><tr><th>Torre</th><th>Apto</th><th>Morador</th><th>Vaga</th><th>Pavimento</th><th>Tipo</th></tr></thead><tbody>${linhas}</tbody></table></div>`
    : q
      ? '<p class="muted">Nada encontrado.</p>'
      : '<p class="muted">Nenhum apartamento cadastrado ainda. A lista de apartamentos e vagas entra pela planilha de vagas.</p>'
}
</div>
${importar}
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

  app.post('/painel/moradores/gerar', async (req, reply) => {
    if (!condominio) return reply.redirect('/painel/inicio', 303);
    if (!requireAdmin(req, reply)) return;
    const n = await gerarUnidades();
    return back(reply, '/painel/moradores', { ok: `${n} apartamento(s) criado(s). As vagas entram depois pela planilha.` });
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
