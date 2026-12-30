import type { FastifyInstance } from 'fastify';
import { condominio, marca, termo } from '../perfil.js';
import { one, query } from '../db.js';
import { displayName, type Lead } from '../crm/leads.js';
import { cancelarTransmissao, contarPublico, criarTransmissao, descreverPublico, resumoEnvios, setOptout, type FiltroPublico, type Transmissao } from '../crm/transmissoes.js';
import { VINCULOS } from '../crm/unidades.js';
import { createTemplate, custoTemplate, listTemplates, listTemplatesTodos, reais } from '../whatsapp/client.js';
import { back, render, requireAdmin } from './common.js';
import { dataHora, esc, flash, icon } from './ui.js';

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const filtroDe = (b: Record<string, unknown>): FiltroPublico => ({
  projeto: num(b.projeto),
  etapa: num(b.etapa),
  etiqueta: String(b.etiqueta ?? '').trim() || null,
  dias: num(b.dias),
  torre: /^[A-Za-z0-9]{1,3}$/.test(String(b.torre ?? '')) ? String(b.torre).toUpperCase() : null,
  vinculo: VINCULOS.some(([k]) => k === b.vinculo) ? String(b.vinculo) : null,
  cadastro: b.cadastro === 'com' || b.cadastro === 'confirmado' || b.cadastro === 'sem' ? b.cadastro : null,
});
const CAMPOS_FILTRO = ['projeto', 'etapa', 'etiqueta', 'dias', 'torre', 'vinculo', 'cadastro'] as const;

const STATUS_TPL: Record<string, [string, string]> = {
  APPROVED: ['Aprovado', 'ok'],
  PENDING: ['Em análise', 'bot'],
  REJECTED: ['Recusado', 'bloq'],
  PAUSED: ['Pausado', 'bloq'],
  DISABLED: ['Desativado', 'bloq'],
};
const CAT: Record<string, string> = { MARKETING: 'Marketing', UTILITY: 'Utilidade', AUTHENTICATION: 'Autenticação' };

export async function transmissoesRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- transmissões
  app.get<{ Querystring: Record<string, string> }>('/painel/transmissoes', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const [tpls, projetos, etapas, etiquetas, lista, torres] = await Promise.all([
      listTemplates(),
      query<{ id: number; nome: string }>('SELECT id, nome FROM projetos WHERE NOT arquivado ORDER BY ordem, id'),
      query<{ id: number; nome: string; projeto_id: number }>("SELECT id, nome, projeto_id FROM etapas ORDER BY projeto_id, ordem, id"),
      query<{ t: string }>('SELECT DISTINCT unnest(etiquetas) AS t FROM leads ORDER BY 1'),
      query<Transmissao & { total: number; enviados: number; falhas: number }>(
        `SELECT t.*, count(e.id)::int AS total, count(e.id) FILTER (WHERE e.status = 'enviado')::int AS enviados, count(e.id) FILTER (WHERE e.status = 'falhou')::int AS falhas
         FROM transmissoes t LEFT JOIN transmissao_envios e ON e.transmissao_id = t.id GROUP BY t.id ORDER BY t.id DESC LIMIT 50`,
      ),
      condominio ? query<{ torre: string }>('SELECT DISTINCT torre FROM unidades ORDER BY torre') : Promise.resolve([]),
    ]);
    const f = filtroDe(req.query);
    const publico = await contarPublico(f);
    const sel = (name: string, opts: [string | number, string][], atual: unknown, vazio: string) =>
      `<select name="${name}"><option value="">${vazio}</option>${opts.map(([v, n]) => `<option value="${esc(v)}" ${String(v) === String(atual ?? '') ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
    const etapaOpts: [number, string][] = etapas.filter((e) => !f.projeto || e.projeto_id === f.projeto).map((e) => [e.id, `${projetos.find((p) => p.id === e.projeto_id)?.nome ?? ''} · ${e.nome}`]);
    const filtros = `
<div class="row" style="flex-wrap:wrap">
  ${condominio ? '' : sel('projeto', projetos.map((p) => [p.id, p.nome]), f.projeto, 'Todos os projetos')}
  ${condominio ? '' : sel('etapa', etapaOpts, f.etapa, 'Todas as etapas')}
  ${condominio ? sel('torre', torres.map((t) => [t.torre, `Torre ${t.torre}`]), f.torre, 'Todas as torres') : ''}
  ${condominio ? sel('vinculo', VINCULOS.filter(([k]) => k !== 'outro').map(([k, n]) => [k, n === 'Morador' ? 'Morador (outro)' : n]), f.vinculo, 'Proprietário ou inquilino') : ''}
  ${condominio ? sel('cadastro', [['com', 'Com apartamento'], ['confirmado', 'Com apartamento confirmado'], ['sem', 'Sem apartamento']], f.cadastro, 'Com ou sem apartamento') : ''}
  ${condominio ? '' : sel('etiqueta', etiquetas.map((e) => [e.t, `#${e.t}`]), f.etiqueta, 'Qualquer etiqueta')}
  ${sel('dias', [[1, 'Falou nas últimas 24h'], [7, 'Falou nos últimos 7 dias'], [30, 'Falou nos últimos 30 dias'], [90, 'Falou nos últimos 90 dias']], f.dias, 'Qualquer data')}
</div>`;
    const status = (t: Transmissao) =>
      t.status === 'enviando' ? '<span class="chip bot">Enviando</span>' : t.status === 'cancelada' ? '<span class="chip bloq">Cancelada</span>' : '<span class="chip ok">Concluída</span>';
    const body = `<div class="wrap stack">
<div class="row cab"><div class="grow"><h1 class="dup">${termo.Transmissoes}</h1><p class="muted" style="margin:4px 0 0">${condominio ? 'Mande um aviso (mensagem aprovada pela Meta) para os moradores de uma vez.' : 'Envie um template aprovado para vários contatos de uma vez.'} Cada pessoa recebe no privado, como uma conversa normal, e a resposta cai na caixa de entrada.</p></div>
${flash(req.query)}
${condominio ? '<a class="btn sec sm" href="/painel/templates">Mensagens aprovadas</a>' : ''}</div>
<div class="card"><h2>${icon(condominio ? 'megaphone' : 'rocket')} ${condominio ? 'Novo aviso' : 'Nova transmissão'}</h2>
${
  tpls.length
    ? `<form method="get" action="/painel/transmissoes" id="tx-filtro">
  <label>Quem recebe</label>${filtros}
  <p style="margin:8px 0 0"><b>${publico.total}</b> ${condominio ? 'morador(es)' : 'contato(s)'} ${publico.sairam ? `<small class="muted">· ${publico.sairam} pediram para sair e ficam de fora</small>` : ''} <button class="ghost sm">Atualizar</button></p>
  ${condominio ? '<p class="muted" style="margin:4px 0 0"><small>Recebe quem está na lista de contatos, mesmo sem ter escrito para este número. Faltou alguém? Importe os telefones em <a href="/painel/moradores#importar-telefones">Moradores</a>.</small></p>' : ''}
</form>
<form method="post" action="/painel/transmissoes" class="tplform" data-nome="{nome}" style="margin-top:14px">
  ${CAMPOS_FILTRO.map((k) => `<input type="hidden" name="${k}" value="${esc(String((f as any)[k] ?? ''))}">`).join('')}
  <label>Nome ${condominio ? 'do aviso' : 'da transmissão'}<input name="nome" required maxlength="80" placeholder="${condominio ? 'Ex.: Manutenção da piscina - dezembro' : 'Ex.: Novidade do Guilda - dezembro'}"></label>
  <label>Template</label>
  <select name="template" required><option value="">Escolha um template aprovado…</option>${tpls
    .map((t) => `<option value="${esc(t.name)}|${esc(t.language)}" data-body="${esc(t.body)}" data-vars="${t.vars}" data-custo="${custoTemplate(t.category)}">${esc(t.name)} · ${CAT[t.category] ?? t.category} · ${reais(custoTemplate(t.category))} cada · ${reais(custoTemplate(t.category) * publico.total)} no total</option>`)
    .join('')}</select>
  <small class="muted">Use <b>{nome}</b> numa variável para colocar o primeiro nome de cada contato. Utilidade custa ${reais(custoTemplate('UTILITY'))} por mensagem; marketing, ${reais(custoTemplate('MARKETING'))}.</small>
  <div class="tplvars"></div><div class="tplprev" hidden></div>
  <div class="row" style="justify-content:flex-end"><button ${publico.total ? '' : 'disabled'} data-confirm="Enviar para ${publico.total} contato(s)? Não dá para desfazer as mensagens já enviadas.">${icon('send')}Enviar para ${publico.total}</button></div>
</form>
<p class="muted" style="margin:10px 0 0"><small>A Meta limita quantas pessoas novas a conta pode alcançar por dia, e marketing para quem não pediu derruba a qualidade do número. Quem responder SAIR não recebe ${condominio ? 'os próximos avisos' : 'as próximas transmissões'}.</small></p>`
    : `<p class="muted">Nenhum template aprovado ainda. <a href="/painel/templates">Ver templates</a></p>`
}
</div>
<div class="card"><h2>Enviadas</h2>${
      lista.length
        ? `<div class="list-simple">${lista
            .map(
              (t) =>
                `<a href="/painel/transmissoes/${t.id}"><span class="grow"><b>${esc(t.nome)}</b><br><small class="muted">${esc(t.template)} · ${dataHora(t.criado_em)}</small></span><small>${t.enviados}/${t.total}${t.falhas ? ` · ${t.falhas} falha(s)` : ''}</small>${status(t)}</a>`,
            )
            .join('')}</div>`
        : `<p class="muted">Nenhum${condominio ? ' aviso' : 'a transmissão'} ainda.</p>`
    }</div>
</div>`;
    return render(req, reply, { title: termo.Transmissoes, active: 'transmissoes', body });
  });

  app.post<{ Body: Record<string, string> }>('/painel/transmissoes', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const b = req.body ?? {};
    const f = filtroDe(b);
    const volta = `/painel/transmissoes?${new URLSearchParams(Object.entries(f).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))}`;
    const nome = String(b.nome ?? '').trim().slice(0, 80);
    const [tplNome, idioma] = String(b.template ?? '').split('|');
    const tpl = (await listTemplates()).find((t) => t.name === tplNome && t.language === idioma);
    if (!nome) return back(reply, volta, { erro: 'Dê um nome para a transmissão.' });
    if (!tpl) return back(reply, volta, { erro: 'Escolha um template aprovado.' });
    const params: string[] = [];
    for (let i = 1; i <= tpl.vars; i++) {
      const v = String(b[`p${i}`] ?? '').trim();
      if (!v) return back(reply, volta, { erro: `Preencha a variável {{${i}}}.` });
      params.push(v.slice(0, 500));
    }
    const r = await criarTransmissao({ nome, template: tpl.name, idioma: tpl.language, corpo: tpl.body, params, filtro: f }, req.usuario!.id);
    if (!r.total) return back(reply, volta, { erro: 'Nenhum contato com esses filtros.' });
    return back(reply, `/painel/transmissoes/${r.id}`, { ok: `Enviando para ${r.total} contato(s).` });
  });

  app.get<{ Params: { id: string }; Querystring: Record<string, string> }>('/painel/transmissoes/:id', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const t = await one<Transmissao & { autor: string | null }>('SELECT t.*, u.nome AS autor FROM transmissoes t LEFT JOIN usuarios u ON u.id = t.criado_por WHERE t.id = $1', [num(req.params.id)]);
    if (!t) return reply.code(404).send('Transmissão não encontrada');
    const r = await resumoEnvios(t.id);
    const envios = await query<Lead & { e_status: string; e_erro: string | null; m_status: string | null; e_em: Date | null; respondeu: boolean }>(
      `SELECT l.*, e.status AS e_status, e.erro AS e_erro, e.enviado_em AS e_em, m.status AS m_status,
        EXISTS (SELECT 1 FROM mensagens x WHERE x.lead_id = l.id AND x.direcao = 'entrada' AND x.id > m.id) AS respondeu
       FROM transmissao_envios e JOIN leads l ON l.id = e.lead_id LEFT JOIN mensagens m ON m.wa_message_id = e.wa_message_id
       WHERE e.transmissao_id = $1 ORDER BY e.id LIMIT 1000`,
      [t.id],
    );
    const situacao = (e: (typeof envios)[number]) => {
      if (e.e_status === 'pendente') return '<span class="chip">Na fila</span>';
      if (e.e_status === 'pulado') return `<span class="chip" title="${esc(e.e_erro ?? '')}">Pulado</span>`;
      if (e.e_status === 'falhou' || e.m_status === 'failed') return `<span class="chip bloq" title="${esc(e.e_erro ?? '')}">Falhou</span>`;
      if (e.respondeu) return '<span class="chip ok">Respondeu</span>';
      if (e.m_status === 'read') return '<span class="chip ok">Lida</span>';
      if (e.m_status === 'delivered') return '<span class="chip">Entregue</span>';
      return '<span class="chip">Enviada</span>';
    };
    const stat = (k: string, v: number) => `<div class="card stat"><div class="k">${k}</div><div class="v">${v}</div></div>`;
    const body = `<div class="wrap stack">
<div class="row"><div class="grow"><h1>${esc(t.nome)}</h1><p class="muted" style="margin:4px 0 0">${condominio ? `Para: ${esc(descreverPublico(t.filtro ?? {}))} · ` : ''}Template ${esc(t.template)} · ${dataHora(t.criado_em)}${t.autor ? ` · por ${esc(t.autor)}` : ''}</p></div>
${t.status === 'enviando' ? `<form method="post" action="/painel/transmissoes/${t.id}/cancelar"><button class="danger sm" data-confirm="Parar ${condominio ? 'o aviso' : 'a transmissão'}? Quem já recebeu não tem como desfazer.">${icon('pause')}Parar</button></form>` : ''}</div>
${flash(req.query)}
${t.corpo ? `<div class="card"><div class="tplprev" style="align-self:flex-start">${esc(t.corpo.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n) => t.params[Number(n) - 1] ?? m))}</div></div>` : ''}
<div class="stats">${stat('Contatos', r.total)}${stat('Na fila', r.pendente)}${stat('Entregues', r.entregue)}${stat('Lidas', r.lido)}${stat('Responderam', r.respondeu)}${stat('Falhas', r.falhou)}</div>
<div class="card"><h2>Contatos</h2><div class="list-simple">${envios
      .map((e) => `<a href="/painel/conversas?lead=${e.id}"><span class="grow"><b>${esc(displayName(e))}</b><br><small class="muted">${e.e_erro && e.e_status !== 'enviado' ? esc(e.e_erro) : e.e_em ? dataHora(e.e_em) : ''}</small></span>${situacao(e)}</a>`)
      .join('')}</div></div>
</div>${t.status === 'enviando' ? '<script>setTimeout(()=>location.reload(),5000)</script>' : ''}`;
    return render(req, reply, { title: t.nome, active: 'transmissoes', body, back: '/painel/transmissoes' });
  });

  app.post<{ Params: { id: string } }>('/painel/transmissoes/:id/cancelar', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const id = num(req.params.id);
    if (id) await cancelarTransmissao(id);
    return back(reply, `/painel/transmissoes/${id}`, { ok: 'Transmissão parada.' });
  });

  // Ficha: tirar/voltar o contato das transmissões.
  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/leads/:id/optout', async (req, reply) => {
    const id = num(req.params.id);
    if (!id) return reply.code(404).send('Lead não encontrado');
    await setOptout(id, req.body?.sair === '1', req.usuario!.id);
    return back(reply, `/painel/conversas?lead=${id}`, { ok: req.body?.sair === '1' ? 'Contato fora das transmissões.' : 'Contato volta a receber transmissões.' });
  });

  // ---------------------------------------------------------------- templates
  app.get<{ Querystring: Record<string, string> }>('/painel/templates', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const tpls = await listTemplatesTodos();
    const body = `<div class="wrap stack">
<div><h1 class="dup">${condominio ? "Mensagens aprovadas" : "Templates"}</h1><p class="muted" style="margin:4px 0 0">Mensagens prontas aprovadas pela Meta. São as únicas que dá para mandar para quem não escreveu nas últimas 24h e as únicas que vão em ${termo.transmissoes === "avisos" ? "aviso" : "transmissão"}.</p></div>
${flash(req.query)}
<div class="card"><h2>${icon('plus')} Novo template</h2>
<form method="post" action="/painel/templates" class="stack" style="gap:10px">
  <div class="row" style="flex-wrap:wrap">
    <div class="grow"><label>Nome</label><input name="nome" required pattern="[a-z0-9_]{1,512}" placeholder="retorno_orcamento" title="Letras minúsculas, números e _"></div>
    <div><label>Tipo</label><select name="categoria"><option value="UTILITY">Utilidade (sobre algo que a pessoa pediu)</option><option value="MARKETING">Marketing (oferta, novidade, primeiro contato)</option></select></div>
    <div><label>Idioma</label><select name="idioma"><option value="pt_BR">Português (BR)</option><option value="en_US">Inglês (EUA)</option><option value="es">Espanhol</option></select></div>
  </div>
  <div><label>Texto</label><textarea name="corpo" required maxlength="1024" rows="4" placeholder="Oi, {{1}}! Sua proposta do {{2}} está pronta. Posso te enviar os detalhes por aqui?"></textarea>
  <small class="muted">Use {{1}}, {{2}}… para as partes que mudam (ex.: {{1}} = nome). A Meta não aceita variável no começo nem no fim do texto.</small></div>
  <div><label>Exemplo de cada variável, separados por ponto e vírgula</label><input name="exemplos" placeholder="Maria; Guilda"></div>
  <div><label>Rodapé (opcional)</label><input name="rodape" maxlength="60" placeholder="${esc(condominio ? marca.sub : 'JapaX Softwares')}"></div>
  <div class="row" style="justify-content:flex-end"><button>${icon('send')}Mandar para aprovação</button></div>
</form></div>
<div class="card"><h2>Na conta</h2>${
      tpls.length
        ? `<div class="list-simple">${tpls
            .map((t) => {
              const [n, c] = STATUS_TPL[t.status] ?? [t.status, ''];
              return `<a><span class="grow"><b>${esc(t.name)}</b> <small class="muted">${esc(t.language)} · ${CAT[t.category] ?? esc(t.category)}${t.midia ? ' · com mídia (o painel ainda não envia)' : ''}</small><br><small class="muted">${esc(t.body)}</small>${t.motivo ? `<br><small style="color:var(--danger)">Motivo: ${esc(t.motivo)}</small>` : ''}</span><span class="chip ${c}">${esc(n)}</span></a>`;
            })
            .join('')}</div>`
        : '<p class="muted">Nenhum template encontrado (ou falta WA_WABA_ID no servidor).</p>'
    }<p class="muted" style="margin:10px 0 0"><small>A lista atualiza a cada 5 minutos. A análise da Meta costuma levar de minutos a algumas horas.</small></p></div>
</div>`;
    return render(req, reply, { title: condominio ? 'Mensagens aprovadas' : 'Templates', active: condominio ? 'transmissoes' : 'templates', body, back: condominio ? '/painel/transmissoes' : undefined });
  });

  app.post<{ Body: Record<string, string> }>('/painel/templates', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const b = req.body ?? {};
    const nome = String(b.nome ?? '').trim().toLowerCase();
    const corpo = String(b.corpo ?? '').trim();
    const categoria = b.categoria === 'MARKETING' ? 'MARKETING' : 'UTILITY';
    const idioma = ['pt_BR', 'en_US', 'es'].includes(b.idioma) ? b.idioma : 'pt_BR';
    if (!/^[a-z0-9_]{1,512}$/.test(nome)) return back(reply, '/painel/templates', { erro: 'Nome: só letras minúsculas, números e _.' });
    if (!corpo) return back(reply, '/painel/templates', { erro: 'Escreva o texto do template.' });
    const nums = [...corpo.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]));
    const vars = nums.length ? Math.max(...nums) : 0;
    const exemplos = String(b.exemplos ?? '').split(';').map((s) => s.trim()).filter(Boolean);
    if (exemplos.length < vars) return back(reply, '/painel/templates', { erro: `Dê um exemplo para cada variável (${vars}), separados por ponto e vírgula.` });
    try {
      await createTemplate({ nome, categoria, idioma, corpo, rodape: String(b.rodape ?? '').trim() || undefined, exemplos: exemplos.slice(0, vars) });
    } catch (err) {
      return back(reply, '/painel/templates', { erro: `A Meta recusou: ${(err as Error).message}` });
    }
    return back(reply, '/painel/templates', { ok: `Template ${nome} mandado para aprovação.` });
  });
}
