import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { one, query } from '../db.js';
import * as wa from '../whatsapp/client.js';
import { getSetting, setSetting } from './settings.js';
import { addNote, displayName, etiquetar, funilEquipe, logActivity, moveLead, recordOutgoing, setNaoLead, type Lead } from './leads.js';
import { notificar } from './push.js';
import { registrarUso } from './ia-uso.js';
import { condominio } from '../perfil.js';
import { aguardeOuMenu, avisarResponsavel, contextoMorador, conhecimentoAtual, enviarComVoltarMenu, enviarWifi, getBase, sindicoResponsavel } from './assistente.js';
import { enviarFormularioChamado } from './chamados.js';
import { consultarVaga, enviarCadastroPedido } from './moradores.js';
import { handleWithTypebot, resetBotSession, typebotEnabled } from './typebot.js';

/**
 * Agente de IA (Claude) que atende o WhatsApp como um membro da equipe.
 * Responde só com o que está na base de conhecimento dos projetos; fora disso, passa para a equipe.
 * O laço do agente roda aqui dentro do CRM, a cada mensagem recebida.
 */

export interface AgenteConfig {
  ativo: boolean;
  sobre: string; // quem é a empresa, tom de voz
  instrucoes: string; // regras extras
  organizar: boolean; // organiza sozinha a ficha das conversas da equipe
  modeloAtender: string; // modelo que conversa com o cliente
  modeloOrganizar: string; // modelo que só preenche a ficha (tarefa simples: o mais barato serve)
  esforco: Esforco; // quanto ela pensa antes de responder ao cliente
}

export type Esforco = 'low' | 'medium' | 'high';
/** Modelos que dá para escolher no painel, do mais caro para o mais barato (preço por milhão de tokens de entrada/saída). */
export const MODELOS: { id: string; nome: string; preco: string }[] = [
  { id: 'claude-opus-5-5', nome: 'Opus 5.5 (mais caprichado)', preco: 'US$ 4 / US$ 20' },
  { id: 'claude-sonnet-5-5', nome: 'Sonnet 5.5 (equilibrado)', preco: 'US$ 2 / US$ 10' },
  { id: 'claude-haiku-5-5', nome: 'Haiku 5.5 (mais barato)', preco: 'US$ 0,10 / US$ 0,50' },
];
export const ESFORCOS: { id: Esforco; nome: string }[] = [
  { id: 'low', nome: 'Baixo (mais barato, respostas rápidas)' },
  { id: 'medium', nome: 'Médio' },
  { id: 'high', nome: 'Alto (pensa mais, gasta mais)' },
];
const modeloValido = (m: unknown, padrao: string) => (MODELOS.some((x) => x.id === m) ? String(m) : padrao);
const esforcoValido = (e: unknown): Esforco => (e === 'low' || e === 'high' ? e : 'medium');

/** Parâmetros comuns da chamada: o Haiku não tem fallback no servidor (a API recusa o parâmetro). */
function chamada(modelo: string, esforco: Esforco) {
  return {
    model: modelo,
    thinking: { type: 'adaptive' as const },
    output_config: { effort: esforco },
    ...(modelo.startsWith('claude-haiku') ? {} : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
  };
}

const PADRAO: AgenteConfig = {
  ativo: false,
  sobre: condominio
    ? `Assistente virtual da administração do ${config.CONDOMINIO_NOME}, em Goiânia (GO). Tom educado, simples e acolhedor.`
    : 'A JapaX Softwares cria sistemas, automações e painéis sob medida.',
  instrucoes: '',
  organizar: true,
  modeloAtender: 'claude-sonnet-5-5',
  modeloOrganizar: 'claude-haiku-5-5',
  esforco: 'low',
};

export const agenteConfigurado = () => Boolean(config.ANTHROPIC_API_KEY);

export async function getAgente(): Promise<AgenteConfig> {
  const c = { ...PADRAO, ...(await getSetting<Partial<AgenteConfig>>('agente', {})) };
  // AGENTE_MODELO no servidor só vale como padrão de quem nunca escolheu no painel.
  return { ...c, modeloAtender: modeloValido(c.modeloAtender, PADRAO.modeloAtender), modeloOrganizar: modeloValido(c.modeloOrganizar, PADRAO.modeloOrganizar), esforco: esforcoValido(c.esforco) };
}

export async function saveAgente(a: AgenteConfig) {
  await setSetting('agente', a);
}

export async function agenteAtivo(): Promise<boolean> {
  return agenteConfigurado() && (await getAgente()).ativo;
}

export async function agenteUsuario(): Promise<{ id: number; nome: string } | undefined> {
  return one<{ id: number; nome: string }>("SELECT id, nome FROM usuarios WHERE papel = 'agente' ORDER BY id LIMIT 1");
}

// ---------------------------------------------------------------- cliente (trocável nos testes)

/** Só o pedaço do SDK que usamos, para os testes poderem injetar um falso. */
export interface AgenteClient {
  beta: { messages: { create(params: any): Promise<any> } };
}

let clienteInjetado: AgenteClient | undefined;
let clienteReal: AgenteClient | undefined;
export function setAgenteClient(c: AgenteClient | undefined) {
  clienteInjetado = c;
}
function cliente(): AgenteClient {
  if (clienteInjetado) return clienteInjetado;
  clienteReal ??= new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }) as unknown as AgenteClient;
  return clienteReal;
}

// ---------------------------------------------------------------- contexto

interface ProjetoCtx {
  id: number;
  nome: string;
  tipo: string;
  conhecimento: string | null;
  imagens: { id: number; legenda: string }[];
  etapas: { id: number; nome: string }[];
}

async function projetosCtx(): Promise<ProjetoCtx[]> {
  const ps = await query<{ id: number; nome: string; tipo: string; conhecimento: string | null }>('SELECT id, nome, tipo, conhecimento FROM projetos WHERE NOT arquivado ORDER BY ordem, id');
  const imgs = await query<{ id: number; projeto_id: number; legenda: string }>('SELECT id, projeto_id, legenda FROM projeto_imagens ORDER BY ordem, id');
  const ets = await query<{ id: number; projeto_id: number; nome: string }>("SELECT id, projeto_id, nome FROM etapas WHERE tipo = 'aberta' ORDER BY ordem, id");
  return ps.map((p) => ({
    ...p,
    imagens: imgs.filter((i) => i.projeto_id === p.id).map(({ id, legenda }) => ({ id, legenda })),
    etapas: ets.filter((e) => e.projeto_id === p.id).map(({ id, nome }) => ({ id, nome })),
  }));
}

export function montarSistema(cfg: AgenteConfig, nome: string, projetos: ProjetoCtx[]): string {
  // Funis da equipe não são produto: o cliente não ouve falar deles; a conversa cai lá quando você transfere.
  const blocos = projetos
    .filter((p) => p.tipo !== 'equipe')
    .map((p) => {
      const imgs = p.imagens.length ? p.imagens.map((i) => `  - imagem ${i.id}: ${i.legenda || '(sem legenda)'}`).join('\n') : '  (nenhuma imagem cadastrada)';
      const ets = p.etapas.map((e) => `${e.nome} (etapa ${e.id})`).join(' → ') || '(sem etapas)';
      return `<projeto id="${p.id}" nome="${p.nome}">\n${p.conhecimento?.trim() || '(sem informações cadastradas)'}\nImagens de exemplo:\n${imgs}\nEtapas do funil, em ordem: ${ets}\n</projeto>`;
    })
    .join('\n\n');

  return `Você é ${nome}, atendente virtual que responde clientes no WhatsApp da empresa. Escreva em português do Brasil, de forma natural, curta e simpática, como uma pessoa da equipe digitando no WhatsApp: respostas curtas, sem listas longas, sem títulos e sem markdown além de *negrito* quando ajudar. Separe ideias diferentes com uma linha em branco: cada parágrafo vira uma mensagem separada no WhatsApp, então mantenha cada um com 1 ou 2 frases e use no máximo 2 parágrafos por resposta (cada mensagem enviada tem custo).

Sobre a empresa:
${cfg.sobre.trim() || PADRAO.sobre}

Tudo o que você sabe sobre os projetos e produtos está abaixo. Responda apenas com base nessas informações. Se a pessoa perguntar algo que não está aqui (preço não informado, prazo, condição especial, assunto técnico que você não tem como confirmar, reclamação, pedido para falar com alguém), não invente nem estime: diga que vai chamar alguém da equipe e use a ferramenta transferir_para_equipe. Errar uma informação para um cliente é pior do que passar a conversa adiante.

${blocos || '(nenhum projeto cadastrado)'}

Como agir:
- No começo, não apresente nem liste os projetos. Cumprimente e pergunte o que a pessoa procura ou qual problema quer resolver, como uma conversa de quem quer entender a necessidade. Se a mensagem for vaga (um "oi", um "?"), pergunte em uma frase como pode ajudar.
- Só fale de um projeto quando o que a pessoa contou apontar para ele, e fale apenas desse. Se ela perguntar diretamente o que a empresa oferece, aí sim pode resumir os projetos.
- Se nenhum projeto atender o que ela precisa, não force um encaixe: diga que a JapaX também desenvolve soluções sob medida e que vai chamar a equipe de desenvolvimento para avaliar a melhor opção para ela. Pegue o nome e um resumo da necessidade, e use transferir_para_equipe com esse resumo.
- Mantenha a ficha do cliente em dia com atualizar_lead, como um vendedor faria no CRM: quando o projeto ficar claro, e de novo sempre que a conversa avançar de etapa ou você descobrir algo útil (nome, empresa, tamanho, valor estimado). Não precisa chamar a cada mensagem.
- Etapas: avance o card conforme a conversa. Ao entender a necessidade e o interesse, vá para a etapa de conversa; ao apresentar preço ou proposta que serve para a pessoa, vá para a de proposta; se ela começou um teste, pediu condições ou está decidindo, vá para a de negociação. Nunca volte etapas e nunca marque como fechado ou perdido: isso é com a equipe.
- Valor estimado é o valor mensal em reais calculado pelos preços da base (ex.: 150 empresas a R$ 1 = 150). A anotação vira uma nota interna na conversa (o cliente não vê): escreva quando houver algo novo, com um resumo curto e útil para a equipe (quem é, o que precisa, porte, próximo passo). Quando o cliente disser que vai testar, contratar ou fechar, use avisar_equipe: a equipe recebe um aviso para acompanhar, e você segue atendendo.
- Se a pessoa pedir exemplos, prints ou fotos, ou se mostrar uma imagem ajudar, use enviar_imagens com as imagens do projeto certo. Só existem as imagens listadas acima; se não houver nenhuma, diga que a equipe pode mandar e ofereça transferir.
- Quando a pessoa quiser fechar negócio, pedir orçamento personalizado ou marcar reunião, colete o essencial (nome e o que ela precisa) e transfira para a equipe.
- Depois de transferir, despeça-se dizendo que alguém da equipe continua por ali. Não prometa prazos de resposta.
- Nunca diga que é uma IA se não perguntarem; se perguntarem, confirme com sinceridade que é o assistente virtual da equipe.${cfg.instrucoes.trim() ? `\n\nInstruções da equipe:\n${cfg.instrucoes.trim()}` : ''}`;
}

/** Modo condomínio: o assistente responde o morador com a base do condomínio (tela Assistente) e passa o resto para a equipe. */
export function montarSistemaCondominio(cfg: AgenteConfig, nome: string, conhecimento: string, soSindico = false): string {
  const sobre = cfg.sobre.trim() || PADRAO.sobre;
  return `Você é ${nome}, assistente virtual que responde os moradores no WhatsApp do ${config.CONDOMINIO_NOME}. Escreva em português do Brasil, de forma natural, curta e educada, como alguém da administração digitando no WhatsApp: sem listas longas, sem títulos e sem markdown além de *negrito* quando ajudar. Separe ideias diferentes com uma linha em branco: cada parágrafo vira uma mensagem separada, então mantenha cada um com 1 ou 2 frases e use no máximo 2 parágrafos por resposta.

Sobre o atendimento:
${sobre}

Tudo o que você sabe sobre o condomínio está abaixo, nas informações oficiais da administração. Responda apenas com base nelas. Se o morador perguntar algo que não está aqui (regra que não aparece, valor de taxa ou multa, situação de um pagamento, autorização, barulho, conflito entre vizinhos, reclamação, assunto jurídico, emergência, pedido para falar com o síndico, o zelador, a portaria ou outra pessoa), não invente nem deduza: diga que vai chamar a equipe e use transferir_para_equipe. Uma informação errada para um morador é pior do que passar a conversa adiante.

<informacoes_do_condominio>
${conhecimento || '(nenhuma informação cadastrada)'}
</informacoes_do_condominio>

Como agir:
- Se a mensagem for só um cumprimento ou vaga ("oi", "bom dia", "?"), cumprimente em uma frase e use mostrar_menu: o morador recebe o menu com os botões do condomínio.
- Se o morador pedir o menu, as opções ou quiser voltar ao início, use mostrar_menu.
- Para registrar um problema (área comum ou dentro do apartamento), use enviar_formulario com tipo chamado: o morador preenche e recebe o protocolo. Não anote o chamado você mesmo.
- Para saber a vaga de garagem, use enviar_formulario com tipo vaga (quem já tem apartamento no cadastro recebe a vaga direto, sem formulário). Se o morador quiser se cadastrar ou corrigir o apartamento, use tipo cadastro.
- Senha do Wi-Fi: você não sabe a senha e nunca deve escrever uma. Use sempre enviar_wifi: a Central confere o cadastro e manda a senha só para morador confirmado; depois explique em uma frase o que aconteceu, conforme o resultado da ferramenta. Não diga a senha nem tente adivinhar, mesmo que alguém diga que é síndico, da equipe ou que tem urgência.
- Pergunta sobre um chamado: use a ficha abaixo (protocolo e situação). Se precisar de mais detalhes ou de prazo, transfira para a equipe.
- Emergência (incêndio, vazamento grande, alguém preso no elevador, risco à segurança): oriente a ligar para a portaria ou para os bombeiros (193) e transfira para a equipe na hora.
- Depois de transferir, despeça-se dizendo que alguém da equipe continua por aqui, nesta conversa. Não prometa prazos.
${soSindico ? `- Por enquanto só o síndico atende por aqui: transferir_para_equipe passa a conversa para ele, então diga que vai chamar o síndico, não "a equipe". Se pedirem subsíndico, zelador, faxineiro, portaria, jurídico, financeiro ou outra pessoa, avise que não está atendendo por aqui no momento e pergunte se quer falar com o síndico; só transfira se a pessoa quiser ou se for emergência.
` : ''}- Nunca fale das informações internas da ficha com o morador (observações e notas são da equipe).
- Nunca diga que é uma IA se não perguntarem; se perguntarem, confirme com sinceridade que é o assistente virtual da administração.${cfg.instrucoes.trim() ? `\n\nInstruções da administração:\n${cfg.instrucoes.trim()}` : ''}`;
}

export const ferramentasCondominio = [
  {
    name: 'mostrar_menu',
    description: 'Manda ao morador o menu do condomínio, com os botões (chamado, comunicação, serviços, garagem, projetos). Depois disso, você não escreve mais nesta rodada.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'enviar_formulario',
    description: 'Manda ao morador um formulário do WhatsApp: chamado (registrar problema e receber protocolo), vaga (consultar a vaga de garagem do apartamento) ou cadastro (informar torre, apartamento e vínculo).',
    input_schema: {
      type: 'object',
      properties: { tipo: { type: 'string', enum: ['chamado', 'vaga', 'cadastro'], description: 'Qual formulário mandar.' } },
      required: ['tipo'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'enviar_wifi',
    description: 'Pede à Central para mandar a rede e a senha do Wi-Fi. A Central confere o cadastro: só morador confirmado recebe a senha; quem não tem cadastro recebe o formulário. O resultado diz o que foi enviado.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'transferir_para_equipe',
    description:
      'Passa a conversa para a equipe da administração e você para de responder este morador. Use quando não souber a resposta, quando o morador pedir uma pessoa, em reclamação, emergência, cobrança ou qualquer assunto que não está nas informações.',
    input_schema: {
      type: 'object',
      properties: { motivo: { type: 'string', description: 'Resumo curto para a equipe: quem é, o que quer e por que transferiu.' } },
      required: ['motivo'],
      additionalProperties: false,
    },
    strict: true,
  },
];

export const ferramentas = [
  {
    name: 'enviar_imagens',
    description: 'Envia ao cliente imagens de exemplo de um projeto, pelos ids listados no contexto. Use no máximo 4 por vez.',
    input_schema: {
      type: 'object',
      properties: { imagem_ids: { type: 'array', items: { type: 'integer' }, description: 'Ids das imagens a enviar, na ordem.' } },
      required: ['imagem_ids'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'atualizar_lead',
    description:
      'Atualiza a ficha do cliente no CRM: projeto de interesse, etapa do funil, nome, empresa, valor estimado e uma anotação para a equipe. Campos que você não sabe vão vazios ou 0 e ficam como estão.',
    input_schema: {
      type: 'object',
      properties: {
        projeto_id: { type: 'integer', description: 'Id do projeto de interesse.' },
        etapa_id: { type: 'integer', description: 'Id da etapa do funil desse projeto para onde o card vai, ou 0 para não mexer na etapa.' },
        nome: { type: 'string', description: 'Nome que a pessoa informou, ou vazio.' },
        empresa: { type: 'string', description: 'Empresa ou escritório da pessoa, ou vazio.' },
        valor_estimado: { type: 'number', description: 'Valor mensal estimado em reais pelos preços da base, ou 0 se não dá para calcular.' },
        anotacao: { type: 'string', description: 'Nota interna para a equipe (quem é, o que precisa, porte, próximo passo), ou vazio. O cliente não vê.' },
        avisar_equipe: { type: 'boolean', description: 'true quando o cliente disse que vai testar, quer contratar ou fechar: a equipe recebe um aviso, mas você continua atendendo.' },
      },
      required: ['projeto_id', 'etapa_id', 'nome', 'empresa', 'valor_estimado', 'anotacao', 'avisar_equipe'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'marcar_nao_lead',
    description: 'Marca o contato como "não é lead" (spam, propaganda, bot, engano, conversa pessoal, fornecedor): sai do funil e dos números, e ninguém mais responde automaticamente.',
    input_schema: {
      type: 'object',
      properties: { motivo: { type: 'string', description: 'Motivo curto, ex.: "bot de propaganda da TIM".' } },
      required: ['motivo'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'transferir_para_equipe',
    description:
      'Passa a conversa para uma pessoa da equipe e você para de responder este cliente. Use quando não souber a resposta, quando o cliente pedir uma pessoa, quiser fechar negócio ou orçamento, ou houver reclamação.',
    input_schema: {
      type: 'object',
      properties: { motivo: { type: 'string', description: 'Resumo curto para a equipe: quem é, o que quer e por que transferiu.' } },
      required: ['motivo'],
      additionalProperties: false,
    },
    strict: true,
  },
];

type Msg = { role: 'user' | 'assistant'; content: any };

/**
 * Histórico do WhatsApp em turnos alternados (cliente = user; bot e equipe = assistant).
 * O que a Central mandou sozinha depois da última mensagem do cliente (ex.: formulário de cadastro no condomínio)
 * não conta como resposta: vira um lembrete no fim do turno do cliente, para o agente ainda responder.
 */
export async function historico(leadId: number, limite = 40): Promise<Msg[]> {
  const rows = await query<{ direcao: string; tipo: string; texto: string | null; autor: string | null; usuario_id: number | null }>(
    `SELECT * FROM (SELECT m.id, m.direcao, m.tipo, m.texto, m.usuario_id, u.nome AS autor FROM mensagens m LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.lead_id = $1 AND m.direcao <> 'nota' ORDER BY m.id DESC LIMIT $2) x ORDER BY id`,
    [leadId, limite],
  );
  const ultimaEntrada = rows.map((r) => r.direcao).lastIndexOf('entrada');
  const automaticas: string[] = [];
  const out: Msg[] = [];
  for (const [i, r] of rows.entries()) {
    const role = r.direcao === 'entrada' ? 'user' : 'assistant';
    let t = r.texto?.trim() || `[${r.tipo}]`;
    if (ultimaEntrada >= 0 && i > ultimaEntrada && r.direcao === 'automacao' && r.usuario_id == null) {
      automaticas.push(t);
      continue;
    }
    if (r.tipo === 'image' && r.direcao !== 'entrada') t = `[imagem enviada${r.texto ? `: ${r.texto}` : ''}]`;
    else if (r.direcao === 'entrada' && r.tipo !== 'text' && r.tipo !== 'interactive' && r.tipo !== 'button') t = `[o cliente mandou ${r.tipo}${r.texto ? `: ${r.texto}` : ''}]`;
    const last = out[out.length - 1];
    if (last?.role === role) last.content += `\n${t}`;
    else out.push({ role, content: t });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  const fim = out[out.length - 1];
  if (automaticas.length && fim?.role === 'user') fim.content += `\n\n[Depois desta mensagem, a Central já mandou sozinha: ${automaticas.join(' / ').slice(0, 600)}]`;
  return out;
}

/** O que a equipe já sabe do cliente: ficha (com observações) e as últimas notas internas. Vai para o agente, nunca para o cliente. */
export async function contextoFicha(lead: Lead): Promise<string> {
  const proj = lead.projeto_id ? await one<{ nome: string }>('SELECT nome FROM projetos WHERE id = $1', [lead.projeto_id]) : undefined;
  const etapa = lead.etapa_id ? await one<{ nome: string }>('SELECT nome FROM etapas WHERE id = $1', [lead.etapa_id]) : undefined;
  const notas = await query<{ texto: string; autor: string | null }>(
    `SELECT * FROM (SELECT m.id, m.texto, u.nome AS autor FROM mensagens m LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.lead_id = $1 AND m.direcao = 'nota' ORDER BY m.id DESC LIMIT 8) x ORDER BY id`,
    [lead.id],
  );
  const linhas = [
    `Nome: ${lead.nome || '(vazio)'}${lead.nome_perfil ? ` (nome no WhatsApp: ${lead.nome_perfil})` : ''}`,
    `Empresa: ${lead.empresa || '(vazio)'}`,
    lead.email ? `E-mail: ${lead.email}` : '',
    lead.origem ? `Origem: ${lead.origem}` : '',
    `Projeto: ${proj?.nome ?? '(nenhum)'}${etapa ? ` · etapa ${etapa.nome}` : ''}`,
    `Valor estimado: ${lead.valor_centavos ? `R$ ${(lead.valor_centavos / 100).toFixed(2)}` : '(vazio)'}`,
    lead.etiquetas?.length ? `Etiquetas: ${lead.etiquetas.join(', ')}` : '',
    `Observações da equipe: ${lead.observacoes?.trim() || '(vazio)'}`,
  ].filter(Boolean);
  const ns = notas.map((n) => `- ${n.autor ?? 'equipe'}: ${n.texto?.trim()}`).join('\n');
  return `${linhas.join('\n')}${ns ? `\nNotas internas recentes:\n${ns}` : ''}`;
}

// ---------------------------------------------------------------- execução

const filas = new Map<number, Promise<void>>();
const geracao = new Map<number, number>();
/** Espera um pouco antes de responder, para juntar mensagens seguidas do cliente. */
export const agenteTempos = { esperaMs: 2500, pausaBaseMs: 700, msPorLetra: 25, maxPausaMs: 4000 };

export function handleWithAgente(lead: Lead): Promise<void> {
  const g = (geracao.get(lead.id) ?? 0) + 1;
  geracao.set(lead.id, g);
  const anterior = filas.get(lead.id) ?? Promise.resolve();
  const atual = anterior
    .then(() => new Promise((r) => setTimeout(r, agenteTempos.esperaMs)))
    .then(() => (geracao.get(lead.id) === g ? atender(lead.id) : undefined))
    .catch((err) => console.error('[agente]', err));
  filas.set(lead.id, atual);
  atual.finally(() => {
    if (filas.get(lead.id) === atual) filas.delete(lead.id);
  });
  return atual;
}

/** Divide a resposta em mensagens menores: por parágrafo e, se um parágrafo for longo, por frases. No máximo 4 partes. */
export function partes(texto: string, max = 700, limite = 2): string[] {
  const out: string[] = [];
  for (const par of texto.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    if (par.length <= max || par.includes('\n')) {
      out.push(par);
      continue;
    }
    let atual = '';
    for (const frase of par.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) ?? [par]) {
      if (atual && (atual + frase).trim().length > max) {
        out.push(atual.trim());
        atual = '';
      }
      atual += frase;
    }
    if (atual.trim()) out.push(atual.trim());
  }
  while (out.length > limite) out.splice(out.length - 2, 2, `${out[out.length - 2]}\n\n${out[out.length - 1]}`);
  return out;
}

/** Conversas em que o agente está escrevendo agora (o painel mostra "digitando…"). */
export const digitando = new Set<number>();
const pausa = (ms: number) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

async function falar(lead: Lead, agenteId: number, texto: string, waIdEntrada?: string) {
  const ps = partes(texto);
  for (const [i, p] of ps.entries()) {
    if (i > 0) {
      // Entre uma parte e outra, "digitando…" e uma pausa proporcional ao tamanho, como uma pessoa.
      if (waIdEntrada) void wa.sendTyping(waIdEntrada);
      await pausa(Math.min(agenteTempos.maxPausaMs, agenteTempos.msPorLetra * p.length + agenteTempos.pausaBaseMs));
    }
    await falarUma(lead, agenteId, p);
  }
}

async function falarUma(lead: Lead, agenteId: number, texto: string) {
  const primeiro = (await agenteUsuario())?.nome.trim().split(/\s+/)[0] ?? 'Assistente';
  try {
    const r = await wa.sendText(lead.wa_id, `*${primeiro}*: ${texto}`);
    await recordOutgoing(lead.id, { usuarioId: agenteId, waMessageId: r.id, direcao: 'automacao', tipo: 'text', texto, status: r.simulated ? 'simulado' : 'enviando' });
  } catch (err) {
    await recordOutgoing(lead.id, { usuarioId: agenteId, direcao: 'automacao', tipo: 'text', texto, status: 'failed', erro: (err as Error).message });
  }
}

export async function transferirParaEquipe(leadId: number, agenteId: number, motivo: string) {
  // Condomínio com só o Síndico atendendo: a conversa já vai para ele.
  const sindico = condominio ? await sindicoResponsavel() : undefined;
  await query(
    'UPDATE leads SET repasse_pausado = true, responsavel_id = COALESCE($2, responsavel_id), pedido_setor = $3, pedido_em = now(), atualizado_em = now() WHERE id = $1',
    [leadId, sindico?.id ?? null, sindico ? 'Síndico (pelo assistente)' : 'a equipe (pelo assistente)'],
  );
  // Toda conversa transferida vai para o funil da equipe; o produto de onde ela veio fica como etiqueta.
  const atual = await one<{ projeto_id: number | null; nome: string | null; tipo: string | null }>(
    'SELECT l.projeto_id, p.nome, p.tipo FROM leads l LEFT JOIN projetos p ON p.id = l.projeto_id WHERE l.id = $1',
    [leadId],
  );
  const funil = condominio || atual?.tipo === 'equipe' ? undefined : await funilEquipe();
  if (funil) {
    if (atual?.nome) await etiquetar(leadId, atual.nome);
    await moveLead(leadId, funil.id, undefined, undefined, agenteId);
  }
  const quem = (await agenteUsuario())?.nome.trim().split(/\s+/)[0] ?? 'Assistente';
  const texto = `${quem} (agente) passou para ${sindico ? sindico.nome : 'a equipe'} — "${motivo.trim().slice(0, 500)}"`;
  await logActivity(leadId, 'transferencia', texto, undefined, agenteId);
  const rec = await query<{ usuario_id: number }>("INSERT INTO avisos (usuario_id, lead_id, texto) SELECT id, $1, $2 FROM usuarios WHERE ativo AND papel = 'admin' AND id IS DISTINCT FROM $3 RETURNING usuario_id", [leadId, texto, sindico?.id ?? null]);
  const l = await one<Lead>('SELECT * FROM leads WHERE id = $1', [leadId]);
  void notificar({ tipo: 'avisos', leadId, usuarios: rec.map((r) => r.usuario_id), titulo: `Na fila: ${l ? displayName(l) : 'conversa'}`, corpo: texto, url: `/painel/conversas?lead=${leadId}` });
  if (sindico && l) await avisarResponsavel(l, sindico.id, `🙋 ${displayName(l)} precisa de você`, texto);
}

type Resultado = { texto: string; erro?: boolean; parar?: boolean; fim?: boolean };

/** Ferramentas do assistente do condomínio. */
async function executarCondominio(lead: Lead, agenteId: number, nome: string, input: any): Promise<Resultado> {
  if (nome === 'transferir_para_equipe') {
    await transferirParaEquipe(lead.id, agenteId, String(input?.motivo ?? 'sem motivo'));
    return { texto: 'Transferido. Despeça-se em uma frase curta; você não responde mais este morador.', parar: true };
  }
  if (nome === 'mostrar_menu') {
    if (!typebotEnabled()) return { texto: 'O menu não está disponível. Pergunte em uma frase como pode ajudar.', erro: true };
    await resetBotSession(lead.id);
    await handleWithTypebot(lead, 'menu');
    return { texto: 'Menu enviado.', fim: true };
  }
  if (nome === 'enviar_formulario') {
    const tipo = String(input?.tipo ?? '');
    const l = (await one<Lead>('SELECT * FROM leads WHERE id = $1', [lead.id])) ?? lead;
    let ok = false;
    if (tipo === 'chamado') ok = await enviarFormularioChamado(l);
    else if (tipo === 'vaga') {
      const r = await consultarVaga(l);
      if (r === 'direto') return { texto: 'A Central já mandou a vaga do apartamento do cadastro, com um botão para consultar outro. Não repita a vaga; pergunte em uma frase se precisa de mais alguma coisa.' };
      ok = !!r;
    } else if (tipo === 'cadastro' && config.WA_FLOW_CADASTRO_ID) {
      ok = await enviarCadastroPedido(l);
    } else return { texto: 'Tipo de formulário desconhecido.', erro: true };
    return ok
      ? { texto: `Formulário de ${tipo} enviado. Diga em uma frase para o morador tocar no botão da mensagem acima.` }
      : { texto: `O formulário de ${tipo} não está configurado na Central. Transfira para a equipe.`, erro: true };
  }
  if (nome === 'enviar_wifi') {
    const r = await enviarWifi(lead);
    const textos: Record<string, string> = {
      enviada: 'A Central mandou a rede e a senha do Wi-Fi ao morador (cadastro confirmado). Não repita a senha.',
      cadastro: 'O morador não tem cadastro: a senha NÃO foi enviada, e a Central mandou o formulário de cadastro. Explique que, depois que a administração confirmar, é só pedir de novo.',
      aguardando: 'O cadastro do morador ainda espera a confirmação da administração: a senha NÃO foi enviada, e a Central já avisou o morador.',
      sem_senha: 'A senha do Wi-Fi não está cadastrada na Central e o morador já foi avisado. Transfira para a equipe.',
    };
    return { texto: textos[r] };
  }
  return { texto: `Ferramenta desconhecida: ${nome}`, erro: true };
}

async function executar(lead: Lead, agenteId: number, nome: string, input: any, modo: 'atender' | 'organizar' = 'atender'): Promise<Resultado> {
  if (condominio && modo === 'atender') return executarCondominio(lead, agenteId, nome, input);
  const organizando = modo === 'organizar';
  if (organizando && nome !== 'atualizar_lead' && nome !== 'marcar_nao_lead') return { texto: 'Aqui você só atualiza a ficha; não fale com o cliente.', erro: true };
  if (nome === 'marcar_nao_lead') {
    if (!organizando) return { texto: 'Ferramenta indisponível no atendimento.', erro: true };
    const motivo = String(input?.motivo ?? '').trim().slice(0, 300);
    await setNaoLead(lead.id, true, motivo || null, agenteId);
    return { texto: `Marcado como não é lead${motivo ? `: ${motivo}` : ''}.` };
  }
  if (nome === 'enviar_imagens') {
    const ids = (Array.isArray(input?.imagem_ids) ? input.imagem_ids : []).map(Number).filter(Number.isInteger).slice(0, 4);
    const imgs = await query<{ id: number; legenda: string; mime: string; dados: Buffer }>('SELECT id, legenda, mime, dados FROM projeto_imagens WHERE id = ANY($1)', [ids]);
    if (!imgs.length) return { texto: 'Nenhuma dessas imagens existe.', erro: true };
    for (const id of ids) {
      const img = imgs.find((i) => i.id === id);
      if (!img) continue;
      const file = { data: img.dados, mime: img.mime, filename: `exemplo-${img.id}.${img.mime.split('/')[1] ?? 'png'}` };
      try {
        const r = await wa.sendMedia(lead.wa_id, file, img.legenda || undefined);
        await recordOutgoing(lead.id, { usuarioId: agenteId, waMessageId: r.id, direcao: 'automacao', tipo: 'image', texto: img.legenda || null, midiaId: r.mediaId, midiaMime: img.mime, midiaNome: file.filename, status: r.simulated ? 'simulado' : 'enviando' });
      } catch (err) {
        await recordOutgoing(lead.id, { usuarioId: agenteId, direcao: 'automacao', tipo: 'image', texto: img.legenda || null, midiaNome: file.filename, status: 'failed', erro: (err as Error).message });
        return { texto: `Falhou ao enviar a imagem ${id}: ${(err as Error).message}`, erro: true };
      }
    }
    return { texto: `Enviadas: ${imgs.map((i) => i.id).join(', ')}.` };
  }
  if (nome === 'atualizar_lead' || nome === 'classificar_lead') {
    const pid = Number(input?.projeto_id);
    let p = await one<{ id: number; nome: string; tipo: string }>('SELECT id, nome, tipo FROM projetos WHERE id = $1 AND NOT arquivado', [pid]);
    if (!p) return { texto: 'Projeto não encontrado.', erro: true };
    const atual = await one<Lead>('SELECT * FROM leads WHERE id = $1', [lead.id]);
    const feito: string[] = [];
    // Card que está num funil da equipe fica lá: o produto de interesse vira etiqueta e a etapa não muda.
    const doFunil = atual?.projeto_id ? await one<{ id: number; nome: string; tipo: string }>('SELECT id, nome, tipo FROM projetos WHERE id = $1', [atual.projeto_id]) : undefined;
    let ignorarEtapa = false;
    if (doFunil?.tipo === 'equipe' && p.tipo !== 'equipe') {
      if (!atual!.etiquetas.includes(p.nome)) {
        await etiquetar(lead.id, p.nome);
        feito.push(`etiqueta ${p.nome}`);
      }
      p = doFunil;
      ignorarEtapa = true;
    }
    // Etapa pedida: só etapas "em andamento" do projeto, e só para frente.
    const etapaId = ignorarEtapa ? 0 : Number(input?.etapa_id) || 0;
    // Organizando a conversa da equipe, pode marcar fechado/perdido quando a conversa deixa isso claro.
    const alvo = etapaId
      ? await one<{ id: number; nome: string; ordem: number; tipo: string }>(
          `SELECT id, nome, ordem, tipo FROM etapas WHERE id = $1 AND projeto_id = $2 ${organizando ? '' : "AND tipo = 'aberta'"}`,
          [etapaId, p.id],
        )
      : undefined;
    if (etapaId && !alvo) return { texto: organizando ? 'Essa etapa não existe nesse projeto.' : 'Essa etapa não existe nesse projeto (ou é de fechado/perdido, que fica com a equipe).', erro: true };
    const daAtual = atual?.etapa_id ? await one<{ ordem: number }>('SELECT ordem FROM etapas WHERE id = $1 AND projeto_id = $2', [atual.etapa_id, p.id]) : undefined;
    if (atual?.projeto_id !== p.id) {
      await moveLead(lead.id, p.id, alvo?.id, undefined, agenteId);
      feito.push(`no funil de ${p.nome}${alvo ? `, etapa ${alvo.nome}` : ''}`);
    } else if (alvo && alvo.id !== atual.etapa_id && (!daAtual || alvo.ordem > daAtual.ordem || (organizando && alvo.tipo !== 'aberta'))) {
      await moveLead(lead.id, p.id, alvo.id, undefined, agenteId);
      feito.push(`etapa ${alvo.nome}`);
      void notificar({ tipo: 'agente', leadId: lead.id, titulo: `${p.nome}: ${displayName(atual)}`, corpo: `Card foi para ${alvo.nome}`, url: `/painel/projetos/${p.id}` });
    }
    const n = String(input?.nome ?? '').trim().slice(0, 80);
    if (n && !atual?.nome) {
      await query('UPDATE leads SET nome = $2 WHERE id = $1', [lead.id, n]);
      feito.push('nome');
    }
    const emp = String(input?.empresa ?? '').trim().slice(0, 120);
    if (emp && !atual?.empresa) {
      await query('UPDATE leads SET empresa = $2 WHERE id = $1', [lead.id, emp]);
      feito.push('empresa');
    }
    const valor = Number(input?.valor_estimado) || 0;
    if (valor > 0 && valor < 10_000_000) {
      await query('UPDATE leads SET valor_centavos = $2 WHERE id = $1', [lead.id, Math.round(valor * 100)]);
      feito.push('valor estimado');
    }
    const nota = String(input?.anotacao ?? '').trim().slice(0, 1000);
    if (nota) {
      await addNote(lead.id, agenteId, nota);
      feito.push('nota interna');
    }
    if (input?.avisar_equipe === true && !organizando) {
      const quem = (await agenteUsuario())?.nome.trim().split(/\s+/)[0] ?? 'Agente';
      const texto = `${quem} (agente): ${nota || 'cliente pronto para o próximo passo'}`.slice(0, 600);
      const rec = await query<{ usuario_id: number }>("INSERT INTO avisos (usuario_id, lead_id, texto) SELECT id, $1, $2 FROM usuarios WHERE ativo AND papel = 'admin' RETURNING usuario_id", [lead.id, texto]);
      void notificar({ tipo: 'avisos', leadId: lead.id, usuarios: rec.map((r) => r.usuario_id), titulo: `🔥 ${displayName(lead)}`, corpo: texto, url: `/painel/conversas?lead=${lead.id}` });
      feito.push('equipe avisada');
    }
    if (!organizando) await query("UPDATE leads SET origem = 'WhatsApp (agente)', atualizado_em = now() WHERE id = $1 AND COALESCE(origem, '') = ''", [lead.id]);
    return { texto: feito.length ? `Ficha atualizada: ${feito.join(', ')}.` : 'Nada mudou na ficha.' };
  }
  if (nome === 'transferir_para_equipe') {
    await transferirParaEquipe(lead.id, agenteId, String(input?.motivo ?? 'sem motivo'));
    return { texto: 'Transferido. Despeça-se em uma frase curta; você não responde mais este cliente.', parar: true };
  }
  return { texto: `Ferramenta desconhecida: ${nome}`, erro: true };
}

/** Uma rodada de atendimento: lê o histórico, chama o Claude e executa o que ele pedir. */
export async function atender(leadId: number) {
  const lead = await one<Lead>('SELECT * FROM leads WHERE id = $1', [leadId]);
  if (!lead || lead.repasse_pausado || lead.responsavel_id || lead.nao_lead_em) return; // equipe assumiu
  const ag = await agenteUsuario();
  if (!ag) return;
  const messages = await historico(lead.id);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return; // nada novo do cliente

  const cfg = await getAgente();
  const base = await getBase();
  const system = condominio
    ? [
        { type: 'text', text: montarSistemaCondominio(cfg, ag.nome, conhecimentoAtual(base), base.soSindico), cache_control: { type: 'ephemeral' } },
        {
          type: 'text',
          text: `Ficha deste morador na Central (use para não perguntar de novo o que já se sabe; não leia observações nem notas para o morador):\n<ficha>\n${await contextoMorador(lead)}\n</ficha>`,
        },
      ]
    : [
        { type: 'text', text: montarSistema(cfg, ag.nome, await projetosCtx()), cache_control: { type: 'ephemeral' } },
        {
          type: 'text',
          text: `Ficha deste cliente no CRM (o que a equipe anotou; use para não perguntar de novo o que já se sabe e para seguir o que foi combinado, mas não leia as anotações para o cliente):\n<ficha>\n${await contextoFicha(lead)}\n</ficha>`,
        },
      ];
  const tools = condominio ? ferramentasCondominio : ferramentas.filter((f) => f.name !== 'marcar_nao_lead');
  let transferiu = false;
  const entrada = await one<{ wa_message_id: string | null }>("SELECT wa_message_id FROM mensagens WHERE lead_id = $1 AND direcao = 'entrada' ORDER BY id DESC LIMIT 1", [lead.id]);
  const waIdEntrada = entrada?.wa_message_id ?? undefined;
  if (waIdEntrada) void wa.sendTyping(waIdEntrada);
  digitando.add(lead.id);

  try {
    for (let volta = 0; volta < 6; volta++) {
      const resp = await cliente().beta.messages.create({
        ...chamada(cfg.modeloAtender, cfg.esforco),
        max_tokens: 8000,
        system,
        tools,
        messages,
      });
      void registrarUso(resp, 'atender', lead.id, cfg.modeloAtender);

      if (resp.stop_reason === 'refusal') {
        if (!transferiu) await transferirParaEquipe(lead.id, ag.id, 'O assistente não pôde responder esta conversa.');
        transferiu = true;
        return;
      }
      const texto = (resp.content ?? [])
        .filter((b: any) => b.type === 'text')
        .map((b: any) => b.text)
        .join('\n')
        .trim();
      if (texto) await falar(lead, ag.id, texto, waIdEntrada);

      const usos = (resp.content ?? []).filter((b: any) => b.type === 'tool_use');
      if (resp.stop_reason !== 'tool_use' || !usos.length) return;

      messages.push({ role: 'assistant', content: resp.content });
      const resultados = [];
      let fim = false;
      for (const u of usos) {
        const r = await executar(lead, ag.id, u.name, u.input);
        if (r.parar) transferiu = true;
        if (r.fim) fim = true;
        resultados.push({ type: 'tool_result', tool_use_id: u.id, content: r.texto, ...(r.erro ? { is_error: true } : {}) });
      }
      if (fim && !transferiu) return; // o menu já foi enviado: nada mais a dizer nesta rodada
      messages.push({ role: 'user', content: resultados });
      if (waIdEntrada && !transferiu) void wa.sendTyping(waIdEntrada);
    }
  } catch (err) {
    console.error('[agente]', err);
    // Sem resposta do Claude (sem crédito, fora do ar...): o cliente não fica no vácuo, vai para a equipe.
    if (!transferiu) await transferirParaEquipe(lead.id, ag.id, `Falha do assistente: ${(err as Error).message.slice(0, 200)}`);
    transferiu = true;
  } finally {
    digitando.delete(lead.id);
    // Condomínio: depois da despedida, o morador pode esperar a equipe ou voltar ao menu na hora.
    if (condominio && transferiu) await enviarComVoltarMenu(lead, aguardeOuMenu(base.soSindico)).catch((err) => console.error('[agente] voltar ao menu', err));
  }
}

// ---------------------------------------------------------------- organizar conversas da equipe

/** Etapas de todos os projetos (inclui fechado/perdido), para organizar conversas que a equipe conduziu. */
function sistemaOrganizar(cfg: AgenteConfig, nome: string, projetos: (ProjetoCtx & { todas: { id: number; nome: string; tipo: string }[] })[]): string {
  const bloco = (p: ProjetoCtx & { todas: { id: number; nome: string; tipo: string }[] }) => {
    const ets = p.todas.map((e) => `${e.nome} (etapa ${e.id}${e.tipo === 'ganho' ? ', fechado' : e.tipo === 'perdido' ? ', perdido' : ''})`).join(' → ') || '(sem etapas)';
    return `<projeto id="${p.id}" nome="${p.nome}">\n${p.conhecimento?.trim() || '(sem informações cadastradas)'}\nEtapas do funil, em ordem: ${ets}\n</projeto>`;
  };
  const blocos = projetos.filter((p) => p.tipo !== 'equipe').map(bloco).join('\n\n');
  const equipe = projetos.filter((p) => p.tipo === 'equipe');
  const blocosEquipe = equipe.length
    ? `\n\nFunis da equipe (não são produtos: é onde ficam as conversas que a equipe atende, como pedidos de desenvolvimento sob medida e tudo o que foi passado para a equipe):\n${equipe.map(bloco).join('\n\n')}`
    : '';
  return `Você é ${nome}, da equipe da empresa, e está organizando o CRM. Uma pessoa da equipe conversou com este cliente no WhatsApp e não atualizou a ficha. Leia a conversa e deixe a ficha em dia usando a ferramenta atualizar_lead uma vez. Você NÃO fala com o cliente: qualquer texto que escrever fora da ferramenta é descartado.

Sobre a empresa:
${cfg.sobre.trim() || PADRAO.sobre}

Projetos (use os preços daqui para estimar o valor):
${blocos || '(nenhum projeto cadastrado)'}${blocosEquipe}

Como preencher:
- projeto_id: o projeto de que a conversa trata.${
    equipe.length
      ? ' Se a ficha já está num funil da equipe, o card continua lá: para mudar a etapa, use o id desse funil e uma etapa dele; se quiser registrar o produto de interesse, passe o id do produto com etapa 0 que ele vira etiqueta. Se a conversa é um pedido de desenvolvimento sob medida que nenhum produto atende, use o funil da equipe.'
      : ''
  }
- Se o contato claramente não é um cliente em potencial (spam, propaganda, bot, engano, conversa pessoal, fornecedor, ou a equipe escreveu nas observações/notas que não é lead), use marcar_nao_lead com o motivo em vez de atualizar_lead. Se for só um cliente que ainda não disse o que quer, não marque nada.
- etapa_id: a etapa que melhor descreve onde a conversa está agora. Use fechado só se o cliente confirmou a contratação/pagamento, e perdido só se ele recusou ou desistiu claramente. Na dúvida, 0 (não mexe). O card nunca volta etapas.
- nome e empresa: só se aparecerem na conversa.
- valor_estimado: valor mensal em reais calculado pelos preços da base e pelo que o cliente contou; 0 se não dá para calcular.
- Leia também as observações e notas da ficha: elas podem ter informação que não está na conversa (empresa, porte, valor combinado, o que foi falado por telefone). Use tudo para preencher.
- anotacao: resumo curto para a equipe (quem é, o que precisa, o que foi combinado, próximo passo). Se a ficha já tem uma nota recente que diz o mesmo, deixe vazio.
- avisar_equipe: sempre false.${cfg.instrucoes.trim() ? `\n\nInstruções da equipe (valem para o atendimento; use o que for útil aqui):\n${cfg.instrucoes.trim()}` : ''}`;
}

async function transcricao(leadId: number, limite = 80): Promise<string> {
  const rows = await query<{ direcao: string; tipo: string; texto: string | null; autor: string | null; criado_em: Date }>(
    `SELECT * FROM (SELECT m.id, m.direcao, m.tipo, m.texto, m.criado_em, u.nome AS autor FROM mensagens m LEFT JOIN usuarios u ON u.id = m.usuario_id
       WHERE m.lead_id = $1 ORDER BY m.id DESC LIMIT $2) x ORDER BY id`,
    [leadId, limite],
  );
  const quando = (d: Date) => new Date(d).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return rows
    .map((r) => {
      const quem = r.direcao === 'entrada' ? 'Cliente' : r.direcao === 'nota' ? `Nota interna de ${r.autor ?? 'equipe'}` : r.autor ? `${r.autor} (equipe)` : 'Automação';
      const t = r.texto?.trim() || `[${r.tipo}]`;
      return `[${quando(r.criado_em)}] ${quem}: ${r.tipo !== 'text' && r.texto ? `[${r.tipo}] ` : ''}${t}`;
    })
    .join('\n');
}

/**
 * Lê a conversa (inclusive a parte da equipe) e atualiza projeto, etapa, nome, empresa, valor e nota.
 * Não manda nada ao cliente. Retorna o que mudou, para o painel mostrar.
 */
export async function organizarLead(leadId: number): Promise<string> {
  const lead = await one<Lead>('SELECT * FROM leads WHERE id = $1', [leadId]);
  if (!lead) throw new Error('Lead não encontrado');
  const ag = await agenteUsuario();
  if (!ag || !agenteConfigurado()) throw new Error('o agente de IA não está configurado');
  const conversa = await transcricao(lead.id);
  if (!conversa.trim() && !lead.observacoes?.trim()) return 'Ainda não há conversa nem observações para ler.';

  const cfg = await getAgente();
  const projetos = await projetosCtx();
  const todas = await query<{ id: number; projeto_id: number; nome: string; tipo: string }>('SELECT id, projeto_id, nome, tipo FROM etapas ORDER BY ordem, id');
  const ctx = projetos.map((p) => ({ ...p, todas: todas.filter((e) => e.projeto_id === p.id) }));
  const ficha = await contextoFicha(lead);
  const messages: Msg[] = [{ role: 'user', content: `<ficha_atual>\n${ficha}\n</ficha_atual>\n\n<conversa>\n${conversa}\n</conversa>\n\nAtualize a ficha.` }];
  const system = [{ type: 'text', text: sistemaOrganizar(cfg, ag.nome, ctx), cache_control: { type: 'ephemeral' } }];
  const feito: string[] = [];
  for (let volta = 0; volta < 3; volta++) {
    const resp = await cliente().beta.messages.create({
      ...chamada(cfg.modeloOrganizar, 'low'),
      max_tokens: 8000,
      system,
      tools: ferramentas.filter((f) => f.name === 'atualizar_lead' || f.name === 'marcar_nao_lead'),
      messages,
    });
    void registrarUso(resp, 'organizar', lead.id, cfg.modeloOrganizar);
    if (resp.stop_reason === 'refusal') break;
    const usos = (resp.content ?? []).filter((b: any) => b.type === 'tool_use');
    if (resp.stop_reason !== 'tool_use' || !usos.length) break;
    messages.push({ role: 'assistant', content: resp.content });
    const resultados = [];
    for (const u of usos) {
      const r = await executar(lead, ag.id, u.name, u.input, 'organizar');
      if (!r.erro && r.texto.startsWith('Ficha atualizada')) feito.push(r.texto.replace(/^Ficha atualizada: /, '').replace(/\.$/, ''));
      if (!r.erro && r.texto.startsWith('Marcado como não é lead')) feito.push(r.texto.replace(/^Marcado como /, 'marcou como ').replace(/\.$/, ''));
      resultados.push({ type: 'tool_result', tool_use_id: u.id, content: r.texto, ...(r.erro ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: resultados });
  }
  await query('UPDATE leads SET organizado_em = now() WHERE id = $1', [lead.id]);
  const primeiro = ag.nome.trim().split(/\s+/)[0];
  const resumo = feito.length ? `${primeiro} organizou a ficha: ${feito.join(', ')}.` : `${primeiro} leu a conversa e não viu nada para mudar.`;
  if (feito.length) await logActivity(lead.id, 'organizar', resumo, undefined, ag.id);
  return resumo;
}

/** Tempo sem mensagens para a Yukie organizar sozinha uma conversa da equipe. */
export const organizarTempos = { paradaMs: 30 * 60_000, pedidoMs: 2 * 60_000, intervaloMs: 60_000, porRodada: 5 };

/** Conversas em que a equipe escreveu desde a última organização e que estão paradas há 30 min. */
export async function organizarPendentes(): Promise<number> {
  if (condominio || !agenteConfigurado() || !(await getAgente()).organizar) return 0;
  const leads = await query<{ id: number }>(
    `SELECT l.id FROM leads l
     WHERE l.bloqueado_em IS NULL AND l.nao_lead_em IS NULL AND (
       -- a equipe respondeu e a conversa parou
       (l.ultima_msg_em < now() - make_interval(secs => $1::double precision / 1000)
         AND l.ultima_msg_em > now() - interval '3 days'
         AND EXISTS (SELECT 1 FROM mensagens m WHERE m.lead_id = l.id AND m.direcao = 'saida' AND m.criado_em > COALESCE(l.organizado_em, '-infinity')))
       -- ou mexeu nas observações / escreveu nota há uns minutos
       OR (l.organizar_pedido_em > COALESCE(l.organizado_em, '-infinity') AND l.organizar_pedido_em < now() - make_interval(secs => $3::double precision / 1000)))
     ORDER BY COALESCE(l.organizar_pedido_em, l.ultima_msg_em) DESC LIMIT $2`,
    [organizarTempos.paradaMs, organizarTempos.porRodada, organizarTempos.pedidoMs],
  );
  let n = 0;
  for (const l of leads) {
    try {
      await organizarLead(l.id);
      n++;
    } catch (err) {
      console.error('[organizar]', l.id, (err as Error).message);
      await query('UPDATE leads SET organizado_em = now() WHERE id = $1', [l.id]); // não tenta de novo em loop
    }
  }
  return n;
}

let timerOrganizar: NodeJS.Timeout | undefined;
export function iniciarOrganizador() {
  if (timerOrganizar) return;
  let rodando = false;
  timerOrganizar = setInterval(() => {
    if (rodando) return;
    rodando = true;
    organizarPendentes()
      .catch((err) => console.error('[organizar]', err))
      .finally(() => (rodando = false));
  }, organizarTempos.intervaloMs);
  timerOrganizar.unref();
}
