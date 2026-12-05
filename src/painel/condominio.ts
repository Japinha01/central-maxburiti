import type { FastifyInstance } from 'fastify';
import { query } from '../db.js';
import { condominio } from '../perfil.js';
import { formatPhone } from '../crm/leads.js';
import { render } from './common.js';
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
  moradores: { id: number; nome: string }[];
}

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
        COALESCE(json_agg(json_build_object('id', l.id, 'nome', COALESCE(l.nome, l.nome_perfil, l.wa_id)) ORDER BY l.nome) FILTER (WHERE l.id IS NOT NULL), '[]') AS moradores
       FROM unidades u LEFT JOIN leads l ON l.unidade_id = u.id AND l.bloqueado_em IS NULL
       WHERE $1 = '' OR u.torre || ' ' || u.numero ILIKE $2 OR u.numero ILIKE $2 OR u.vaga ILIKE $2 OR l.nome ILIKE $2 OR l.nome_perfil ILIKE $2 OR l.wa_id LIKE $2
       GROUP BY u.id ORDER BY u.torre, length(u.numero), u.numero`,
      [q, termo],
    );
    const [semUnidade] = await query<{ n: number }>('SELECT count(*)::int AS n FROM leads WHERE unidade_id IS NULL AND bloqueado_em IS NULL AND arquivado_em IS NULL');
    const comMorador = unidades.filter((u) => u.moradores.length).length;
    const linhas = unidades
      .map(
        (u) => `<tr><td>${esc(u.torre)}</td><td>${esc(u.numero)}</td><td>${u.moradores.map((m) => `<a href="/painel/conversas?lead=${m.id}">${esc(m.nome)}</a>`).join(', ') || '<span class="muted">—</span>'}</td>
<td>${esc(u.vaga ?? '')}</td><td>${esc(u.vaga_pavimento ?? '')}</td><td>${esc(u.vaga_tipo ?? '')}</td></tr>`,
      )
      .join('');
    const body = `<div class="wrap stack">
<div><h1>Moradores</h1><p class="muted" style="margin:4px 0 0">Unidades, vagas de garagem e quem fala pelo WhatsApp.</p></div>
${flash(req.query)}
<div class="card">
<form method="get" action="/painel/moradores" class="search" style="margin-bottom:10px">${icon('search')}<input name="q" value="${esc(q)}" placeholder="Buscar por nome, torre, apartamento ou vaga"></form>
${
  unidades.length
    ? `<p class="muted" style="margin:0 0 8px"><small>${unidades.length} unidade(s) · ${comMorador} com morador no WhatsApp${semUnidade?.n ? ` · ${semUnidade.n} contato(s) ainda sem unidade` : ''}</small></p>
<div style="overflow-x:auto"><table class="tab"><thead><tr><th>Torre</th><th>Apto</th><th>Morador</th><th>Vaga</th><th>Pavimento</th><th>Tipo</th></tr></thead><tbody>${linhas}</tbody></table></div>`
    : q
      ? '<p class="muted">Nada encontrado.</p>'
      : '<p class="muted">Nenhuma unidade cadastrada ainda. A lista de apartamentos e vagas entra aqui pela planilha de vagas.</p>'
}
</div>
</div>`;
    return render(req, reply, { title: 'Moradores', active: 'moradores', body });
  });
}
