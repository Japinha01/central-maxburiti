import { config } from '../config.js';
import { one, query } from '../db.js';
import * as wa from '../whatsapp/client.js';
import type { Formulario } from '../whatsapp/webhook.js';
import { enviarAoMorador, ehFormularioDeChamado, lerOpcao } from './chamados.js';
import { logActivity, type Lead } from './leads.js';
import { lerUnidade, lerVinculo, nomeVinculo, vincularMorador } from './unidades.js';

/**
 * Etapa 4 (modo condomínio): consulta de vaga pelo WhatsApp e cadastro do morador na primeira conversa.
 * Os dois chegam como resposta de formulário (WhatsApp Flow, nfm_reply), separados pelo flow_token.
 */

const txt = (v: unknown, n: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, n) : '');

/** Cadastro e vaga têm token próprio; sem token, os campos dizem o que é. */
export function tipoFormulario(f: Formulario): 'cadastro' | 'vaga' | 'chamado' | undefined {
  if (/^cadastro/i.test(f.token) || (!f.token && 'vinculo' in f.dados && ('andar' in f.dados || 'final' in f.dados))) return 'cadastro';
  if (/^vaga/i.test(f.token) || (!f.token && 'torre' in f.dados && 'apto' in f.dados && !('categoria' in f.dados))) return 'vaga';
  if (ehFormularioDeChamado(f)) return 'chamado';
  return undefined;
}

interface Apto {
  torre: string;
  numero: string;
}
type UnidadeVaga = Apto & { id: number; vaga: string | null; vaga_pavimento: string | null; vaga_tipo: string | null };

const buscarUnidade = (a: Apto) =>
  one<UnidadeVaga>('SELECT id, torre, numero, vaga, vaga_pavimento, vaga_tipo FROM unidades WHERE torre = $1 AND numero = $2', [a.torre, a.numero]);

const nomeApto = (a: Apto) => `Torre ${a.torre} · Apto ${a.numero}`;

// ---- Vaga de garagem ----

/** Campos do Flow "Vaga de garagem": torre (opção) e apto (texto). */
export function lerVaga(f: Formulario): Apto | null {
  const d = f.dados;
  const torre = lerOpcao(d.torre ?? d.bloco);
  return lerUnidade(txt(d.apto ?? d.apartamento ?? d.unidade, 40), torre || undefined);
}

export const resumoVaga = (a: Apto | null) => `🚗 Consulta de vaga${a ? `: ${nomeApto(a)}` : ''}`;

export function textoVaga(a: Apto | null, u: UnidadeVaga | undefined) {
  if (!a) return 'Não entendi o apartamento. Toque em *Vaga de Garagem* no menu e escreva só o número, por exemplo 302.';
  if (!u) return `Não encontrei o apartamento ${a.numero} na Torre ${a.torre}. Confira a torre e o número e tente de novo pelo menu (*Acesso e Garagem* → *Vaga de Garagem*).`;
  if (!u.vaga) return `🚗 *Vaga de garagem*\n${nomeApto(u)}\n\nA vaga deste apartamento ainda não está cadastrada. Fale com a administração.`;
  return `🚗 *Vaga de garagem*\n${nomeApto(u)}\n\n*Vaga:* ${u.vaga}${u.vaga_pavimento ? `\n*Pavimento:* ${u.vaga_pavimento}` : ''}${u.vaga_tipo ? `\n*Tipo:* ${u.vaga_tipo}` : ''}`;
}

const enviarComBotoes = (lead: Lead, corpo: string, botoes: string[]) =>
  enviarAoMorador(lead, `${corpo}\n[opções: ${botoes.join(' | ')}]`, () => wa.sendButtons(lead.wa_id, corpo, botoes), { direcao: 'automacao', tipo: 'interactive' });

/** Botões da resposta de vaga; o toque volta como texto e é tratado pela Central (server.ts), não pelo Typebot. */
export const BOTAO_OUTRA_VAGA = /^\s*consultar\s+outro\s*$/i;
export const BOTAO_CORRIGIR_CADASTRO = /^\s*corrigir\s+cadastro\s*$/i;
const botaoCorrigir = () => (config.WA_FLOW_CADASTRO_ID ? ['Corrigir cadastro'] : []);

/**
 * Responde a consulta de vaga com o que está em Moradores (substitui o Apps Script da planilha).
 * Quem ainda não tem apartamento no perfil fica ligado ao que consultou, "a confirmar" pela equipe (a consulta não
 * prova quem é, e o cadastro confirmado libera a senha do Wi-Fi). Quem já tem apartamento não é alterado.
 */
export async function responderVaga(lead: Lead, f: Formulario) {
  const a = lerVaga(f);
  const u = a ? await buscarUnidade(a) : undefined;
  const t = textoVaga(a, u);
  const atual = u && (await one<{ unidade_id: number | null }>('SELECT unidade_id FROM leads WHERE id = $1', [lead.id]));
  if (!u || !atual || atual.unidade_id) return enviarAoMorador(lead, t, () => wa.sendText(lead.wa_id, t), { direcao: 'automacao' });
  await vincularMorador(lead.id, u.id, 'morador', undefined, false);
  const corpo = `${t}\n\nGuardei este apartamento no seu cadastro. Na próxima vez, a vaga aparece direto.`;
  return enviarComBotoes(lead, corpo, [...botaoCorrigir(), 'Voltar ao menu']);
}

/**
 * Pedido de vaga (botão do menu ou assistente): quem tem apartamento no perfil recebe a vaga na hora;
 * os outros recebem o formulário.
 */
export async function consultarVaga(lead: Lead): Promise<'direto' | 'formulario' | false> {
  if (!config.WA_FLOW_VAGA_ID) return false;
  const u = await one<UnidadeVaga>(
    'SELECT u.id, u.torre, u.numero, u.vaga, u.vaga_pavimento, u.vaga_tipo FROM leads l JOIN unidades u ON u.id = l.unidade_id WHERE l.id = $1',
    [lead.id],
  );
  if (!u) return (await enviarFormularioVaga(lead)) && 'formulario';
  await enviarComBotoes(lead, textoVaga(u, u), ['Consultar outro', ...botaoCorrigir(), 'Voltar ao menu']);
  return 'direto';
}

/** Botão "Vaga de Garagem" do menu. */
export const BOTAO_VAGA = /^\s*vaga\s+(de|da)\s+garagem\s*$/i;

/** Manda o formulário de vaga (se o ID do Flow estiver configurado). */
export async function enviarFormularioVaga(lead: Lead) {
  if (!config.WA_FLOW_VAGA_ID) return false;
  const corpo = 'Informe a torre e o apartamento para ver a sua vaga de garagem.';
  await enviarAoMorador(
    lead,
    `${corpo}\n[formulário: Consultar vaga]`,
    () => wa.sendFlow(lead.wa_id, { flowId: config.WA_FLOW_VAGA_ID!, token: `vaga-${lead.wa_id}`, corpo, botao: 'Consultar vaga', tela: 'VAGA' }),
    { direcao: 'automacao', tipo: 'interactive' },
  );
  return true;
}

// ---- Cadastro do morador ----

export interface DadosCadastro {
  nome: string;
  apto: Apto | null;
  vinculo: string;
}

/**
 * Campos do Flow de cadastro: nome, torre, andar, final (apto = andar × 100 + final) e vinculo.
 * Também aceita o apartamento escrito num campo só (apartamento / apto).
 */
export function lerCadastro(f: Formulario): DadosCadastro {
  const d = f.dados;
  const torre = lerOpcao(d.torre ?? d.bloco);
  const andar = Number(/\d+/.exec(txt(d.andar, 20))?.[0]);
  const final = Number(/\d+/.exec(txt(d.final, 20))?.[0]);
  const apto =
    andar >= 1 && andar <= 99 && final >= 1 && final <= 99
      ? lerUnidade(String(andar * 100 + final), torre || undefined)
      : lerUnidade(txt(d.apartamento ?? d.apto ?? d.unidade, 40), torre || undefined);
  return { nome: txt(d.nome, 120), apto, vinculo: lerVinculo(lerOpcao(d.vinculo)) ?? 'morador' };
}

export const resumoCadastro = (c: DadosCadastro) =>
  `🪪 Cadastro: ${[c.nome, c.apto ? nomeApto(c.apto) : 'apartamento não informado', nomeVinculo(c.vinculo)].filter(Boolean).join(' · ')}`;

const MAX_PEDIDOS = 3;

export async function enviarFormularioCadastro(lead: Lead, corpo: string, botao = 'Fazer cadastro') {
  await enviarAoMorador(
    lead,
    `${corpo}\n[formulário: ${botao}]`,
    () => wa.sendFlow(lead.wa_id, { flowId: config.WA_FLOW_CADASTRO_ID!, token: `cadastro-${lead.wa_id}`, corpo, botao, tela: 'CADASTRO' }),
    { direcao: 'automacao', tipo: 'interactive' },
  );
}

/** Cadastro pedido pelo morador (botão "Corrigir cadastro" ou assistente). */
export async function enviarCadastroPedido(lead: Lead) {
  if (!config.WA_FLOW_CADASTRO_ID) return false;
  const l = await one<{ unidade_id: number | null }>('SELECT unidade_id FROM leads WHERE id = $1', [lead.id]);
  if (l?.unidade_id) await enviarFormularioCadastro(lead, 'Confira e corrija seu cadastro de morador (torre, apartamento e vínculo).', 'Corrigir cadastro');
  else await enviarFormularioCadastro(lead, 'Faça seu cadastro de morador: leva menos de 1 minuto.');
  return true;
}

/**
 * Primeira conversa de quem ainda não tem apartamento: manda o formulário de cadastro antes do menu (não bloqueia o atendimento).
 * Quem pular é lembrado só depois de CADASTRO_LEMBRETE_DIAS, e no máximo 3 vezes. A marcação é atômica: duas mensagens
 * seguidas não mandam o formulário duas vezes.
 */
export async function talvezPedirCadastro(lead: Lead) {
  if (!config.WA_FLOW_CADASTRO_ID || lead.unidade_id) return false;
  const r = await one<{ cadastro_pedidos: number }>(
    `UPDATE leads SET cadastro_pedido_em = now(), cadastro_pedidos = cadastro_pedidos + 1
     WHERE id = $1 AND unidade_id IS NULL AND cadastro_pedidos < $2
       AND (cadastro_pedido_em IS NULL OR cadastro_pedido_em < now() - make_interval(days => $3))
     RETURNING cadastro_pedidos`,
    [lead.id, MAX_PEDIDOS, config.CADASTRO_LEMBRETE_DIAS],
  );
  if (!r) return false;
  const corpo =
    r.cadastro_pedidos === 1
      ? 'Olá! Para a administração saber de qual apartamento você é, faça um cadastro rápido (menos de 1 minuto). Se preferir, pode pular: o menu vem logo abaixo.'
      : 'Lembrete: você ainda não fez seu cadastro de morador. Leva menos de 1 minuto. Se preferir, pode pular: o menu vem logo abaixo.';
  await enviarFormularioCadastro(lead, corpo);
  return true;
}

/** Resposta do formulário de cadastro: liga ao apartamento como "a confirmar" e agradece. */
export async function registrarCadastro(lead: Lead, c: DadosCadastro) {
  const u = c.apto ? await buscarUnidade(c.apto) : undefined;
  if (!u) {
    const corpo = c.apto
      ? `Não encontrei o apartamento ${c.apto.numero} na Torre ${c.apto.torre}. Confira a torre, o andar e o final e envie de novo.`
      : 'Não entendi o apartamento. Confira a torre, o andar e o final e envie de novo.';
    if (config.WA_FLOW_CADASTRO_ID) await enviarFormularioCadastro(lead, corpo, 'Corrigir cadastro');
    else await enviarAoMorador(lead, corpo, () => wa.sendText(lead.wa_id, corpo), { direcao: 'automacao' });
    return { ok: false as const };
  }
  if (c.nome) await query('UPDATE leads SET nome = COALESCE(nome, $2) WHERE id = $1', [lead.id, c.nome]);
  await vincularMorador(lead.id, u.id, c.vinculo, undefined, false);
  const primeiro = c.nome.split(/\s+/)[0];
  const t = `Obrigado${primeiro ? `, ${primeiro}` : ''}! Cadastro recebido: ${nomeApto(u)} (${nomeVinculo(c.vinculo)}). A administração vai conferir e confirmar.`;
  await enviarAoMorador(lead, t, () => wa.sendText(lead.wa_id, t), { direcao: 'automacao' });
  return { ok: true as const, unidadeId: u.id };
}

// ---------------------------------------------------------------- etapa 5: importar telefones

/**
 * Um número da lista colada, no formato da Meta. Sem o 55, só vira número do Brasil quando parece um:
 * 11 dígitos com 9 depois do DDD (celular) ou 10 dígitos (fixo ou celular antigo). O resto já vem com o código do país
 * (é o caso do export do Make, que guarda o número como a Meta manda, inclusive os de fora, como 34… e 1…).
 */
export function telefoneDaLista(texto: string): string | null {
  const t = texto.trim();
  if (!t || /[a-z]/i.test(t)) return null;
  const d = t.replace(/\D/g, '');
  if (!t.startsWith('+') && ((d.length === 11 && d[2] === '9') || (d.length === 10 && /[2-9]/.test(d[2])))) return '55' + d;
  return d.length >= 11 && d.length <= 15 ? d : null;
}

/** Origem gravada no contato importado da lista; em Conversas ele só aparece depois de trocar mensagem (ou na busca). */
export const ORIGEM_LISTA = 'Lista de telefones (bot antigo)';

export interface ResultadoTelefones {
  novos: number;
  existentes: number;
  invalidos: string[];
}

/**
 * Traz contatos de uma lista colada (um número por linha, ou separados por vírgula/ponto e vírgula), como os do
 * Data Store do Make. Não manda mensagem e não mexe em quem já existe; o contato só aparece em Conversas quando escrever.
 * Linhas com letras (ex.: sessionId do Make, "Empty") e números curtos (ex.: versão) são ignorados sem aviso.
 */
export async function importarTelefones(texto: string, usuarioId?: number): Promise<ResultadoTelefones> {
  const numeros = new Set<string>();
  const invalidos: string[] = [];
  for (const parte of String(texto ?? '').split(/[\n\r,;\t]+/)) {
    const p = parte.trim();
    if (!p || /[a-z]/i.test(p) || p.replace(/\D/g, '').length < 8) continue;
    const n = telefoneDaLista(p);
    if (n) numeros.add(n);
    else invalidos.push(p.slice(0, 30));
  }
  let novos = 0;
  for (const n of numeros) {
    const r = await one<{ id: number }>("INSERT INTO leads (wa_id, origem) VALUES ($1, $2) ON CONFLICT (wa_id) DO NOTHING RETURNING id", [n, ORIGEM_LISTA]);
    if (r) {
      novos++;
      await logActivity(r.id, 'importado', 'Contato importado da lista de telefones', undefined, usuarioId);
    }
  }
  return { novos, existentes: numeros.size - novos, invalidos };
}
