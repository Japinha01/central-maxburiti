import { z } from 'zod';
import { config } from '../config.js';
import { query } from '../db.js';
import { getSetting, setSetting } from './settings.js';

/**
 * Fluxo do bot editado no painel. Ao publicar, viramos isso num typebot (formato v6),
 * atualizamos o bot no Typebot pela API e publicamos.
 */

export const opcaoSchema = z.object({
  titulo: z.string().trim().min(1).max(24),
  projetoId: z.number().int().positive().nullable(),
  resposta: z.string().trim().max(1000).default(''),
});

export const fluxoSchema = z.object({
  boasVindas: z.string().trim().min(1).max(1000),
  perguntaNome: z.string().trim().max(300).default(''), // vazio = não pergunta (usa o nome do WhatsApp)
  textoMenu: z.string().trim().min(1).max(1000),
  opcoes: z.array(opcaoSchema).min(1).max(10),
  mensagemFinal: z.string().trim().min(1).max(1000),
});

export type Fluxo = z.infer<typeof fluxoSchema>;
export type Opcao = z.infer<typeof opcaoSchema>;

export interface FluxoSalvo {
  fluxo: Fluxo;
  publicadoEm: string | null;
  erro: string | null;
}

export async function fluxoPadrao(): Promise<Fluxo> {
  const projetos = await query<{ id: number; nome: string }>('SELECT id, nome FROM projetos WHERE NOT arquivado ORDER BY ordem, id');
  const curto = (n: string) => n.replace(/\s*\(.*\)\s*$/, '').slice(0, 24);
  return {
    boasVindas: 'Olá! 👋 Aqui é a *JapaX Softwares*.',
    perguntaNome: 'Como posso te chamar?',
    textoMenu: 'Prazer, {{nome}}! Sobre o que você quer falar?',
    opcoes: [...projetos.slice(0, 9).map((p) => ({ titulo: curto(p.nome), projetoId: p.id, resposta: '' })), { titulo: 'Outro assunto', projetoId: null, resposta: '' }],
    mensagemFinal: 'Obrigado, {{nome}}! Já avisei a equipe sobre *{{assunto}}* e em instantes alguém te responde por aqui. 🙌',
  };
}

export async function getFluxo(): Promise<FluxoSalvo> {
  const salvo = await getSetting<FluxoSalvo | null>('fluxo_bot', null);
  return salvo ?? { fluxo: await fluxoPadrao(), publicadoEm: null, erro: null };
}

export async function saveFluxo(f: FluxoSalvo) {
  await setSetting('fluxo_bot', f);
}

/** Liga/desliga o bot sem mexer no .env. Padrão: ligado se houver TYPEBOT_PUBLIC_ID. */
export async function botAtivo(): Promise<boolean> {
  if (!config.TYPEBOT_PUBLIC_ID) return false;
  return getSetting<boolean>('bot_ativo', true);
}

/** Projeto ligado à opção escolhida no menu (pelo fluxo salvo no painel). */
export async function projetoDaOpcao(opcao: string): Promise<number | null | undefined> {
  const salvo = await getSetting<FluxoSalvo | null>('fluxo_bot', null);
  const o = salvo?.fluxo.opcoes.find((x) => x.titulo.toLowerCase() === opcao.trim().toLowerCase());
  return o ? o.projetoId : undefined; // undefined = fluxo não conhece a opção
}

// ---------------------------------------------------------------- conversão para Typebot

type Rich = { type: 'p'; children: { text: string; bold?: boolean; italic?: boolean }[] }[];

/** "*negrito*" e "_itálico_" do WhatsApp viram marcações do editor do Typebot. Cada linha vira um parágrafo. */
export function toRichText(texto: string): Rich {
  return texto.split('\n').map((linha) => {
    const children: { text: string; bold?: boolean; italic?: boolean }[] = [];
    const re = /\*([^*\n]+)\*|_([^_\n]+)_/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(linha))) {
      if (m.index > last) children.push({ text: linha.slice(last, m.index) });
      if (m[1] != null) children.push({ text: m[1], bold: true });
      else children.push({ text: m[2], italic: true });
      last = m.index + m[0].length;
    }
    if (last < linha.length || !children.length) children.push({ text: linha.slice(last) });
    return { type: 'p', children };
  });
}

/** Partes do typebot geradas a partir do fluxo (eventos, grupos, arestas e variáveis). */
export function fluxoToTypebot(f: Fluxo) {
  // Sem pergunta de nome, usamos o nome do perfil do WhatsApp onde o texto falar {{nome}}.
  const nomeVar = f.perguntaNome ? '{{nome}}' : '{{nome_whatsapp}}';
  const t = (s: string) => s.replace(/\{\{\s*nome\s*\}\}/g, nomeVar);
  const text = (id: string, s: string) => ({ id, type: 'text', content: { richText: toRichText(t(s)) } });

  const groups: any[] = [];
  const edges: any[] = [{ id: 'edge_start', from: { eventId: 'evt_start' }, to: { groupId: 'grp_boas_vindas' } }];

  const boasVindas: any[] = [text('blk_ola', f.boasVindas)];
  if (f.perguntaNome) {
    boasVindas.push(text('blk_pergunta_nome', f.perguntaNome));
    boasVindas.push({ id: 'blk_nome', type: 'text input', options: { labels: { placeholder: 'Seu nome' }, variableId: 'var_nome' }, outgoingEdgeId: 'edge_menu' });
    groups.push({ id: 'grp_boas_vindas', title: 'Boas-vindas', graphCoordinates: { x: 0, y: 120 }, blocks: boasVindas });
    edges.push({ id: 'edge_menu', from: { blockId: 'blk_nome' }, to: { groupId: 'grp_menu' } });
  } else {
    // Boas-vindas e menu no mesmo grupo.
    groups.push({ id: 'grp_boas_vindas', title: 'Boas-vindas', graphCoordinates: { x: 0, y: 120 }, blocks: boasVindas });
  }

  const items = f.opcoes.map((o, i) => ({ id: `itm_${i}`, content: o.titulo, outgoingEdgeId: `edge_itm_${i}` }));
  const menuBlocks = [text('blk_menu_txt', f.textoMenu), { id: 'blk_menu', type: 'choice input', items, options: { variableId: 'var_assunto' } }];
  if (f.perguntaNome) groups.push({ id: 'grp_menu', title: 'Menu', graphCoordinates: { x: 420, y: 120 }, blocks: menuBlocks });
  else groups[0].blocks.push(...menuBlocks);

  f.opcoes.forEach((o, i) => {
    if (o.resposta) {
      groups.push({ id: `grp_op_${i}`, title: o.titulo, graphCoordinates: { x: 840, y: 120 + i * 160 }, blocks: [{ ...text(`blk_op_${i}`, o.resposta), outgoingEdgeId: `edge_op_${i}` }] });
      edges.push({ id: `edge_itm_${i}`, from: { blockId: 'blk_menu', itemId: `itm_${i}` }, to: { groupId: `grp_op_${i}` } });
      edges.push({ id: `edge_op_${i}`, from: { blockId: `blk_op_${i}` }, to: { groupId: 'grp_fim' } });
    } else {
      edges.push({ id: `edge_itm_${i}`, from: { blockId: 'blk_menu', itemId: `itm_${i}` }, to: { groupId: 'grp_fim' } });
    }
  });
  groups.push({ id: 'grp_fim', title: 'Passa para a equipe', graphCoordinates: { x: 1260, y: 120 }, blocks: [text('blk_fim', f.mensagemFinal)] });

  return {
    version: '6',
    events: [{ id: 'evt_start', type: 'start', graphCoordinates: { x: 0, y: 0 }, outgoingEdgeId: 'edge_start' }],
    groups,
    edges,
    variables: [
      { id: 'var_telefone', name: 'telefone' },
      { id: 'var_nome_whatsapp', name: 'nome_whatsapp' },
      { id: 'var_nome', name: 'nome' },
      { id: 'var_assunto', name: 'assunto' },
    ],
  };
}

export const typebotEditavel = () => Boolean(config.TYPEBOT_API_TOKEN && config.TYPEBOT_ID);

/** Atualiza o bot no Typebot e publica. Lança erro com a mensagem da API se falhar. */
export async function publicarNoTypebot(f: Fluxo, fetchImpl: typeof fetch = fetch) {
  if (!typebotEditavel()) throw new Error('Configure TYPEBOT_API_TOKEN e TYPEBOT_ID para publicar pelo painel.');
  const base = config.TYPEBOT_BUILDER_URL.replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${config.TYPEBOT_API_TOKEN}`, 'Content-Type': 'application/json' };
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetchImpl(`${base}/api/v1/typebots/${config.TYPEBOT_ID}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    const data = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) throw new Error(`Typebot ${res.status}: ${data?.message ?? 'erro'}`);
    return data;
  };
  await call('PATCH', '', { typebot: fluxoToTypebot(f), overwrite: true });
  await call('POST', '/publish');
}
