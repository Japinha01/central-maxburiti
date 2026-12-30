import { config } from '../config.js';
import { one, query } from '../db.js';
import * as wa from '../whatsapp/client.js';
import { enviarAoMorador, nomeStatus } from './chamados.js';
import { displayName, logActivity, type Lead } from './leads.js';
import { enviarFormularioCadastro } from './moradores.js';
import { notificar } from './push.js';
import { getSetting, setSetting } from './settings.js';
import { moradorConfirmado, nomeVinculo } from './unidades.js';

/**
 * Etapa 6 (modo condomínio): o que o assistente sabe do condomínio, a senha do Wi-Fi (só para morador confirmado)
 * e os "Falar com…" do menu, que viram transferência para a equipe na mesma conversa.
 */

/**
 * Base de conhecimento inicial, tirada do comunicado de reformas, do menu do bot atual e do book do empreendimento
 * (docs/maxburiti/regras.md e condominio.md). A administração edita na tela Assistente. Sem telefones, sem senha do Wi-Fi
 * e sem o link do portal FastBuilt do síndico (tem notas fiscais e laudos; falta o síndico confirmar).
 */
export const CONHECIMENTO_PADRAO = `REFORMAS E OBRAS (comunicado da administração aos condôminos)
- Horário: só em horário comercial. Segunda a sexta, das 08h às 18h; sábados, das 08h às 12h. Domingos e feriados: não é permitido.
- Materiais guardados na vaga de garagem: sobre pallets e cobertos com lona ou material parecido. Guardar de forma inadequada pode gerar notificação ao responsável.
- Não precisa de ART/RRT: armários planejados, móveis, rebaixamento de teto sem mexer em pontos elétricos.
- ART/RRT obrigatória (profissional habilitado): troca de pisos, modificação de bancadas, balcões em alvenaria, rebaixamento de teto com alteração de pontos elétricos ou com projeto de iluminação, alteração de pontos elétricos, alteração de pontos hidráulicos. A ART/RRT vai com os projetos para o e-mail residencialmaxburiti@gmail.com.
- Proibido: quebrar, remover ou alterar paredes das unidades; quebrar parede para nicho embutido no banheiro. Só é permitido nicho de sobrepor.
- Rede elétrica das unidades: chuveiro de até 7.500 W e ar-condicionado de até 9.000 BTUs. Acima disso precisa adequar a rede da unidade, e qualquer alteração desse tipo faz perder automaticamente a garantia elétrica do imóvel.
- O regulamento completo de obras em PDF está no menu: Gestão e Serviços → Regras de Reformas/Obras.

TAXAS, BOLETOS E RESERVAS
- Tudo pelo app oficial Support (baixar e fazer cadastro ou login).
- Boletos: no app, em Boletos. Prestação de contas: em Documentos.
- Débitos abertos há mais de 45 dias: tratar com o setor de cobrança (passe para a equipe).
- Reserva do salão de festas e da churrasqueira: só pelo app Support, em Reserva de Espaços (reservar ou cancelar).
- Salão de festas: capacidade para 36 pessoas sentadas.

CONCESSIONÁRIAS
- Água: individualizada. Cada unidade paga só o que consome.
- Energia (Equatorial): pedir a ligação com documento de identificação e o contrato de compra e venda ou de locação. Padrão bifásico. A ligação sai em até 5 dias úteis depois da aprovação.
- Gás: depois de instalar o medidor, seguir o passo a passo em PDF para cadastrar a unidade. Há 3 fornecedores indicados; os contatos e o PDF estão no menu: Gestão e Serviços → Concessionárias → Serviço de Gás.

PORTARIA E ACESSO
- Portaria remota pelo app Advisor Portaria (Android e iOS). O passo a passo com imagens está no menu: Acesso e Garagem → Portaria Remota.
- Vaga de garagem: quem tem apartamento no cadastro recebe a vaga direto; os outros informam torre e apartamento no formulário (ferramenta enviar_formulario, tipo vaga).
- Garagem em três pavimentos: SS1 (subsolo), Térreo e PG1. Há 3 vagas de visitantes no térreo (1 PCD).

CHAMADOS E ASSISTÊNCIA TÉCNICA
- Problema em área comum (elevador, portão, iluminação, limpeza, piscina etc.): abrir chamado pelo formulário (ferramenta enviar_formulario, tipo chamado). O morador recebe um protocolo e é avisado aqui quando houver novidade.
- Problema dentro do apartamento (garantia da obra): assistência técnica da construtora (Vega + Trinus), pelo portal do cliente ${config.CONDOMINIO_PORTAL_CONSTRUTORA}, com fotos ou vídeos e um relato detalhado. Também pode abrir o chamado pelo formulário, marcando "Minha unidade".

O CONDOMÍNIO
- ${config.CONDOMINIO_NOME}: Av. Francisco de Melo, Setor Vila Rosa, Goiânia (GO), em frente à 2ª etapa do Parque Cascavel.
- 192 apartamentos: Torre A e Torre B, 12 andares, 8 apartamentos por andar.
- Áreas comuns: piscina adulto, piscina infantil e deck molhado, espaço fitness com varanda, gourmet/snooker, sala de jogos, churrasqueiras, salão de festas, playground, ateliê kids, coworking, praça, bicicletários, minimercado 24 h e sala de delivery.
- Wi-Fi das áreas comuns: rede "MAX BURITI". A senha só vai para morador com cadastro confirmado (ferramenta enviar_wifi).
- Grupos do WhatsApp do condomínio (grupo aberto dos moradores e grupo oficial de avisos): os links estão no menu, em Comunicação e Suporte → Grupos do Condomínio.`;

export interface BaseCondominio {
  /** null = ainda usa o texto padrão (CONHECIMENTO_PADRAO). */
  conhecimento: string | null;
  wifiRede: string;
  wifiSenha: string;
  /** Contatos dos "Falar com…" do menu, alteráveis na tela Assistente. */
  contatos: ContatoMenu[];
  /**
   * Só o Síndico atende pela Central. Os outros setores ficam cadastrados, mas desativados: quem os procura é avisado
   * e a conversa continua com o bot, em vez de parar numa fila sem ninguém. Desligar no painel reativa as equipes.
   */
  soSindico: boolean;
}

/**
 * Um "Falar com…" do menu. equipe = a conversa passa para a equipe na Central; link = o morador recebe o link do WhatsApp
 * (com o telefone daqui ou, se vazio, o que está no Typebot); ambos = passa para a equipe e o morador também recebe o
 * contato do WhatsApp, para chamar direto se preferir. alertar = a equipe recebe aviso no painel e push.
 */
export type DestinoContato = 'equipe' | 'link' | 'ambos';
/** Contato resolvido: "indisponivel" = setor desativado (só o Síndico atende). */
export interface ContatoResolvido {
  destino: DestinoContato | 'indisponivel';
  nome: string;
  telefone: string;
  alertar: boolean;
  responsavelId: number | null;
}

export interface ContatoMenu {
  nome: string;
  telefone: string;
  destino: DestinoContato;
  alertar: boolean;
  /** Pessoa da equipe que atende este setor (ex.: o zelador): a conversa já vai para ela, com aviso no celular. */
  responsavelId?: number | null;
}

const eq = (nome: string): ContatoMenu => ({ nome, telefone: '', destino: 'equipe', alertar: true });
const lk = (nome: string): ContatoMenu => ({ nome, telefone: '', destino: 'link', alertar: false });
export const CONTATOS_PADRAO: ContatoMenu[] = [
  ...['Síndico', 'Subsíndico', 'Administração', 'Zelador', 'Jurídico', 'Financeiro', 'Portaria'].map(eq),
  ...['Portaria remota', 'Nayane', 'Responsável pelo app Support', 'Caio', 'Roni', 'Walisson'].map(lk),
];

const BASE_VAZIA: BaseCondominio = { conhecimento: null, wifiRede: 'MAX BURITI', wifiSenha: '', contatos: CONTATOS_PADRAO, soSindico: true };

export async function getBase(): Promise<BaseCondominio> {
  return { ...BASE_VAZIA, ...(await getSetting<Partial<BaseCondominio>>('condominio_base', {})) };
}

export async function saveBase(b: BaseCondominio) {
  await setSetting('condominio_base', b);
}

export const conhecimentoAtual = (b: BaseCondominio) => (b.conhecimento ?? CONHECIMENTO_PADRAO).trim();

// ---------------------------------------------------------------- Wi-Fi

/** Botão "Wi-Fi do Condomínio" do menu: a Central responde (o Typebot mandava a senha para qualquer número). */
export const BOTAO_WIFI = /^\s*wi-?fi\s+do\s+condom[ií]nio\s*$/i;

export type ResultadoWifi = 'enviada' | 'cadastro' | 'aguardando' | 'sem_senha';

/**
 * Manda a senha do Wi-Fi só para quem tem apartamento confirmado pela equipe.
 * Quem não tem cadastro recebe o formulário; quem fez e está a confirmar fica sabendo que falta a administração.
 * A senha não fica gravada na conversa (o painel e o assistente veem só "senha enviada").
 */
export async function enviarWifi(lead: Lead, opts: { botaoMenu?: boolean } = {}): Promise<ResultadoWifi> {
  const l = (await one<Lead>('SELECT * FROM leads WHERE id = $1', [lead.id])) ?? lead;
  const base = await getBase();
  const enviar = async (corpo: string, registro = corpo) => {
    if (opts.botaoMenu) await enviarAoMorador(l, `${registro}\n[opções: Voltar ao menu]`, () => wa.sendButtons(l.wa_id, corpo, ['Voltar ao menu']), { direcao: 'automacao', tipo: 'interactive' });
    else await enviarAoMorador(l, registro, () => wa.sendText(l.wa_id, corpo), { direcao: 'automacao' });
  };
  if (moradorConfirmado(l)) {
    if (!base.wifiSenha.trim()) {
      await enviar('A senha do Wi-Fi ainda não foi cadastrada na Central. Fale com a administração por aqui mesmo.');
      return 'sem_senha';
    }
    const rede = base.wifiRede.trim() || 'MAX BURITI';
    await enviar(`📶 *Wi-Fi do condomínio*\n\n*Rede:* ${rede}\n*Senha:* ${base.wifiSenha.trim()}`, `📶 Wi-Fi do condomínio: rede ${rede}, senha enviada (só para morador confirmado).`);
    await logActivity(l.id, 'wifi', 'Senha do Wi-Fi enviada');
    return 'enviada';
  }
  if (l.unidade_id) {
    await enviar('A senha do Wi-Fi é só para moradores com cadastro confirmado. O seu cadastro já chegou e está esperando a administração confirmar. Assim que confirmar, é só pedir de novo.');
    return 'aguardando';
  }
  const corpo = 'A senha do Wi-Fi é só para moradores cadastrados. Faça seu cadastro (menos de 1 minuto); depois que a administração confirmar, é só pedir de novo.';
  if (config.WA_FLOW_CADASTRO_ID) await enviarFormularioCadastro(l, corpo);
  else await enviar('A senha do Wi-Fi é só para moradores cadastrados. Fale com a administração por aqui mesmo para fazer seu cadastro.');
  return 'cadastro';
}

// ---------------------------------------------------------------- "Falar com…" do menu

/** O Typebot manda o contato como texto JSON ({"type":"contact","name":"Sindico","phone":"…"}), que o Make virava vCard. */
export function lerCartaoTypebot(texto: string): { nome: string; telefone: string } | null {
  const t = texto.trim();
  if (!t.startsWith('{') || !t.endsWith('}')) return null;
  try {
    const j = JSON.parse(t);
    return j?.type === 'contact' ? { nome: String(j.name ?? '').trim().slice(0, 60), telefone: String(j.phone ?? '').replace(/\D/g, '').slice(0, 20) } : null;
  } catch {
    return null;
  }
}

/** Nome do cartão do Typebot para o morador e para a equipe ("SubSindico" → "Subsíndico"). */
export function nomeSetor(nome: string): string {
  const n = nome.toLowerCase().replace(/[^a-zà-ú]/g, '');
  const conhecidos: [RegExp, string][] = [
    [/^subs[ií]ndico/, 'Subsíndico'],
    [/^s[ií]ndico/, 'Síndico'],
    [/^portariaremota/, 'Portaria remota'],
    [/^portaria/, 'Portaria'],
    [/^zelador/, 'Zelador'],
    [/^jur[ií]dico/, 'Jurídico'],
    [/^financeiro/, 'Financeiro'],
    [/^administra/, 'Administração'],
    [/^suport/, 'Responsável pelo app Support'],
  ];
  return conhecidos.find(([r]) => r.test(n))?.[1] ?? (nome.trim() || 'Equipe');
}

const ehSindico = (nome: string) => nomeSetor(nome) === 'Síndico';

/** Quem atende como Síndico (linha "Síndico" dos Contatos do menu), se só ele atende e tem login ativo. */
export async function sindicoResponsavel(): Promise<{ id: number; nome: string } | undefined> {
  const base = await getBase();
  const id = base.soSindico ? base.contatos.find((c) => ehSindico(c.nome))?.responsavelId : null;
  return id ? one<{ id: number; nome: string }>("SELECT id, nome FROM usuarios WHERE id = $1 AND ativo AND papel <> 'agente'", [id]) : undefined;
}

const chave = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Para onde vai o cartão do Typebot, conforme o contato cadastrado no painel (pelo nome, sem acento e sem espaço).
 * Contato não cadastrado vai como link se o Typebot tiver o telefone; senão, para a equipe com alerta.
 * Link sem telefone (nem no painel, nem no Typebot) também vai para a equipe; "ambos" sem telefone vira só equipe.
 * Com "só o Síndico atende", o que iria para outra equipe fica indisponível (ou vai como link, se o painel tem "Equipe + WhatsApp" com telefone).
 */
export async function destinoCartao(c: { nome: string; telefone: string }): Promise<ContatoResolvido> {
  const chaves = [chave(c.nome), chave(nomeSetor(c.nome))];
  const base = await getBase();
  const cad = base.contatos.find((x) => chaves.includes(chave(x.nome)) || chaves.includes(chave(nomeSetor(x.nome))));
  const nome = cad?.nome || nomeSetor(c.nome);
  const destino = cad?.destino ?? 'link';
  // Botão respondido pela Central não traz o telefone do Typebot: usa o último que já foi enviado para este contato.
  const telefone = (cad?.telefone || c.telefone || (cad && destino !== 'equipe' ? await ultimoTelefone(nome) : '')).replace(/\D/g, '');
  const alertar = cad ? cad.alertar : true;
  const responsavelId = cad?.responsavelId ?? null;
  return { destino: regraDestino(nome, destino, telefone.length >= 10, base.soSindico), nome, telefone, alertar, responsavelId };
}

/** Telefone do último cartão de contato mandado com este nome (ver enviarContato). */
async function ultimoTelefone(nome: string): Promise<string> {
  const r = await one<{ texto: string }>("SELECT texto FROM mensagens WHERE tipo = 'contacts' AND direcao = 'automacao' AND starts_with(texto, $1) ORDER BY id DESC LIMIT 1", [`[contato] 📞 *${nome}*\n`]);
  return r?.texto.match(/wa\.me\/(\d+)/)?.[1] ?? '';
}

function regraDestino(nome: string, destino: DestinoContato, temTelefone: boolean, soSindico: boolean): ContatoResolvido['destino'] {
  if (soSindico && !ehSindico(nome)) return destino !== 'equipe' && temTelefone ? 'link' : 'indisponivel';
  return destino !== 'equipe' && temTelefone ? destino : 'equipe';
}

/** Situação do contato para mostrar no painel. Link sem telefone aqui conta como link: o telefone vem do Typebot. */
export const resolverContato = (c: ContatoMenu, soSindico: boolean) => regraDestino(c.nome, c.destino, c.destino === 'link' || c.telefone.length >= 10, soSindico);

/** Texto do contato como link (registro no painel e plano B se o cartão de contato falhar). */
export const textoLinkContato = (c: { nome: string; telefone: string }) => `📞 *${c.nome}*\nToque para conversar no WhatsApp: https://wa.me/${c.telefone}`;

/** Manda o contato como cartão (vCard) do WhatsApp; se a Meta recusar, vai o link wa.me. */
export async function enviarContato(lead: Lead, c: { nome: string; telefone: string }) {
  const registro = `[contato] ${textoLinkContato(c)}`;
  const r = await enviarAoMorador(lead, registro, () => wa.sendContact(lead.wa_id, { nome: c.nome, telefone: c.telefone, empresa: config.CONDOMINIO_NOME }), { direcao: 'automacao', tipo: 'contacts' });
  if (!r.ok) {
    const t = textoLinkContato(c);
    await enviarAoMorador(lead, t, () => wa.sendText(lead.wa_id, t), { direcao: 'automacao' });
  }
}

/** Aviso no painel (e push) para os administradores. */
async function alertarEquipe(lead: Lead, texto: string, titulo: string, exceto?: number) {
  const rec = await query<{ usuario_id: number }>(
    "INSERT INTO avisos (usuario_id, lead_id, texto) SELECT id, $1, $2 FROM usuarios WHERE ativo AND papel = 'admin' AND id IS DISTINCT FROM $3 RETURNING usuario_id",
    [lead.id, texto, exceto ?? null],
  );
  void notificar({ tipo: 'avisos', leadId: lead.id, usuarios: rec.map((r) => r.usuario_id), titulo, corpo: texto, url: `/painel/conversas?lead=${lead.id}` });
}

/** Aviso no painel (e push) só para a pessoa que atende o setor pedido. */
export async function avisarResponsavel(lead: Lead, usuarioId: number, titulo: string, texto: string) {
  await query('INSERT INTO avisos (usuario_id, lead_id, texto) VALUES ($1, $2, $3)', [usuarioId, lead.id, texto]);
  void notificar({ tipo: 'avisos', leadId: lead.id, usuarios: [usuarioId], titulo, corpo: texto, url: `/painel/conversas?lead=${lead.id}` });
}

/** Morador recebeu o link de um contato: fica registrado na conversa e, se marcado, a equipe é alertada. */
export async function registrarLinkContato(lead: Lead, c: { nome: string; alertar: boolean }) {
  const texto = `Recebeu pelo menu o contato de: ${c.nome}`;
  await logActivity(lead.id, 'contato', texto);
  if (c.alertar) await alertarEquipe(lead, texto, `${displayName(lead)} pediu contato`);
}

/** Botão que tira o morador da fila da equipe e volta ao menu do bot na hora. */
export const BOTAO_VOLTAR_MENU = 'Voltar ao menu';
export const PEDE_VOLTAR_MENU = /^\s*voltar\s+(ao|para\s+o)\s+menu\s*$/i;

/** Mensagem com o botão "Voltar ao menu" (vai no fim de toda transferência para a equipe). */
export async function enviarComVoltarMenu(lead: Lead, corpo: string) {
  await enviarAoMorador(lead, `${corpo}\n[opções: ${BOTAO_VOLTAR_MENU}]`, () => wa.sendButtons(lead.wa_id, corpo, [BOTAO_VOLTAR_MENU]), { direcao: 'automacao', tipo: 'interactive' });
}

const SE_NAO_QUISER_ESPERAR = 'Se não quiser esperar, toque em *Voltar ao menu* e o atendimento automático volta na hora.';
/** Vai depois da despedida do assistente quando ele passa a conversa para a equipe. */
export const aguardeOuMenu = (soSindico: boolean) => `⏳ ${soSindico ? 'O síndico já foi avisado' : 'A equipe já foi avisada'} e responde aqui mesmo, nesta conversa. ${SE_NAO_QUISER_ESPERAR}`;

/** Setor desativado: o morador fica sabendo na hora e escolhe entre o síndico e o menu. A conversa não entra em fila. */
export const BOTAO_SINDICO = 'Falar com o Síndico';
async function avisarIndisponivel(lead: Lead, setor: string) {
  await query('DELETE FROM bot_sessoes WHERE lead_id = $1', [lead.id]);
  const corpo = `No momento, *${setor}* não está atendendo por aqui.\n\nSe precisar, fale com o síndico ou volte ao menu.`;
  const opcoes = [BOTAO_SINDICO, BOTAO_VOLTAR_MENU];
  await enviarAoMorador(lead, `${corpo}\n[opções: ${opcoes.join(' | ')}]`, () => wa.sendButtons(lead.wa_id, corpo, opcoes), { direcao: 'automacao', tipo: 'interactive' });
  await logActivity(lead.id, 'contato', `Procurou pelo menu: ${setor} (desativado; só o Síndico atende)`);
}

/** Contato que não é só um link: passa para quem atende ou avisa que o setor está desativado. */
export async function atenderContato(lead: Lead, d: ContatoResolvido) {
  if (d.destino === 'indisponivel') return avisarIndisponivel(lead, d.nome);
  return transferirPorMenu(lead, d.nome, d.alertar, d.responsavelId, d.destino === 'ambos' ? d.telefone : undefined);
}

/**
 * "Falar com Administração / Zelador / Jurídico / Financeiro / Portaria…" não manda mais cartão de contato:
 * a conversa passa para a equipe, no mesmo número, e o bot e o assistente param de responder.
 * A mensagem leva o botão "Voltar ao menu", que devolve o morador ao bot na hora.
 * Com telefoneWhatsApp (contato "Equipe + WhatsApp"), o morador também recebe o contato para chamar direto no WhatsApp.
 */
export async function transferirPorMenu(lead: Lead, setor: string, alertar = true, responsavelId?: number | null, telefoneWhatsApp?: string) {
  const resp = responsavelId ? await one<{ id: number; nome: string }>("SELECT id, nome FROM usuarios WHERE id = $1 AND ativo AND papel <> 'agente'", [responsavelId]) : undefined;
  const primeiro = resp?.nome.trim().split(/\s+/)[0];
  const quem = primeiro ? `${setor} · ${primeiro}` : setor;
  const soSindico = ehSindico(setor) && (await getBase()).soSindico;
  const chamei = soSindico ? `Certo! Já chamei o síndico${primeiro ? ` (${primeiro})` : ''}.` : `Certo! Já chamei a equipe (${quem}).`;
  if (telefoneWhatsApp) await enviarContato(lead, { nome: setor, telefone: telefoneWhatsApp });
  const ouWhatsApp = telefoneWhatsApp ? `\n\n📞 Se preferir, toque no contato acima para chamar ${setor === 'Síndico' ? 'o síndico' : setor} direto no WhatsApp.` : '';
  await enviarComVoltarMenu(lead, `${chamei}\n\n⏳ É só aguardar: ${soSindico ? 'ele' : 'alguém'} responde aqui mesmo, nesta conversa.${ouWhatsApp} ${SE_NAO_QUISER_ESPERAR}`);
  await query(
    'UPDATE leads SET repasse_pausado = true, responsavel_id = COALESCE($2, responsavel_id), pedido_setor = $3, pedido_em = now(), atualizado_em = now() WHERE id = $1',
    [lead.id, resp?.id ?? null, quem],
  );
  await query('DELETE FROM bot_sessoes WHERE lead_id = $1', [lead.id]);
  const texto = (resp ? `Pediu pelo menu para falar com: ${setor} (foi direto para ${resp.nome})` : `Pediu pelo menu para falar com: ${setor}`) + (telefoneWhatsApp ? ' e recebeu o contato do WhatsApp' : '');
  await logActivity(lead.id, 'transferencia', texto);
  if (resp) await avisarResponsavel(lead, resp.id, `🙋 ${displayName(lead)} quer falar com você (${setor})`, texto);
  if (alertar) await alertarEquipe(lead, texto, `🙋 Pediu ${quem}: ${displayName(lead)}`, resp?.id);
}

/**
 * Morador na fila da equipe tocou em "Voltar ao menu": sai da fila, o bot volta a responder e a sessão recomeça (menu inicial).
 * Devolve o lead atualizado.
 */
export async function voltarAoMenu<T extends Lead>(lead: T): Promise<T> {
  await query('UPDATE leads SET repasse_pausado = false, responsavel_id = NULL, pedido_setor = NULL, pedido_em = NULL, atualizado_em = now() WHERE id = $1', [lead.id]);
  await query('DELETE FROM bot_sessoes WHERE lead_id = $1', [lead.id]);
  await logActivity(lead.id, 'repasse', 'Morador tocou em "Voltar ao menu": saiu da fila e o bot voltou');
  return { ...lead, repasse_pausado: false, responsavel_id: null, pedido_setor: null, pedido_em: null };
}

/**
 * Botões do menu do Typebot que estão ligados à tela errada ("Falar com o Zelador" manda o contato da portaria,
 * "Falar com o Jurídico" manda o da cobrança). A Central responde esses com o setor certo, sem chamar o Typebot.
 */
const BOTOES_SETOR: [RegExp, string][] = [
  [/^\s*falar\s+com\s+(o\s+)?zelador\s*$/i, 'Zelador'],
  [/^\s*falar\s+com\s+(o\s+)?s[ií]ndico\s*$/i, 'Síndico'], // botão da própria Central (setor desativado)
  [/^\s*falar\s+com\s+(o\s+)?jur[ií]dico\s*$/i, 'Jurídico'],
];
export const setorDoBotao = (texto: string) => BOTOES_SETOR.find(([r]) => r.test(texto))?.[1];

export async function falarComSetor(lead: Lead, setor: string) {
  const d = await destinoCartao({ nome: setor, telefone: '' });
  if (d.destino !== 'link') return atenderContato(lead, d);
  await query('DELETE FROM bot_sessoes WHERE lead_id = $1', [lead.id]);
  await enviarContato(lead, d);
  await registrarLinkContato(lead, d);
  await enviarComVoltarMenu(lead, '👆 Toque no contato acima para conversar no WhatsApp ou salvar o número.');
}

// ---------------------------------------------------------------- contexto do morador para o assistente

/** Ficha do morador para o assistente: apartamento, cadastro e chamados. Vai para a IA, nunca para o morador. */
export async function contextoMorador(lead: Lead): Promise<string> {
  const ap = lead.unidade_id ? await one<{ torre: string; numero: string; vaga: string | null }>('SELECT torre, numero, vaga FROM unidades WHERE id = $1', [lead.unidade_id]) : undefined;
  const chamados = await query<{ protocolo: string; categoria: string; status: string; local: string | null; criado_em: Date }>(
    'SELECT protocolo, categoria, status, local, criado_em FROM chamados WHERE lead_id = $1 ORDER BY id DESC LIMIT 5',
    [lead.id],
  );
  const notas = await query<{ texto: string; autor: string | null }>(
    `SELECT * FROM (SELECT m.id, m.texto, u.nome AS autor FROM mensagens m LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.lead_id = $1 AND m.direcao = 'nota' ORDER BY m.id DESC LIMIT 5) x ORDER BY id`,
    [lead.id],
  );
  const data = (d: Date) => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  const cadastro = !ap ? 'sem cadastro (não informou o apartamento)' : moradorConfirmado(lead) ? 'confirmado pela administração' : 'feito pelo morador, esperando a administração confirmar';
  const linhas = [
    `Nome: ${lead.nome || '(vazio)'}${lead.nome_perfil ? ` (nome no WhatsApp: ${lead.nome_perfil})` : ''}`,
    `Apartamento: ${ap ? `Torre ${ap.torre} · Apto ${ap.numero}${lead.vinculo ? ` (${nomeVinculo(lead.vinculo)})` : ''}` : '(não informado)'}`,
    `Cadastro: ${cadastro}`,
    chamados.length
      ? `Chamados recentes:\n${chamados.map((c) => `- ${c.protocolo} · ${c.categoria}${c.local ? ` · ${c.local}` : ''} · ${nomeStatus(c.status)} · aberto em ${data(c.criado_em)}`).join('\n')}`
      : 'Chamados: nenhum',
    `Observações da equipe: ${lead.observacoes?.trim() || '(vazio)'}`,
  ];
  const ns = notas.map((n) => `- ${n.autor ?? 'equipe'}: ${n.texto?.trim()}`).join('\n');
  return `${linhas.join('\n')}${ns ? `\nNotas internas recentes:\n${ns}` : ''}`;
}
