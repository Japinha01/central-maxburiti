import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { condominio, marca } from '../perfil.js';
import { one, query, tx } from '../db.js';
import { typebotEditavel } from '../crm/fluxo.js';
import { whatsappEnabled } from '../whatsapp/client.js';
import { emailEnabled } from '../crm/email.js';
import { agenteConfigurado, getAgente } from '../crm/agente.js';
import { notificar, TIPOS, vapid } from '../crm/push.js';
import { dropOtherSessions, hashPassword, validarSenha, verifyPassword } from './auth.js';
import { back, int, pgErr, render, requireAdmin } from './common.js';
import { avatar, dataHora, esc, flash, icon, plogo, type ProjetoNav } from './ui.js';

interface Projeto extends ProjetoNav {
  arquivado: boolean;
  conhecimento: string | null;
  leads: number;
}
interface Etapa {
  id: number;
  projeto_id: number;
  nome: string;
  tipo: string;
  leads: number;
}

const cor = (v: unknown) => (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : '#6d4cff');
const tipoProjeto = (v: unknown) => (v === 'equipe' ? 'equipe' : 'produto');
const tipoProjetoSel = (t: string) =>
  `<select name="tipo_projeto" title="Tipo" style="width:auto">${[
    ['produto', 'Projeto (produto)'],
    ['equipe', 'Funil da equipe'],
  ]
    .map(([v, n]) => `<option value="${v}" ${v === t ? 'selected' : ''}>${n}</option>`)
    .join('')}</select>`;
const tipo = (v: unknown) => (v === 'ganho' || v === 'perdido' ? v : 'aberta');
const LOGO_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const ETAPAS_PADRAO: [string, string][] = [
  ['Novo', 'aberta'],
  ['Em conversa', 'aberta'],
  ['Proposta enviada', 'aberta'],
  ['Negociação', 'aberta'],
  ['Fechado', 'ganho'],
  ['Perdido', 'perdido'],
];

export async function configuracoesRoutes(app: FastifyInstance) {
  const URL_BASE = '/painel/configuracoes';
  const aba = (a: string) => `${URL_BASE}?aba=${a}`;

  app.get<{ Querystring: Record<string, string> }>(URL_BASE, async (req, reply) => {
    const me = req.usuario!;
    const admin = me.papel === 'admin';
    const abas: [string, string, string][] = condominio
      ? // Modo condomínio: Equipe tem item próprio no menu; sem projetos/funil.
        admin
        ? [
            ['usuarios', 'users', 'Equipe'],
            ['conta', 'user', 'Minha conta'],
            ['integracoes', 'plug', 'Integrações'],
            ['app', 'phone', 'App'],
          ]
        : [
            ['conta', 'user', 'Minha conta'],
            ['app', 'phone', 'App'],
          ]
      : admin
      ? [
          ['projetos', 'folder', 'Projetos e etapas'],
          ['usuarios', 'users', 'Equipe'],
          ['conta', 'user', 'Minha conta'],
          ['integracoes', 'plug', 'Integrações'],
          ['app', 'phone', 'App'],
        ]
      : [
          ['conta', 'user', 'Minha conta'],
          ['app', 'phone', 'App'],
        ];
    const atual = abas.some(([k]) => k === req.query.aba) ? req.query.aba : condominio ? 'conta' : abas[0][0];
    const equipe = condominio && atual === 'usuarios';
    const tabs = equipe ? '' : `<nav class="tabs">${abas.filter(([k]) => !condominio || k !== 'usuarios').map(([k, ic, t]) => `<a class="${k === atual ? 'on' : ''}" href="${aba(k)}">${icon(ic)}${t}</a>`).join('')}</nav>`;
    let conteudo = '';

    if (atual === 'projetos') {
      const projetos = await query<Projeto>(
        `SELECT p.id, p.nome, p.cor, p.tipo, p.logo_versao, p.logo IS NOT NULL AS tem_logo, p.arquivado, p.conhecimento,
          (SELECT count(*)::int FROM leads l WHERE l.projeto_id = p.id) AS leads FROM projetos p ORDER BY p.arquivado, p.ordem, p.id`,
      );
      const imagens = await query<{ id: number; projeto_id: number; legenda: string }>('SELECT id, projeto_id, legenda FROM projeto_imagens ORDER BY ordem, id');
      const etapas = await query<Etapa>('SELECT e.*, (SELECT count(*)::int FROM leads l WHERE l.etapa_id = e.id) AS leads FROM etapas e ORDER BY projeto_id, ordem, id');
      const tipoSel = (t: string) =>
        `<select name="tipo">${[
          ['aberta', 'Em andamento'],
          ['ganho', 'Fechado (ganho)'],
          ['perdido', 'Perdido'],
        ]
          .map(([v, l]) => `<option value="${v}" ${t === v ? 'selected' : ''}>${l}</option>`)
          .join('')}</select>`;
      const bloco = (p: Projeto) => {
        const es = etapas.filter((e) => e.projeto_id === p.id);
        return `<div class="card" ${p.arquivado ? 'style="opacity:.7"' : ''}>
<div class="prow">
  <form method="post" action="/painel/projetos/${p.id}/logo" enctype="multipart/form-data" style="text-align:center;width:84px;flex:none">
    ${plogo(p, 'lg')}
    <label class="btn sec sm attach" style="margin-top:8px;position:relative;overflow:hidden">Trocar<input type="file" name="logo" accept="image/png,image/jpeg,image/webp,image/gif" onchange="this.form.submit()" style="position:absolute;inset:0;opacity:0;cursor:pointer"></label>
    ${p.tem_logo ? `<button class="ghost sm" name="remover" value="1" style="margin-top:4px">Remover</button>` : ''}
  </form>
  <div class="grow">
    <form method="post" action="/painel/projetos/${p.id}" class="row">
      <input type="color" name="cor" value="${esc(p.cor)}" title="Cor">
      <input name="nome" value="${esc(p.nome)}" class="grow" style="width:auto" required>
      ${tipoProjetoSel(p.tipo)}
      <button class="sm">Salvar</button>
      <button class="sec sm" name="acao" value="${p.arquivado ? 'desarquivar' : 'arquivar'}">${p.arquivado ? 'Reativar' : 'Arquivar'}</button>
      ${!p.leads ? `<button class="danger sm" name="acao" value="excluir" data-confirm="Excluir o projeto ${esc(p.nome)}?">${icon('trash')}</button>` : ''}
    </form>
    <div class="muted" style="margin-top:6px"><small>${p.leads} lead(s)${p.arquivado ? ' · arquivado' : ` · <a href="/painel/projetos/${p.id}">abrir funil</a>`}</small></div>
    <div class="stages">
    ${es
      .map(
        (e, i) => `<form method="post" action="/painel/etapas/${e.id}" class="stage">
      <input name="nome" value="${esc(e.nome)}" required>${tipoSel(e.tipo)}<span class="chip" title="leads">${e.leads}</span>
      <button class="sm">Salvar</button>
      <button class="ghost sm icon" name="acao" value="subir" ${i === 0 ? 'disabled' : ''} title="Subir">${icon('up')}</button>
      <button class="ghost sm icon" name="acao" value="descer" ${i === es.length - 1 ? 'disabled' : ''} title="Descer">${icon('down')}</button>
      ${e.leads ? '' : `<button class="ghost sm icon" name="acao" value="excluir" title="Excluir" data-confirm="Excluir a etapa ${esc(e.nome)}?">${icon('trash')}</button>`}
    </form>`,
      )
      .join('')}
    <form method="post" action="/painel/projetos/${p.id}/etapas" class="stage"><input name="nome" placeholder="Nova etapa" required>${tipoSel('aberta')}<button class="sm">${icon('plus')}Adicionar</button></form>
    </div>
    <details class="saber">
      <summary>${icon('bot')} O que o agente sabe sobre este projeto${p.conhecimento ? '' : ' <span class="chip">vazio</span>'} · ${imagens.filter((i) => i.projeto_id === p.id).length} imagem(ns)</summary>
      <form method="post" action="/painel/projetos/${p.id}/conhecimento">
        <textarea name="conhecimento" rows="8" maxlength="20000" placeholder="O que é, para quem é, o que inclui, preços e planos, prazos, perguntas frequentes, links. O agente só responde com o que estiver aqui.">${esc(p.conhecimento ?? '')}</textarea>
        <div class="row" style="margin-top:6px"><button class="sm">Salvar</button></div>
      </form>
      <div class="galeria">${imagens
        .filter((i) => i.projeto_id === p.id)
        .map(
          (i) => `<form method="post" action="/painel/imagens/${i.id}" class="gimg"><a href="/painel/imagens/${i.id}" target="_blank"><img src="/painel/imagens/${i.id}" alt="" loading="lazy"></a>
          <input name="legenda" value="${esc(i.legenda)}" placeholder="Legenda" maxlength="300">
          <div class="row"><button class="sec sm">Salvar</button><button class="ghost sm icon" name="acao" value="apagar" title="Remover" data-confirm="Remover esta imagem?">${icon('trash')}</button></div></form>`,
        )
        .join('')}</div>
      <form method="post" action="/painel/projetos/${p.id}/imagens" enctype="multipart/form-data" class="row" style="margin-top:8px">
        <input name="legenda" placeholder="Legenda (o agente usa para escolher a imagem)" class="grow" style="width:auto" maxlength="300">
        <label class="btn sec sm attach" style="margin:0;position:relative;overflow:hidden">${icon('plus')}Adicionar imagem<input type="file" name="imagem" accept="image/png,image/jpeg" onchange="this.form.submit()" style="position:absolute;inset:0;opacity:0;cursor:pointer"></label>
      </form>
      <small class="muted">PNG ou JPG até 5 MB (limite do WhatsApp).</small>
    </details>
  </div>
</div></div>`;
      };
      conteudo = `<div class="card"><h2>Novo projeto</h2><form method="post" action="/painel/projetos/novo" enctype="multipart/form-data" class="row">
<input type="color" name="cor" value="#6d4cff" title="Cor"><input name="nome" placeholder="Nome do projeto" class="grow" style="width:auto" required>${tipoProjetoSel('produto')}
<label class="btn sec attach" style="margin:0;position:relative;overflow:hidden">${icon('download')}Logo<input type="file" name="logo" accept="image/png,image/jpeg,image/webp,image/gif" style="position:absolute;inset:0;opacity:0;cursor:pointer"></label>
<button>${icon('plus')}Criar</button></form>
<small class="muted">Projetos novos já vêm com as etapas Novo, Em conversa, Proposta enviada, Negociação, Fechado e Perdido. Funil da equipe é para o trabalho de um time (ex.: Desenvolvimento): fica numa seção própria do menu, não aparece para o cliente e recebe as conversas que a IA passa para a equipe. Logo: PNG, JPG ou WebP até 1 MB (quadrada fica melhor).</small></div>
${projetos.map(bloco).join('')}`;
    }

    if (atual === 'usuarios') {
      const convites = await query<{ id: number; nome: string; email: string; papel: string; expira_em: Date; enviado_em: Date | null; erro_envio: string | null }>(
        'SELECT id, nome, email, papel, expira_em, enviado_em, erro_envio FROM convites WHERE usado_em IS NULL ORDER BY id DESC',
      );
      const pendentes = convites.length
        ? `<div class="card"><h2>Convites pendentes</h2><div class="list-simple">${convites
            .map((c) => {
              const vencido = new Date(c.expira_em).getTime() < Date.now();
              const st = vencido ? 'expirado' : c.enviado_em ? `e-mail enviado em ${dataHora(c.enviado_em)}` : c.erro_envio ? `e-mail falhou: ${esc(c.erro_envio)}` : 'link gerado (sem e-mail)';
              return `<div class="row" style="padding:10px 0;border-top:1px solid var(--line)">${avatar(c.nome, c.email, 'sm')}
<div class="grow"><b>${esc(c.nome)}</b> <span class="chip">${c.papel === 'admin' ? 'Admin' : 'Atendente'}</span><br><small class="muted">${esc(c.email)} · ${st}</small></div>
<form method="post" action="/painel/convites/${c.id}/reenviar"><button class="sec sm">${icon('mail')}${emailEnabled() ? 'Reenviar' : 'Novo link'}</button></form>
<form method="post" action="/painel/convites/${c.id}/cancelar"><button class="ghost sm" data-confirm="Cancelar o convite de ${esc(c.nome)}?">Cancelar</button></form></div>`;
            })
            .join('')}</div></div>`
        : '';
      const usuarios = await query<{ id: number; usuario: string; nome: string; papel: string; ativo: boolean; criado_em: Date; conversas: number; email: string | null }>(
        "SELECT u.*, (SELECT count(*)::int FROM leads l WHERE l.responsavel_id = u.id) AS conversas FROM usuarios u ORDER BY u.papel = 'agente', u.ativo DESC, u.nome",
      );
      conteudo = `<div class="card"><h2>${icon('mail')} Convidar por e-mail</h2>
<p class="muted" style="margin-top:-6px"><small>${emailEnabled() ? 'A pessoa recebe um e-mail com o link para criar o próprio usuário e senha.' : 'O envio de e-mail não está configurado: o painel gera o link para você mandar.'} O link vale 7 dias.</small></p>
<form method="post" action="/painel/convites">
<div class="row"><div class="grow"><label>Nome</label><input name="nome" required maxlength="80"></div><div class="grow"><label>E-mail</label><input name="email" type="email" required autocapitalize="none"></div></div>
<div class="row"><div class="grow"><label>Perfil</label><select name="papel"><option value="atendente">${condominio ? 'Equipe: conversas, chamados e moradores' : 'Atendente: conversas e leads'}</option><option value="admin">Administrador: tudo</option></select></div></div>
<div class="row" style="margin-top:12px"><button>${icon('mail')}Enviar convite</button></div></form></div>
${pendentes}
<details class="card"><summary><b>Criar acesso direto (sem e-mail)</b></summary><form method="post" action="/painel/usuarios/novo" style="margin-top:10px">
<div class="row"><div class="grow"><label>Nome</label><input name="nome" required></div><div class="grow"><label>Usuário (login)</label><input name="usuario" required autocapitalize="none" pattern="[a-zA-Z0-9._-]{3,40}" title="3 a 40 letras, números, ponto, traço"></div></div>
<div class="row"><div class="grow"><label>Senha inicial</label><input name="senha" type="password" required minlength="8" autocomplete="new-password"></div><div class="grow"><label>Perfil</label><select name="papel"><option value="atendente">${condominio ? 'Equipe: conversas, chamados e moradores' : 'Atendente: conversas e leads'}</option><option value="admin">Administrador: tudo</option></select></div></div>
<div class="row" style="margin-top:12px"><button>${icon('plus')}Adicionar</button></div></form></details>
<div class="card"><h2>Equipe</h2><div class="list-simple">${usuarios
        .map(
          (u) => `<div class="row" style="padding:10px 0;border-top:1px solid var(--line)">${avatar(u.nome, u.id, 'sm')}
<div class="grow"><b>${esc(u.nome)}</b>${u.id === me.id ? ' <span class="chip">você</span>' : ''}${u.papel === 'agente' ? ' <span class="chip ok">agente de IA</span>' : ''}${!u.ativo ? ' <span class="chip">desativado</span>' : ''}<br><small class="muted">${
            u.papel === 'agente'
              ? (condominio ? 'Responde no WhatsApp com as regras do condomínio. Sem login.' : 'Responde no WhatsApp com a base de conhecimento dos projetos e passa para a equipe quando precisa. Sem login.')
              : `@${esc(u.usuario)}${u.email ? ` · ${esc(u.email)}` : ''} · ${u.papel === 'admin' ? 'Administrador' : 'Atendente'} · ${u.conversas} conversa(s)`
          }</small></div>
${
  u.papel === 'agente'
    ? `<a class="btn sec sm" href="/painel/bot">${icon('gear')}Configurar</a>`
    : u.id === me.id
    ? ''
    : `<form method="post" action="/painel/usuarios/${u.id}" class="row">
  <input name="nome" value="${esc(u.nome)}" maxlength="80" required aria-label="Nome" title="O morador vê só o primeiro nome antes da resposta" style="width:auto;min-width:9em">
  <select name="papel" style="width:auto"><option value="atendente" ${u.papel === 'atendente' ? 'selected' : ''}>Atendente</option><option value="admin" ${u.papel === 'admin' ? 'selected' : ''}>Admin</option></select>
  <button class="sec sm" name="acao" value="papel">Salvar</button>
  <button class="sec sm" name="acao" value="senha" data-confirm="Gerar uma senha nova para ${esc(u.nome)}?">Nova senha</button>
  <button class="${u.ativo ? 'danger' : 'sec'} sm" name="acao" value="${u.ativo ? 'desativar' : 'ativar'}" ${u.ativo ? `data-confirm="Desativar ${esc(u.nome)}? As conversas dele voltam para a fila."` : ''}>${u.ativo ? 'Desativar' : 'Reativar'}</button>
  <button class="ghost sm icon" name="acao" value="apagar" title="Apagar" aria-label="Apagar ${esc(u.nome)}" data-confirm="Apagar ${esc(u.nome)} de vez? Não dá para desfazer. As conversas dele voltam para a fila e o histórico fica sem o nome.">${icon('trash')}</button>
</form>`
}</div>`,
        )
        .join('')}</div></div>`;
    }

    if (atual === 'conta') {
      const sessoes = await one<{ n: number }>('SELECT count(*)::int AS n FROM sessoes WHERE usuario_id = $1 AND expira_em > now()', [me.id]);
      conteudo = `<div class="card"><h2>Seus dados</h2><form method="post" action="/painel/conta">
<div class="row"><div class="grow"><label>Nome</label><input name="nome" value="${esc(me.nome)}" required></div><div class="grow"><label>Usuário</label><input value="${esc(me.usuario)}" disabled></div></div>
<div class="row" style="margin-top:12px"><button>Salvar</button></div></form></div>
<div class="card"><h2>${icon('lock')} Trocar senha</h2><form method="post" action="/painel/conta/senha">
<label>Senha atual</label><input name="atual" type="password" required autocomplete="current-password">
<div class="row"><div class="grow"><label>Nova senha</label><input name="nova" type="password" required minlength="8" autocomplete="new-password"></div><div class="grow"><label>Repita a nova senha</label><input name="confirma" type="password" required minlength="8" autocomplete="new-password"></div></div>
<div class="row" style="margin-top:12px"><button>Trocar senha</button><small class="muted">Os outros aparelhos conectados serão desconectados.</small></div></form></div>
<div class="card"><h2>Aparelhos conectados</h2><div class="row"><span class="grow" style="min-width:150px">${sessoes?.n ?? 1} sessão(ões) ativa(s).</span>
<form method="post" action="/painel/conta/sessoes"><button class="sec sm">Sair dos outros aparelhos</button></form>
<form method="post" action="/sair"><button class="danger sm">${icon('logout')}Sair</button></form></div></div>`;
    }

    if (atual === 'integracoes') {
      const st = (ok: boolean, sim: string, nao: string) => `<span class="${ok ? 'ok-dot' : 'off-dot'}"></span>${ok ? sim : nao}`;
      const host = `https://${req.headers.host}`;
      const ultimo = await one<{ recebido_em: Date }>('SELECT recebido_em FROM eventos_webhook ORDER BY id DESC LIMIT 1');
      conteudo = `<div class="card"><h2>WhatsApp (Meta Cloud API)</h2><div class="kv">
<div>Envio de mensagens</div><div>${st(whatsappEnabled(), 'Configurado', 'Faltam WA_PHONE_NUMBER_ID e WA_ACCESS_TOKEN')}</div>
<div>Assinatura do webhook</div><div>${st(Boolean(config.WA_APP_SECRET), 'Conferida (WA_APP_SECRET)', 'Sem WA_APP_SECRET')}</div>
<div>URL do webhook</div><div><code>${esc(host)}/webhooks/whatsapp</code></div>
<div>Último evento recebido</div><div>${ultimo ? dataHora(ultimo.recebido_em) : 'nenhum ainda'}</div></div></div>
<div class="card"><h2>E-mail (convites)</h2><div class="kv">
<div>Envio</div><div>${st(emailEnabled(), 'Resend configurado', 'Falta RESEND_API_KEY (o painel mostra o link para copiar)')}</div>
<div>Remetente</div><div><code>${esc(config.EMAIL_FROM)}</code></div></div></div>
<div class="card"><h2>Agente de IA (Claude)</h2><div class="kv">
<div>Chave da API</div><div>${st(agenteConfigurado(), 'Configurada', 'Falta ANTHROPIC_API_KEY')}</div>
<div>Modelos</div><div>${await (async () => { const a = await getAgente(); return `atende com <code>${esc(a.modeloAtender)}</code>, organiza com <code>${esc(a.modeloOrganizar)}</code>`; })()}</div></div>
<div class="row" style="margin-top:12px"><a class="btn sec sm" href="/painel/bot">${icon('bot')}Configurar o agente</a></div></div>
<div class="card"><h2>Typebot</h2><div class="kv">
<div>Bot respondendo</div><div>${st(Boolean(config.TYPEBOT_PUBLIC_ID), `Sim (${esc(config.TYPEBOT_PUBLIC_ID)})`, 'Falta TYPEBOT_PUBLIC_ID')}</div>
<div>Editar fluxo pelo painel</div><div>${st(typebotEditavel(), 'Liberado', 'Faltam TYPEBOT_API_TOKEN e TYPEBOT_ID')}</div></div>
<div class="row" style="margin-top:12px"><a class="btn sec sm" href="/painel/bot">${icon('bot')}Abrir editor do bot</a></div></div>
<div class="card"><h2>Make e outras automações</h2><div class="kv">
<div>Repasse do webhook</div><div>${st(config.FORWARD_WEBHOOK_URLS.length > 0, `${config.FORWARD_WEBHOOK_URLS.length} destino(s)`, 'Desligado')}</div>
<div>API do CRM (/api/leads, /api/mensagens)</div><div>${st(Boolean(config.API_TOKEN), 'Token configurado', 'Sem API_TOKEN')}</div></div>
<p class="muted"><small>Esses valores ficam no arquivo .env do servidor.</small></p></div>`;
    }

    if (atual === 'app') {
      conteudo = `<div class="card" id="push-card" data-chave="${esc((await vapid()).publicKey)}"><h2>${icon('bell')} Notificações neste aparelho</h2>
<p class="muted" style="margin-top:-6px"><small>Receba no celular ou no computador o que acontece no painel, mesmo com o app fechado. Ative em cada aparelho que quiser.</small></p>
<div class="flash erro" id="push-ios" hidden>${icon('info')}<span>No iPhone, primeiro instale o app na tela de início (instruções abaixo) e abra por ele. Depois volte aqui para ativar.</span></div>
<div class="flash erro" id="push-bloq" hidden>${icon('info')}<span>As notificações estão bloqueadas neste navegador. Libere nas configurações do site ou do app e tente de novo.</span></div>
<div class="row" style="margin:10px 0"><button id="push-on">${icon('bell')}Ativar notificações</button><button class="sec" id="push-teste" hidden>Enviar um teste</button><button class="ghost" id="push-off" hidden>Desativar neste aparelho</button></div>
<div id="push-prefs" hidden>${TIPOS.map((t) => `<label class="check"><input type="checkbox" data-pref="${t.tipo}" checked> <b>${esc(t.nome)}</b> <small class="muted">${esc(t.desc)}</small></label>`).join('')}</div>
<small class="muted" id="push-st"></small></div>
<div class="card"><h2>${icon('download')} Instalar ${condominio ? "a Central" : "o CRM"} como app</h2>
<p>${condominio ? "A Central funciona" : "O CRM funciona"} como um aplicativo: ícone na tela inicial, abre em tela cheia e sem barra do navegador.</p>
<div class="row" style="margin:12px 0"><button id="instalar" hidden>${icon('download')}Instalar agora</button></div>
<h3>Android (Chrome)</h3><p>Menu ⋮ → <b>Instalar app</b> (ou "Adicionar à tela inicial").</p>
<h3>iPhone (Safari)</h3><p>Botão Compartilhar <b>⬆︎</b> → <b>Adicionar à Tela de Início</b>.</p>
<h3>Computador (Chrome ou Edge)</h3><p>Clique no ícone de instalar na barra de endereço, ou use o botão acima.</p></div>`;
    }

    const body = `<div class="wrap">${tabs}${flash(req.query)}<div class="stack">${conteudo}</div></div>`;
    return render(req, reply, { title: equipe ? 'Equipe' : admin && !condominio ? 'Configurações' : 'Minha conta', active: equipe ? 'equipe' : 'config', body });
  });

  // ---------------------------------------------------------------- projetos
  async function lerLogo(req: any): Promise<{ data?: Buffer; mime?: string; fields: Record<string, string>; erro?: string }> {
    const fields: Record<string, string> = {};
    let data: Buffer | undefined;
    let mime: string | undefined;
    if (!req.isMultipart()) return { fields: req.body ?? {} };
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (buf.length) {
          data = buf;
          mime = part.mimetype;
        }
      } else fields[part.fieldname] = String(part.value ?? '');
    }
    if (data && (!mime || !LOGO_MIMES.includes(mime))) return { fields, erro: 'Use uma imagem PNG, JPG, WebP ou GIF.' };
    if (data && data.length > 1024 * 1024) return { fields, erro: 'A logo precisa ter até 1 MB.' };
    return { data, mime, fields };
  }

  app.post(`/painel/projetos/novo`, async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const { data, mime, fields, erro } = await lerLogo(req);
    if (erro) return back(reply, aba('projetos'), { erro });
    const nome = String(fields.nome ?? '').trim();
    if (!nome) return back(reply, aba('projetos'), { erro: 'Dê um nome ao projeto.' });
    try {
      await tx(async (db) => {
        const p = (
          await db.query(
            'INSERT INTO projetos (nome, cor, ordem, logo, logo_mime, logo_versao, tipo) VALUES ($1, $2, (SELECT COALESCE(max(ordem), 0) + 1 FROM projetos), $3, $4, $5, $6) RETURNING id',
            [nome, cor(fields.cor), data ?? null, mime ?? null, data ? 1 : 0, tipoProjeto(fields.tipo_projeto)],
          )
        ).rows[0];
        for (const [i, [n, t]] of ETAPAS_PADRAO.entries()) await db.query('INSERT INTO etapas (projeto_id, nome, ordem, tipo) VALUES ($1, $2, $3, $4)', [p.id, n, i + 1, t]);
      });
    } catch (err) {
      return back(reply, aba('projetos'), { erro: pgErr(err, 'Já existe um projeto com esse nome.') });
    }
    return back(reply, aba('projetos'), { ok: `Projeto ${nome} criado.` });
  });

  app.post<{ Params: { id: string } }>('/painel/projetos/:id/logo', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const { data, mime, fields, erro } = await lerLogo(req);
    if (erro) return back(reply, aba('projetos'), { erro });
    const id = Number(req.params.id);
    if (fields.remover) await query('UPDATE projetos SET logo = NULL, logo_mime = NULL, logo_versao = logo_versao + 1 WHERE id = $1', [id]);
    else if (data) await query('UPDATE projetos SET logo = $2, logo_mime = $3, logo_versao = logo_versao + 1 WHERE id = $1', [id, data, mime]);
    else return back(reply, aba('projetos'));
    return back(reply, aba('projetos'), { ok: fields.remover ? 'Logo removida.' : 'Logo atualizada.' });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/projetos/:id/conhecimento', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const t = String(req.body?.conhecimento ?? '').trim().slice(0, 20000);
    await query('UPDATE projetos SET conhecimento = $2 WHERE id = $1', [int(req.params.id), t || null]);
    return back(reply, aba('projetos'), { ok: 'Conhecimento do projeto salvo.' });
  });

  app.post<{ Params: { id: string } }>('/painel/projetos/:id/imagens', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const fields: Record<string, string> = {};
    let data: Buffer | undefined;
    let mime: string | undefined;
    if (req.isMultipart()) {
      for await (const part of req.parts()) {
        if (part.type === 'file') {
          const buf = await part.toBuffer();
          if (buf.length) {
            data = buf;
            mime = part.mimetype;
          }
        } else fields[part.fieldname] = String((part as any).value ?? '');
      }
    }
    if (!data) return back(reply, aba('projetos'), { erro: 'Escolha uma imagem.' });
    if (!mime || !['image/png', 'image/jpeg'].includes(mime)) return back(reply, aba('projetos'), { erro: 'Use PNG ou JPG (o WhatsApp não aceita outros formatos de imagem).' });
    if (data.length > 5 * 1024 * 1024) return back(reply, aba('projetos'), { erro: 'A imagem precisa ter até 5 MB.' });
    const pid = int(req.params.id);
    if (!(await one('SELECT 1 FROM projetos WHERE id = $1', [pid]))) return back(reply, aba('projetos'), { erro: 'Projeto não encontrado.' });
    await query('INSERT INTO projeto_imagens (projeto_id, legenda, mime, dados, ordem) VALUES ($1, $2, $3, $4, (SELECT COALESCE(max(ordem), 0) + 1 FROM projeto_imagens WHERE projeto_id = $1))', [
      pid,
      String(fields.legenda ?? '').trim().slice(0, 300),
      mime,
      data,
    ]);
    return back(reply, aba('projetos'), { ok: 'Imagem adicionada.' });
  });

  app.get<{ Params: { id: string } }>('/painel/imagens/:id', async (req, reply) => {
    const img = await one<{ mime: string; dados: Buffer }>('SELECT mime, dados FROM projeto_imagens WHERE id = $1', [int(req.params.id)]);
    if (!img) return reply.code(404).send('Imagem não encontrada');
    return reply.type(img.mime).header('Cache-Control', 'private, max-age=86400').send(img.dados);
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/imagens/:id', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const id = int(req.params.id);
    if (req.body?.acao === 'apagar') {
      await query('DELETE FROM projeto_imagens WHERE id = $1', [id]);
      return back(reply, aba('projetos'), { ok: 'Imagem removida.' });
    }
    await query('UPDATE projeto_imagens SET legenda = $2 WHERE id = $1', [id, String(req.body?.legenda ?? '').trim().slice(0, 300)]);
    return back(reply, aba('projetos'), { ok: 'Legenda salva.' });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/projetos/:id', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const id = Number(req.params.id);
    const acao = req.body?.acao;
    try {
      if (acao === 'arquivar' || acao === 'desarquivar') await query('UPDATE projetos SET arquivado = $2 WHERE id = $1', [id, acao === 'arquivar']);
      else if (acao === 'excluir') {
        const r = await query('DELETE FROM projetos WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM leads WHERE projeto_id = $1) RETURNING id', [id]);
        if (!r.length) return back(reply, aba('projetos'), { erro: 'Só dá para excluir projeto sem leads. Arquive ou mova os leads antes.' });
      } else {
        const nome = String(req.body?.nome ?? '').trim();
        if (!nome) return back(reply, aba('projetos'), { erro: 'O nome não pode ficar vazio.' });
        await query('UPDATE projetos SET nome = $2, cor = $3, tipo = COALESCE($4, tipo) WHERE id = $1', [id, nome, cor(req.body?.cor), req.body?.tipo_projeto ? tipoProjeto(req.body.tipo_projeto) : null]);
      }
    } catch (err) {
      return back(reply, aba('projetos'), { erro: pgErr(err, 'Já existe um projeto com esse nome.') });
    }
    return back(reply, aba('projetos'), { ok: 'Salvo.' });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/projetos/:id/etapas', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const nome = String(req.body?.nome ?? '').trim();
    if (!nome) return back(reply, aba('projetos'));
    try {
      await query('INSERT INTO etapas (projeto_id, nome, tipo, ordem) VALUES ($1, $2, $3, (SELECT COALESCE(max(ordem), 0) + 1 FROM etapas WHERE projeto_id = $1))', [
        Number(req.params.id),
        nome,
        tipo(req.body?.tipo),
      ]);
    } catch (err) {
      return back(reply, aba('projetos'), { erro: pgErr(err, 'Essa etapa já existe no projeto.') });
    }
    return back(reply, aba('projetos'), { ok: 'Etapa criada.' });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/etapas/:id', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const id = Number(req.params.id);
    const acao = req.body?.acao;
    try {
      if (acao === 'excluir') {
        const r = await query('DELETE FROM etapas WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM leads WHERE etapa_id = $1) RETURNING id', [id]);
        if (!r.length) return back(reply, aba('projetos'), { erro: 'Mova os leads dessa etapa antes de excluir.' });
      } else if (acao === 'subir' || acao === 'descer') {
        await tx(async (db) => {
          const e = (await db.query('SELECT * FROM etapas WHERE id = $1', [id])).rows[0];
          if (!e) return;
          const ids: number[] = (await db.query('SELECT id FROM etapas WHERE projeto_id = $1 ORDER BY ordem, id', [e.projeto_id])).rows.map((r: any) => r.id);
          const i = ids.indexOf(id);
          const j = acao === 'subir' ? i - 1 : i + 1;
          if (j < 0 || j >= ids.length) return;
          [ids[i], ids[j]] = [ids[j], ids[i]];
          await db.query('UPDATE etapas SET ordem = x.pos FROM unnest($1::bigint[]) WITH ORDINALITY AS x(id, pos) WHERE etapas.id = x.id', [ids]);
        });
      } else {
        const nome = String(req.body?.nome ?? '').trim();
        if (!nome) return back(reply, aba('projetos'), { erro: 'O nome não pode ficar vazio.' });
        await query('UPDATE etapas SET nome = $2, tipo = $3 WHERE id = $1', [id, nome, tipo(req.body?.tipo)]);
      }
    } catch (err) {
      return back(reply, aba('projetos'), { erro: pgErr(err, 'Essa etapa já existe no projeto.') });
    }
    return back(reply, aba('projetos'), { ok: 'Salvo.' });
  });

  // ---------------------------------------------------------------- notificações push
  app.post<{ Body: any }>('/painel/push/inscrever', async (req, reply) => {
    const b: any = req.body ?? {};
    const s: any = b.subscription ?? {};
    if (typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || typeof s.keys?.p256dh !== 'string' || typeof s.keys?.auth !== 'string') return reply.code(400).send({ erro: 'inscrição inválida' });
    const prefs = Object.fromEntries(TIPOS.map((t) => [t.tipo, b.prefs?.[t.tipo] !== false]));
    await query(
      `INSERT INTO push_inscricoes (usuario_id, endpoint, p256dh, auth, prefs, user_agent) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (endpoint) DO UPDATE SET usuario_id = EXCLUDED.usuario_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, prefs = EXCLUDED.prefs`,
      [req.usuario!.id, s.endpoint, s.keys.p256dh, s.keys.auth, JSON.stringify(prefs), String(req.headers['user-agent'] ?? '').slice(0, 300)],
    );
    return { ok: true, prefs };
  });

  app.post<{ Body: any }>('/painel/push/estado', async (req) => {
    const r = await one<{ prefs: Record<string, boolean> }>('SELECT prefs FROM push_inscricoes WHERE endpoint = $1 AND usuario_id = $2', [String((req.body as any)?.endpoint ?? ''), req.usuario!.id]);
    return { inscrito: Boolean(r), prefs: r?.prefs ?? null };
  });

  app.post<{ Body: any }>('/painel/push/cancelar', async (req) => {
    await query('DELETE FROM push_inscricoes WHERE endpoint = $1 AND usuario_id = $2', [String((req.body as any)?.endpoint ?? ''), req.usuario!.id]);
    return { ok: true };
  });

  app.post('/painel/push/teste', async (req) => {
    await notificar({ tipo: 'avisos', usuarios: [req.usuario!.id], titulo: marca.app, corpo: 'Notificações ativadas neste aparelho. ✅', url: '/painel/inicio' });
    return { ok: true };
  });

  // ---------------------------------------------------------------- equipe
  app.post<{ Body: Record<string, string> }>('/painel/usuarios/novo', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const b = req.body ?? {};
    const usuario = String(b.usuario ?? '').trim().toLowerCase();
    const nome = String(b.nome ?? '').trim();
    const senha = String(b.senha ?? '');
    if (!/^[a-z0-9._-]{3,40}$/.test(usuario)) return back(reply, aba('usuarios'), { erro: 'Usuário: 3 a 40 letras, números, ponto ou traço.' });
    if (!nome) return back(reply, aba('usuarios'), { erro: 'Informe o nome.' });
    const e = validarSenha(senha);
    if (e) return back(reply, aba('usuarios'), { erro: e });
    try {
      await query('INSERT INTO usuarios (usuario, nome, senha_hash, papel) VALUES ($1, $2, $3, $4)', [usuario, nome, await hashPassword(senha), b.papel === 'admin' ? 'admin' : 'atendente']);
    } catch (err) {
      return back(reply, aba('usuarios'), { erro: pgErr(err, 'Esse usuário já existe.') });
    }
    return back(reply, aba('usuarios'), { ok: `${nome} foi adicionado. Passe o usuário e a senha para essa pessoa.` });
  });

  app.post<{ Params: { id: string }; Body: Record<string, string> }>('/painel/usuarios/:id', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const id = int(req.params.id);
    if (!id || id === req.usuario!.id) return back(reply, aba('usuarios'), { erro: 'Use "Minha conta" para alterar o seu próprio acesso.' });
    if (await one("SELECT 1 FROM usuarios WHERE id = $1 AND papel = 'agente'", [id])) return back(reply, aba('usuarios'), { erro: 'O agente de IA é configurado na página do Bot.' });
    const acao = req.body?.acao;
    if (acao === 'papel') {
      // nome e perfil: o morador vê o primeiro nome antes de cada resposta ("*Wellington*: …")
      const nome = String(req.body?.nome ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
      await query('UPDATE usuarios SET papel = $2, nome = COALESCE(NULLIF($3, \'\'), nome) WHERE id = $1', [id, req.body?.papel === 'admin' ? 'admin' : 'atendente', nome]);
      return back(reply, aba('usuarios'), { ok: 'Dados salvos.' });
    }
    if (acao === 'senha') {
      const nova = Array.from({ length: 3 }, () => Math.random().toString(36).slice(2, 6)).join('-');
      await query('UPDATE usuarios SET senha_hash = $2 WHERE id = $1', [id, await hashPassword(nova)]);
      await query('DELETE FROM sessoes WHERE usuario_id = $1', [id]);
      return back(reply, aba('usuarios'), { ok: `Senha nova: ${nova} (passe para a pessoa; ela pode trocar em Minha conta).` });
    }
    if (acao === 'desativar' || acao === 'ativar') {
      await tx(async (db) => {
        await db.query('UPDATE usuarios SET ativo = $2 WHERE id = $1', [id, acao === 'ativar']);
        if (acao === 'desativar') {
          await db.query('DELETE FROM sessoes WHERE usuario_id = $1', [id]);
          await db.query('UPDATE leads SET responsavel_id = NULL WHERE responsavel_id = $1', [id]);
        }
      });
      return back(reply, aba('usuarios'), { ok: acao === 'ativar' ? 'Acesso reativado.' : 'Acesso desativado e conversas devolvidas para a fila.' });
    }
    if (acao === 'apagar') {
      const u = await one<{ nome: string }>('SELECT nome FROM usuarios WHERE id = $1', [id]);
      if (!u) return back(reply, aba('usuarios'), { erro: 'Usuário não encontrado.' });
      // conversas voltam para a fila; mensagens e histórico ficam, sem o nome (FKs com SET NULL)
      await query('DELETE FROM usuarios WHERE id = $1', [id]);
      return back(reply, aba('usuarios'), { ok: `${u.nome} foi apagado. As conversas dele voltaram para a fila.` });
    }
    return back(reply, aba('usuarios'));
  });

  // ---------------------------------------------------------------- minha conta
  app.post<{ Body: Record<string, string> }>('/painel/conta', async (req, reply) => {
    const nome = String(req.body?.nome ?? '').trim();
    if (!nome) return back(reply, aba('conta'), { erro: 'O nome não pode ficar vazio.' });
    await query('UPDATE usuarios SET nome = $2 WHERE id = $1', [req.usuario!.id, nome.slice(0, 80)]);
    return back(reply, aba('conta'), { ok: 'Dados salvos.' });
  });

  app.post<{ Body: Record<string, string> }>('/painel/conta/senha', async (req, reply) => {
    const b = req.body ?? {};
    const u = await one<{ senha_hash: string }>('SELECT senha_hash FROM usuarios WHERE id = $1', [req.usuario!.id]);
    if (!u || !(await verifyPassword(String(b.atual ?? ''), u.senha_hash))) return back(reply, aba('conta'), { erro: 'A senha atual não confere.' });
    if (b.nova !== b.confirma) return back(reply, aba('conta'), { erro: 'As duas senhas novas não são iguais.' });
    const e = validarSenha(String(b.nova ?? ''));
    if (e) return back(reply, aba('conta'), { erro: e });
    await query('UPDATE usuarios SET senha_hash = $2 WHERE id = $1', [req.usuario!.id, await hashPassword(String(b.nova))]);
    await dropOtherSessions(req, req.usuario!.id);
    return back(reply, aba('conta'), { ok: 'Senha trocada.' });
  });

  app.post('/painel/conta/sessoes', async (req, reply) => {
    await dropOtherSessions(req, req.usuario!.id);
    return back(reply, aba('conta'), { ok: 'Os outros aparelhos foram desconectados.' });
  });
}
