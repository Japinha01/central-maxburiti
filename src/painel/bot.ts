import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { condominio, marca } from '../perfil.js';
import { query } from '../db.js';
import { botAtivo, fluxoSchema, getFluxo, publicarNoTypebot, saveFluxo, typebotEditavel, type Fluxo } from '../crm/fluxo.js';
import { setSetting } from '../crm/settings.js';
import { ESFORCOS, MODELOS, agenteConfigurado, agenteUsuario, getAgente, saveAgente } from '../crm/agente.js';
import { CONHECIMENTO_PADRAO, conhecimentoAtual, destinoCartao, getBase, saveBase, resolverContato, sindicoResponsavel, type ContatoMenu } from '../crm/assistente.js';
import { formatPhone } from '../crm/leads.js';
import { back, render, requireAdmin } from './common.js';
import { dataHora, esc, flash, icon } from './ui.js';

export async function botRoutes(app: FastifyInstance, opts: { typebotFetch?: typeof fetch } = {}) {
  app.get<{ Querystring: Record<string, string> }>('/painel/bot', async (req, reply) => {
    const admin = req.usuario!.papel === 'admin';
    const [salvo, ativo, projetos, ag, semSaber] = await Promise.all([
      getFluxo(),
      botAtivo(),
      query<{ id: number; nome: string }>('SELECT id, nome FROM projetos WHERE NOT arquivado ORDER BY ordem, id'),
      getAgente(),
      query<{ nome: string }>("SELECT nome FROM projetos WHERE NOT arquivado AND COALESCE(conhecimento, '') = '' ORDER BY ordem, id"),
    ]);
    const agOn = ag.ativo && agenteConfigurado();
    const agNome = (await agenteUsuario())?.nome ?? (condominio ? `Assistente ${marca.app}` : 'Assistente JapaX');
    const agPrimeiro = agNome.trim().split(/\s+/)[0];
    const f = salvo.fluxo;
    const dis = admin ? '' : 'disabled';
    const projSel = (sel: number | null) =>
      `<select data-n="projetoId" ${dis}><option value="">Sem projeto</option>${projetos.map((p) => `<option value="${p.id}" ${p.id === sel ? 'selected' : ''}>→ ${esc(p.nome)}</option>`).join('')}</select>`;
    const optRow = (o: Fluxo['opcoes'][number] | null) => `<div class="opt">
  <input data-n="titulo" value="${esc(o?.titulo ?? '')}" maxlength="24" placeholder="Texto do botão (até 24 letras)" required ${dis}>
  ${projSel(o?.projetoId ?? null)}
  <button type="button" class="ghost icon" data-rm title="Remover" ${dis}>${icon('trash')}</button>
  <textarea data-n="resposta" placeholder="Resposta específica desta opção (opcional)" ${dis}>${esc(o?.resposta ?? '')}</textarea>
</div>`;

    const status = !config.TYPEBOT_PUBLIC_ID
      ? `<div class="flash erro">${icon('info')}O Typebot não está ligado (falta TYPEBOT_PUBLIC_ID no servidor).</div>`
      : `<form method="post" action="/painel/bot/ativo" class="card row">
  <span class="${ativo ? 'ok-dot' : 'off-dot'}"></span><div class="grow"><b>${ativo ? 'Bot ligado' : 'Bot desligado'}</b><div class="muted"><small>${ativo ? 'Novas conversas são atendidas pelo bot até ele passar para a equipe.' : 'Todas as mensagens vão direto para a equipe.'}</small></div></div>
  ${admin ? `<button class="${ativo ? 'sec' : ''}">${ativo ? `${icon('pause')}Desligar` : `${icon('play')}Ligar`}</button>` : ''}</form>`;

    const pub = salvo.publicadoEm
      ? `<small class="muted">Publicado no Typebot em ${dataHora(salvo.publicadoEm)}.</small>`
      : `<small class="muted">Ainda não publicado pelo painel.</small>`;
    const err = salvo.erro ? `<div class="flash erro">${icon('info')}Última publicação falhou: ${esc(salvo.erro)}</div>` : '';

    const agente = `<form method="post" action="/painel/bot/agente" class="card">
  <div class="row aghead"><span class="${agOn ? 'ok-dot' : 'off-dot'}"></span><div class="grow"><h2 style="margin:0">${icon('bot')} Agente de IA</h2>
  <small class="muted">${
    !agenteConfigurado()
      ? 'Falta a chave ANTHROPIC_API_KEY no servidor.'
      : agOn
        ? `Ligado: ${esc(agPrimeiro)} responde as conversas sem dono ${condominio ? 'quando o morador escreve livre' : 'no lugar do fluxo abaixo'}, e passa para a equipe quando precisa.`
        : condominio
          ? 'Desligado. Ligado, ele responde quem escreve livre, com as regras e informações do condomínio, e passa para a equipe quando precisa.'
          : 'Desligado. Ligado, ele responde no lugar do fluxo abaixo usando o que você escreveu em cada projeto.'
  }</small></div>
  ${admin && agenteConfigurado() ? `<button name="acao" value="${agOn ? 'desligar' : 'ligar'}" class="${agOn ? 'sec' : ''}">${agOn ? `${icon('pause')}Desligar` : `${icon('play')}Ligar`}</button>` : ''}</div>
  ${semSaber.length && !condominio ? `<div class="flash erro" style="margin-top:10px">${icon('info')}<span>Sem informações para o agente: ${semSaber.map((p) => esc(p.nome)).join(', ')}. Preencha em <a href="/painel/configuracoes?aba=projetos">Configurações › Projetos</a>; sem isso ele passa esses assuntos para a equipe.</span></div>` : ''}
  ${condominio ? '<details class="ajuda"><summary>Nome, jeito de falar e custo</summary>' : ''}
  <label>Nome do agente <span class="muted">(${condominio ? 'o morador' : 'o cliente'} vê só o primeiro nome: *${esc(agPrimeiro)}*: mensagem)</span></label><input name="nome" value="${esc(agNome)}" maxlength="40" required ${dis}>
  <label>${condominio ? 'Quem é e o jeito de falar' : 'Sobre a empresa e o jeito de falar'}</label><textarea name="sobre" rows="3" maxlength="4000" ${dis}>${esc(ag.sobre)}</textarea>
  <label>Regras extras <span class="muted">(opcional)</span></label><textarea name="instrucoes" rows="3" maxlength="4000" placeholder="${condominio ? 'Ex.: chame o morador pelo nome; em caso de barulho depois das 22h, passe para a portaria…' : 'Ex.: não fale de preço do Guilda, sempre ofereça uma call de 15 minutos…'}" ${dis}>${esc(ag.instrucoes)}</textarea>
  ${condominio ? '' : `<label class="check"><input type="checkbox" name="organizar" value="1" ${ag.organizar ? 'checked' : ''} ${dis}> <b>Organizar as conversas da equipe</b> <small class="muted">30 minutos depois da última mensagem de uma conversa em que alguém da equipe respondeu, ${esc(agPrimeiro)} lê o chat e preenche a ficha, o valor, a etapa do funil e uma nota interna. Ela não escreve para o cliente. Também dá para pedir na hora pelo botão na ficha.</small></label>`}
  <h3 style="margin-top:14px">Custo da IA</h3>
  <div class="row" style="flex-wrap:wrap">
    <div class="grow"><label>Modelo para atender o cliente</label><select name="modeloAtender" ${dis}>${MODELOS.map((m) => `<option value="${m.id}" ${m.id === ag.modeloAtender ? 'selected' : ''}>${esc(m.nome)} · ${m.preco}</option>`).join('')}</select></div>
    <div class="grow"><label>Quanto pensa antes de responder</label><select name="esforco" ${dis}>${ESFORCOS.map((e) => `<option value="${e.id}" ${e.id === ag.esforco ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}</select></div>
    ${condominio ? '' : `<div class="grow"><label>Modelo para organizar as fichas</label><select name="modeloOrganizar" ${dis}>${MODELOS.map((m) => `<option value="${m.id}" ${m.id === ag.modeloOrganizar ? 'selected' : ''}>${esc(m.nome)} · ${m.preco}</option>`).join('')}</select></div>`}
  </div>
  <small class="muted">Preço por milhão de tokens (entrada / saída).${condominio ? '' : ' Organizar a ficha é uma tarefa simples: o Haiku dá conta e custa bem menos.'} O gasto aparece no card Créditos da IA, no Início.</small>
  ${admin ? `<div class="row" style="margin-top:10px"><button class="sec" name="acao" value="salvar">Salvar</button></div>` : ''}
  ${condominio ? '</details>' : ''}
  <p class="muted"><small>Ele assina como *${esc(agPrimeiro)}*, só responde com o que ${condominio ? 'está em "O que o assistente sabe"' : 'está nos projetos, manda as imagens cadastradas'} e para de responder quando alguém da equipe escreve na conversa.</small></p>
</form>`;

    // O que o assistente do condomínio sabe, e a senha do Wi-Fi (que ele nunca vê: a Central manda só para morador confirmado).
    const base = condominio ? await getBase() : undefined;
    const baseCard = base
      ? `<form method="post" action="/painel/bot/base" class="card">
  <h2>${icon('info')} O que o assistente sabe</h2>
  <p class="muted" style="margin-top:-6px"><small>Regras e informações oficiais do condomínio. O assistente só responde com o que está aqui; o resto ele passa para a equipe. Escreva frases simples, um assunto por linha.${base.conhecimento === null ? ' Este é o texto inicial, montado com o comunicado de reformas e o menu do bot.' : ''}</small></p>
  <details class="ajuda"><summary>Ver e editar o texto</summary><textarea name="conhecimento" rows="16" maxlength="20000" ${dis}>${esc(conhecimentoAtual(base))}</textarea></details>
  <h3 style="margin-top:14px">Wi-Fi do condomínio</h3>
  <p class="muted" style="margin-top:-6px"><small>A senha vai só para morador com apartamento confirmado (em Moradores ou na ficha da conversa), pelo botão do menu ou pedindo ao assistente. Ela não aparece nas conversas e o assistente não a conhece.</small></p>
  <div class="row" style="flex-wrap:wrap">
    <div class="grow"><label>Rede</label><input name="wifiRede" value="${esc(base.wifiRede)}" maxlength="60" ${dis}></div>
    <div class="grow"><label>Senha ${base.wifiSenha ? '<span class="chip ok">cadastrada</span>' : '<span class="chip">vazia</span>'}</label><input name="wifiSenha" type="password" autocomplete="new-password" maxlength="100" placeholder="${base.wifiSenha ? 'Deixe vazio para manter a atual' : 'Senha da rede'}" ${dis}></div>
  </div>
  ${admin ? `<div class="row" style="margin-top:10px"><button class="sec" name="acao" value="salvar">Salvar</button>${base.conhecimento !== null ? `<button class="ghost" name="acao" value="padrao" data-confirm="Trocar o texto pelo inicial? O que foi escrito aqui se perde.">Voltar ao texto inicial</button>` : ''}</div>` : '<p class="muted">Só administradores podem alterar.</p>'}
</form>`
      : '';

    // Contatos dos "Falar com…" do menu: equipe (transferência) ou link do WhatsApp, com opção de alertar a equipe.
    const equipe = condominio ? await query<{ id: number; nome: string }>("SELECT id, nome FROM usuarios WHERE ativo AND papel <> 'agente' ORDER BY nome") : [];
    const quemAtende = (c: ContatoMenu | null, i: number) =>
      `<select name="resp_${i}" aria-label="Quem atende" ${dis}><option value="">Fila (quem pegar)</option>${equipe.map((u) => `<option value="${u.id}" ${c?.responsavelId === u.id ? 'selected' : ''}>${esc(u.nome)}</option>`).join('')}</select>`;
    // Cada contato é uma linha que abre para editar: cabe no celular e mostra de cara quem atende.
    const resumoContato = (c: ContatoMenu) => {
      const r = resolverContato(c, base!.soSindico);
      const quem = equipe.find((u) => u.id === c.responsavelId)?.nome;
      if (r === 'indisponivel') return { chip: '<span class="chip">Desativado</span>', linha: 'Não recebe conversas' };
      if (r === 'link') return { chip: '<span class="chip">WhatsApp</span>', linha: `Morador recebe o contato${c.telefone ? ` (${formatPhone(c.telefone)})` : ''}` };
      return { chip: '<span class="chip ok">Atendendo</span>', linha: `${quem ?? 'Fila: quem pegar'}${r === 'ambos' ? ' · também pelo WhatsApp' : c.destino === 'ambos' ? ' · falta o telefone do WhatsApp' : ''}` };
    };
    const linhaContato = (c: ContatoMenu | null, i: number) => {
      const r = c ? resumoContato(c) : null;
      return `<details class="contato"><summary><span class="grow"><b>${c ? esc(c.nome) : '+ Novo contato'}</b>${r ? `<small class="muted">${esc(r.linha)}</small>` : ''}</span>${r?.chip ?? ''}${icon('down')}</summary>
  <div class="campos">
  <div><label>Nome</label><input name="nome_${i}" value="${esc(c?.nome ?? '')}" maxlength="60" placeholder="${c ? 'Vazio = tirar da lista' : 'Ex.: Faxineiro'}" aria-label="Nome" ${dis}></div>
  <div><label>Para onde vai</label><select name="destino_${i}" aria-label="Para onde vai" ${dis}><option value="equipe" ${!c || c.destino === 'equipe' ? 'selected' : ''}>Equipe (nesta conversa)</option><option value="ambos" ${c?.destino === 'ambos' ? 'selected' : ''}>Equipe + WhatsApp</option><option value="link" ${c?.destino === 'link' ? 'selected' : ''}>Link do WhatsApp</option></select></div>
  <div><label>Quem atende</label>${quemAtende(c, i)}</div>
  <div><label>Telefone (WhatsApp)</label><input name="telefone_${i}" value="${esc(c?.telefone ?? '')}" maxlength="20" inputmode="tel" placeholder="${c?.destino === 'link' ? 'Vazio = usa o do Typebot' : 'Ex.: 62 99999-0000'}" aria-label="Telefone" ${dis}></div>
  <label class="marca"><input type="checkbox" name="alertar_${i}" value="1" ${c ? (c.alertar ? 'checked' : '') : 'checked'} ${dis}><span>Avisar os administradores quando pedirem</span></label>
  </div></details>`;
    };
    const semZapSindico = !!base?.soSindico && (await destinoCartao({ nome: 'Síndico', telefone: '' })).destino === 'equipe';
    const semSindico = !!base?.soSindico && !(await sindicoResponsavel());
    const contatosCard = base
      ? `<form method="post" action="/painel/bot/contatos" class="card">
  <h2>${icon('swap')} Contatos do menu ("Falar com…")</h2>
  <p class="muted" style="margin-top:-6px"><small>Para onde vai o morador que toca em "Falar com…". Toque num contato para alterar.</small></p>
  <input type="hidden" name="modo" value="1">
  <label class="marca destaque"><input type="checkbox" name="so_sindico" value="1" ${base.soSindico ? 'checked' : ''} ${dis}><span><b>Só o Síndico atende</b><small class="muted">As outras equipes ficam desativadas. Desmarque para reativar.</small></span></label>
  ${semSindico ? `<div class="flash erro" style="margin:10px 0">${icon('info')}<span>Na linha Síndico, escolha o nome dele em "Quem atende" para a conversa ir direto para ele, com aviso no celular.</span></div>` : ''}
  ${semZapSindico ? `<div class="flash erro" style="margin:10px 0">${icon('info')}<span>O morador ainda não recebe o WhatsApp do síndico. Abra a linha Síndico, escolha "Equipe + WhatsApp", preencha o telefone e salve.</span></div>` : ''}
  <div class="contatos">${[...base.contatos, ...(admin ? [null] : [])].map((c, i) => linhaContato(c, i)).join('')}</div>
  <details class="ajuda"><summary>Como funciona cada opção</summary><small class="muted"><p><b>Equipe</b>: a conversa passa para a equipe, neste mesmo número, e fica em laranja nas Conversas até alguém responder.</p><p><b>Equipe + WhatsApp</b>: além disso, o morador recebe o contato para chamar direto (precisa de telefone).</p><p><b>Link do WhatsApp</b>: o morador só recebe o contato.</p><p><b>Quem atende</b>: com um nome escolhido, a conversa vai direto para essa pessoa, com aviso no celular.</p><p>Para tirar um contato, apague o nome e salve.</p></small></details>
  <input type="hidden" name="n" value="${base.contatos.length + (admin ? 1 : 0)}">
  ${admin ? `<div class="row" style="margin-top:10px"><button>Salvar contatos</button></div>` : '<p class="muted">Só administradores podem alterar.</p>'}
</form>`
      : '';

    // No condomínio o menu do WhatsApp é o fluxo próprio do Typebot (bem maior que o editor simples daqui):
    // o painel não edita nem publica por cima dele.
    const menuTypebot = `<div class="card"><h2>${icon('bot')} Menu do WhatsApp</h2>
<p class="muted" style="margin-top:-6px">Os botões do menu (regras, telefones, reservas, chamados…) são o fluxo do condomínio no Typebot. Quem toca num botão é respondido por ele; quem escreve livre fala com o assistente, se estiver ligado, ou com a equipe.</p>
${config.TYPEBOT_PUBLIC_ID ? `<small class="muted">Fluxo em uso: ${esc(config.TYPEBOT_PUBLIC_ID)}.</small>` : ''}</div>`;
    if (condominio) {
      const body = `<div class="wrap stack">${flash(req.query)}${status}${agente}${contatosCard}${baseCard}${menuTypebot}</div>`;
      return render(req, reply, { title: 'Assistente', active: 'bot', body });
    }
    const body = `<div class="wrap stack">${flash(req.query)}${agente}${status}${err}
<div class="botgrid">
<form id="bot-editor" class="card" method="post" action="/painel/bot">
  <h2>${icon('bot')} Fluxo do atendimento</h2>
  <p class="muted" style="margin-top:-6px"><small>Use *negrito*, _itálico_ e as variáveis {{nome}} e {{assunto}}. Ao terminar, o bot passa a conversa para a equipe (fica "sem dono" até alguém responder).</small></p>
  <label>1. Boas-vindas</label><textarea name="boasVindas" required ${dis}>${esc(f.boasVindas)}</textarea>
  <label>2. Pergunta do nome <span class="muted">(deixe vazio para usar o nome do WhatsApp)</span></label><input name="perguntaNome" value="${esc(f.perguntaNome)}" ${dis}>
  <label>3. Texto do menu</label><textarea name="textoMenu" required ${dis}>${esc(f.textoMenu)}</textarea>
  <label>4. Opções do menu <span class="muted">(até 10; até 3 aparecem como botões, mais que isso vira lista)</span></label>
  <div id="opts">${f.opcoes.map(optRow).join('')}</div>
  <template id="opt-tpl">${optRow(null)}</template>
  <input type="hidden" name="n" id="n-opts" value="${f.opcoes.length}">
  ${admin ? `<button type="button" class="sec sm" id="add-opt" style="margin-top:8px">${icon('plus')}Adicionar opção</button>` : ''}
  <label>5. Mensagem final</label><textarea name="mensagemFinal" required ${dis}>${esc(f.mensagemFinal)}</textarea>
  ${
    admin
      ? `<div class="row" style="margin-top:16px"><button name="acao" value="publicar" ${typebotEditavel() ? '' : 'disabled title="Configure TYPEBOT_API_TOKEN e TYPEBOT_ID"'}>${icon('rocket')}Salvar e publicar no Typebot</button>
  <button class="sec" name="acao" value="salvar">Só salvar rascunho</button></div><div style="margin-top:8px">${pub}</div>
  ${typebotEditavel() ? '' : `<div class="flash erro" style="margin-top:10px">${icon('info')}Para publicar pelo painel, configure TYPEBOT_API_TOKEN e TYPEBOT_ID no servidor.</div>`}
  <p class="muted"><small>Publicar substitui o fluxo do bot no Typebot pelo que está aqui.</small></p>`
      : `<p class="muted">Só administradores podem alterar o fluxo.</p>`
  }
</form>
<div><div class="phone"><div class="scr"><div class="bar2"><span class="av sm" style="--h:265">JX</span>JapaX Softwares</div><div class="chat" id="preview"></div></div></div>
<p class="muted" style="text-align:center"><small>Prévia de como o cliente vê no WhatsApp.</small></p></div>
</div></div>`;
    return render(req, reply, { title: 'Bot de atendimento', active: 'bot', body });
  });

  app.post<{ Body: Record<string, string> }>('/painel/bot', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    if (condominio) return back(reply, '/painel/bot', { erro: 'No condomínio o menu do WhatsApp é editado no Typebot.' });
    const b = req.body ?? {};
    const n = Math.min(Number(b.n) || 0, 10);
    const opcoes = [];
    for (let i = 0; i < n; i++) {
      const titulo = String(b[`titulo_${i}`] ?? '').trim();
      if (!titulo) continue;
      opcoes.push({ titulo, projetoId: Number(b[`projetoId_${i}`]) || null, resposta: String(b[`resposta_${i}`] ?? '') });
    }
    const p = fluxoSchema.safeParse({ boasVindas: b.boasVindas, perguntaNome: b.perguntaNome ?? '', textoMenu: b.textoMenu, opcoes, mensagemFinal: b.mensagemFinal });
    if (!p.success) {
      const i = p.error.issues[0];
      const campo: Record<string, string> = { boasVindas: 'Boas-vindas', textoMenu: 'Texto do menu', opcoes: 'Opções', mensagemFinal: 'Mensagem final', perguntaNome: 'Pergunta do nome' };
      return back(reply, '/painel/bot', { erro: `${campo[String(i.path[0])] ?? 'Fluxo'}: ${i.code === 'too_small' ? 'preencha este campo' : i.code === 'too_big' ? 'texto longo demais' : i.message}` });
    }
    const titulos = p.data.opcoes.map((o) => o.titulo.toLowerCase());
    if (new Set(titulos).size !== titulos.length) return back(reply, '/painel/bot', { erro: 'Duas opções têm o mesmo texto.' });

    const atual = await getFluxo();
    if (b.acao !== 'publicar') {
      await saveFluxo({ ...atual, fluxo: p.data });
      return back(reply, '/painel/bot', { ok: 'Rascunho salvo. Ele só vale para o bot depois de publicar.' });
    }
    try {
      await publicarNoTypebot(p.data, opts.typebotFetch);
    } catch (err) {
      await saveFluxo({ ...atual, fluxo: p.data, erro: (err as Error).message });
      return back(reply, '/painel/bot', { erro: `Salvo, mas não publicou: ${(err as Error).message}` });
    }
    await saveFluxo({ fluxo: p.data, publicadoEm: new Date().toISOString(), erro: null });
    return back(reply, '/painel/bot', { ok: 'Fluxo publicado! As próximas conversas já usam a versão nova.' });
  });

  app.post<{ Body: Record<string, string> }>('/painel/bot/agente', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const b = req.body ?? {};
    const atual = await getAgente();
    const novo = {
      ativo: b.acao === 'ligar' ? agenteConfigurado() : b.acao === 'desligar' ? false : atual.ativo,
      sobre: b.sobre != null ? String(b.sobre).trim().slice(0, 4000) : atual.sobre,
      instrucoes: b.instrucoes != null ? String(b.instrucoes).trim().slice(0, 4000) : atual.instrucoes,
      organizar: b.nome != null ? b.organizar === '1' : atual.organizar,
      modeloAtender: MODELOS.some((m) => m.id === b.modeloAtender) ? b.modeloAtender : atual.modeloAtender,
      modeloOrganizar: MODELOS.some((m) => m.id === b.modeloOrganizar) ? b.modeloOrganizar : atual.modeloOrganizar,
      esforco: ESFORCOS.some((e) => e.id === b.esforco) ? (b.esforco as typeof atual.esforco) : atual.esforco,
    };
    await saveAgente(novo);
    const nome = String(b.nome ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    if (nome) await query("UPDATE usuarios SET nome = $1 WHERE papel = 'agente'", [nome]);
    const ok = b.acao === 'ligar' ? 'Agente ligado: as próximas mensagens de conversas sem dono são respondidas por ele.' : b.acao === 'desligar' ? 'Agente desligado.' : 'Agente salvo.';
    return back(reply, '/painel/bot', { ok });
  });

  app.post<{ Body: Record<string, string> }>('/painel/bot/base', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    if (!condominio) return back(reply, '/painel/bot', { erro: 'Só no modo condomínio.' });
    const b = req.body ?? {};
    const atual = await getBase();
    if (b.acao === 'padrao') {
      await saveBase({ ...atual, conhecimento: null });
      return back(reply, '/painel/bot', { ok: 'O assistente voltou ao texto inicial.' });
    }
    const texto = String(b.conhecimento ?? '').replace(/\r\n/g, '\n').trim().slice(0, 20000);
    const senha = String(b.wifiSenha ?? '').trim().slice(0, 100);
    await saveBase({
      ...atual,
      conhecimento: b.conhecimento == null ? atual.conhecimento : texto === CONHECIMENTO_PADRAO.trim() ? null : texto,
      wifiRede: String(b.wifiRede ?? atual.wifiRede).trim().slice(0, 60) || 'MAX BURITI',
      wifiSenha: senha || atual.wifiSenha,
    });
    return back(reply, '/painel/bot', { ok: 'Salvo. O assistente já usa as informações novas.' });
  });

  app.post<{ Body: Record<string, string> }>('/painel/bot/contatos', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    if (!condominio) return back(reply, '/painel/bot', { erro: 'Só no modo condomínio.' });
    const b = req.body ?? {};
    const n = Math.min(Number(b.n) || 0, 60);
    const contatos: ContatoMenu[] = [];
    for (let i = 0; i < n; i++) {
      const nome = String(b[`nome_${i}`] ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
      if (!nome) continue;
      const telefone = String(b[`telefone_${i}`] ?? '').replace(/\D/g, '').slice(0, 20);
      if (telefone && telefone.length < 10) return back(reply, '/painel/bot', { erro: `Telefone de ${nome}: use DDD e número (ex.: 62 99999-0000).` });
      contatos.push({ nome, telefone: telefone && !telefone.startsWith('55') && telefone.length <= 11 ? `55${telefone}` : telefone, destino: b[`destino_${i}`] === 'link' ? 'link' : b[`destino_${i}`] === 'ambos' ? 'ambos' : 'equipe', alertar: b[`alertar_${i}`] === '1', responsavelId: Number(b[`resp_${i}`]) || null });
    }
    const atual = await getBase();
    // "modo" só vem do formulário do painel: sem ele, fica como está.
    await saveBase({ ...atual, contatos, soSindico: b.modo ? b.so_sindico === '1' : atual.soSindico });
    return back(reply, '/painel/bot', { ok: 'Contatos do menu salvos.' });
  });

  app.post('/painel/bot/ativo', async (req, reply) => {
    if (!requireAdmin(req, reply)) return;
    const ativo = await botAtivo();
    await setSetting('bot_ativo', !ativo);
    return back(reply, '/painel/bot', { ok: ativo ? 'Bot desligado: as mensagens vão direto para a equipe.' : 'Bot ligado.' });
  });
}
