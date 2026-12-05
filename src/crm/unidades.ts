import { pool, query, one } from '../db.js';
import { config } from '../config.js';
import { logActivity, normalizePhone } from './leads.js';

/** Apartamentos, vagas e ligação morador ↔ apartamento (modo condomínio). */

export const VINCULOS: [string, string][] = [
  ['proprietario', 'Proprietário'],
  ['inquilino', 'Inquilino'],
  ['morador', 'Morador'],
  ['outro', 'Outro'],
];
export const nomeVinculo = (v: string | null) => VINCULOS.find(([k]) => k === v)?.[1] ?? null;

export interface Unidade {
  id: number;
  torre: string;
  numero: string;
}

const semAcento = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/**
 * Entende como a pessoa escreve o apartamento: "A 302", "A-302", "Torre A apto 302", "302A", "302 B".
 * Com a torre em outra coluna, basta o número.
 */
export function lerUnidade(texto: string, torreColuna?: string): { torre: string; numero: string } | null {
  const t = semAcento(String(texto ?? '')).replace(/\b(torre|bloco|apto?|apartamento|unidade|ap|n[ºo°]?)\b\.?/g, ' ').toUpperCase();
  const num = /(\d{3,4})/.exec(t)?.[1];
  if (!num) return null;
  let torre = torreColuna ? semAcento(torreColuna).replace(/\b(torre|bloco)\b/g, '').trim().toUpperCase() : '';
  if (!torre) torre = /\b([A-Z])\b/.exec(t.replace(num, ' '))?.[1] ?? /(?:^|\d)([A-Z])(?:$|\d|\W)/.exec(t)?.[1] ?? '';
  if (!/^[A-Z0-9]{1,3}$/.test(torre)) return null;
  return { torre, numero: String(Number(num)) };
}

export const unidadePorTexto = async (texto: string) => {
  const u = lerUnidade(texto);
  return u ? one<Unidade>('SELECT id, torre, numero FROM unidades WHERE torre = $1 AND numero = $2', [u.torre, u.numero]) : undefined;
};

/**
 * Liga (ou desliga, com unidadeId null) o contato a um apartamento e registra na linha do tempo.
 * confirmado = feito pela equipe (ficha, lista, planilha). O cadastro feito pelo próprio morador no WhatsApp
 * passa confirmado = false e fica "a confirmar" até a equipe confirmar em Moradores.
 */
export async function vincularMorador(leadId: number, unidadeId: number | null, vinculo: string | null, usuarioId?: number, confirmado = true) {
  const v = unidadeId && VINCULOS.some(([k]) => k === vinculo) ? vinculo : null;
  const antes = await one<{ unidade_id: number | null; vinculo: string | null; unidade_confirmada_em: Date | null }>(
    'SELECT unidade_id, vinculo, unidade_confirmada_em FROM leads WHERE id = $1',
    [leadId],
  );
  if (!antes) return;
  const mesmaUnidade = antes.unidade_id === unidadeId;
  const confirmadaEm = !unidadeId ? null : mesmaUnidade && antes.unidade_confirmada_em ? antes.unidade_confirmada_em : confirmado ? new Date() : null;
  if (mesmaUnidade && antes.vinculo === v && (antes.unidade_confirmada_em ?? null) === confirmadaEm) return;
  await query('UPDATE leads SET unidade_id = $2, vinculo = $3, unidade_confirmada_em = $4, atualizado_em = now() WHERE id = $1', [leadId, unidadeId, v, confirmadaEm]);
  const u = unidadeId ? await one<Unidade>('SELECT id, torre, numero FROM unidades WHERE id = $1', [unidadeId]) : undefined;
  const texto = !u
    ? 'Tirado do apartamento'
    : mesmaUnidade && antes.vinculo === v && !antes.unidade_confirmada_em
      ? `Apartamento confirmado: ${u.torre} ${u.numero}`
      : `Apartamento: ${u.torre} ${u.numero}${v ? ` (${nomeVinculo(v)})` : ''}${confirmadaEm ? '' : ' · cadastro pelo WhatsApp, falta confirmar'}`;
  await logActivity(leadId, 'unidade', texto, undefined, usuarioId);
}

/** A equipe confirma o apartamento que o morador informou no cadastro. */
export async function confirmarCadastro(leadId: number, usuarioId?: number) {
  const l = await one<{ unidade_id: number | null; vinculo: string | null }>('SELECT unidade_id, vinculo FROM leads WHERE id = $1 AND unidade_confirmada_em IS NULL', [leadId]);
  if (!l?.unidade_id) return false;
  await vincularMorador(leadId, l.unidade_id, l.vinculo, usuarioId, true);
  return true;
}

/** Apartamento confirmado pela equipe: só esses recebem informação sensível (ex.: senha do Wi-Fi, etapa 6). */
export const moradorConfirmado = (l: { unidade_id?: number | null; unidade_confirmada_em?: Date | null }) => !!l.unidade_id && !!l.unidade_confirmada_em;

/** Cria os apartamentos que faltam (torres × andares × aptos por andar). Não mexe nos que já existem. */
export async function gerarUnidades(): Promise<number> {
  const torres = config.CONDOMINIO_TORRES;
  const res = await pool.query(
    `INSERT INTO unidades (torre, numero)
     SELECT t, (andar * 100 + apto)::text FROM unnest($1::text[]) t, generate_series(1, $2::int) andar, generate_series(1, $3::int) apto
     ON CONFLICT (torre, numero) DO NOTHING`,
    [torres, config.CONDOMINIO_ANDARES, config.CONDOMINIO_APTOS_POR_ANDAR],
  );
  return res.rowCount ?? 0;
}

// ---- Importação da planilha de vagas ----

type Campo = 'torre' | 'unidade' | 'vaga' | 'pavimento' | 'tipo' | 'area' | 'nome' | 'telefone' | 'vinculo' | 'obs';

/** Nomes de coluna aceitos (sem acento, minúsculo). A ordem importa: o mais específico primeiro. */
const SINONIMOS: [Campo, RegExp][] = [
  ['vinculo', /vinculo|situacao|proprietario ou inquilino|tipo (de )?morador/],
  ['telefone', /telefone|celular|whats|fone|contato/],
  ['nome', /^(nome|morador|proprietario|responsavel|condomino)/],
  ['torre', /^(torre|bloco)$/],
  ['unidade', /unidade|apto|apartamento|^ap$|^apt$/],
  ['area', /area|m2|m²|metragem/],
  ['pavimento', /pavimento|piso|subsolo|andar da vaga|^local/],
  ['tipo', /tipo|cobertura/],
  ['vaga', /vaga|garagem|box/],
  ['obs', /obs/],
];

function mapearColunas(cab: string[]): Partial<Record<Campo, number>> {
  const m: Partial<Record<Campo, number>> = {};
  cab.forEach((h, i) => {
    const n = semAcento(h).replace(/[^a-z0-9² ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!n) return;
    const campo = SINONIMOS.find(([, re]) => re.test(n))?.[0];
    if (campo && m[campo] == null) m[campo] = i;
  });
  return m;
}

const lerArea = (v: string) => {
  const s = v.replace(/m2|m²/gi, '').trim();
  if (!s) return null;
  const n = Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s);
  return Number.isFinite(n) && n > 0 && n < 10000 ? Math.round(n * 100) / 100 : null;
};

export const lerVinculo = (v: string) => {
  const s = semAcento(v);
  if (!s) return null;
  if (s.startsWith('propri') || s.startsWith('dono')) return 'proprietario';
  if (s.startsWith('inquil') || s.startsWith('locat') || s.startsWith('alug')) return 'inquilino';
  if (s.startsWith('morad')) return 'morador';
  return 'outro';
};

/** Pavimento e tipo escritos do jeito do quadro de vagas (SS1, Térreo, PG1 · Coberta…). */
const lerPavimento = (v: string) => {
  const s = semAcento(v).replace(/\s+/g, '');
  if (!s) return null;
  if (s === 'terreo' || s === 't') return 'Térreo';
  if (/^(ss|g|pg)\d*$/.test(s)) return s.toUpperCase();
  // "SUBSOLO", "LAZER" (planilha em maiúsculas) → "Subsolo", "Lazer".
  const t = v.trim();
  return t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t;
};
const lerTipo = (v: string) => {
  const s = semAcento(v);
  if (!s) return null;
  if (s.startsWith('semi')) return 'Semidescoberta';
  if (s.startsWith('desc')) return 'Descoberta';
  if (s.startsWith('cob')) return 'Coberta';
  return v.trim();
};

interface LinhaUnidade {
  torre: string;
  numero: string;
  vagas: string[];
  pavimentos: string[];
  tipos: string[];
  area: number | null;
  obs: string | null;
}

export interface ResultadoImportacao {
  unidades: number;
  novas: number;
  moradores: number;
  ignoradas: { linha: number; motivo: string }[];
}

const junta = (l: string[]) => (l.length ? [...new Set(l)].join(' + ') : null);

/**
 * Importa o quadro de vagas: uma linha por apartamento (ou por vaga, se o apartamento tem mais de uma).
 * Atualiza os apartamentos que estão na planilha e não apaga os que não estão.
 * Se a planilha tiver telefone, liga o contato do WhatsApp ao apartamento.
 */
export async function importarVagas(linhas: string[][], usuarioId?: number): Promise<ResultadoImportacao> {
  // O cabeçalho é a primeira linha (entre as 10 primeiras) que tem a coluna de apartamento.
  let iCab = -1;
  let col: Partial<Record<Campo, number>> = {};
  for (let i = 0; i < Math.min(linhas.length, 10); i++) {
    const m = mapearColunas(linhas[i]);
    if (m.unidade != null) {
      iCab = i;
      col = m;
      break;
    }
  }
  if (iCab < 0) throw new Error('Não achei a coluna do apartamento. A primeira linha precisa ter os títulos, por exemplo: Torre, Apto, Vaga, Pavimento, Tipo, Área.');

  const val = (l: string[], c: Campo) => (col[c] != null ? String(l[col[c]!] ?? '').trim() : '');
  const ignoradas: ResultadoImportacao['ignoradas'] = [];
  const porUnidade = new Map<string, LinhaUnidade>();
  const contatos: { linha: number; chave: string; wa: string; nome: string | null; vinculo: string | null }[] = [];

  linhas.slice(iCab + 1).forEach((l, i) => {
    const n = iCab + i + 2; // número da linha como aparece no Excel
    const bruto = val(l, 'unidade');
    if (!bruto && !val(l, 'vaga')) return; // linha vazia ou de total
    const u = lerUnidade(bruto, val(l, 'torre') || undefined);
    if (!u) {
      ignoradas.push({ linha: n, motivo: bruto ? `apartamento "${bruto.slice(0, 30)}" não reconhecido` : 'sem apartamento' });
      return;
    }
    const chave = `${u.torre}|${u.numero}`;
    const atual = porUnidade.get(chave) ?? { ...u, vagas: [], pavimentos: [], tipos: [], area: null, obs: null };
    const vaga = val(l, 'vaga');
    if (vaga && !atual.vagas.includes(vaga)) {
      atual.vagas.push(vaga);
      const a = lerArea(val(l, 'area'));
      if (a != null) atual.area = Math.round(((atual.area ?? 0) + a) * 100) / 100;
    }
    const pav = lerPavimento(val(l, 'pavimento'));
    if (pav) atual.pavimentos.push(pav);
    const tipo = lerTipo(val(l, 'tipo'));
    if (tipo) atual.tipos.push(tipo);
    atual.obs = val(l, 'obs') || atual.obs;
    porUnidade.set(chave, atual);

    const tel = val(l, 'telefone');
    if (tel) {
      const wa = normalizePhone(tel);
      if (!wa) ignoradas.push({ linha: n, motivo: `telefone "${tel.slice(0, 20)}" inválido (apartamento importado)` });
      else contatos.push({ linha: n, chave, wa, nome: val(l, 'nome') || null, vinculo: lerVinculo(val(l, 'vinculo')) });
    }
  });

  if (!porUnidade.size) throw new Error('Nenhum apartamento reconhecido na planilha.');

  const client = await pool.connect();
  let novas = 0;
  const ids = new Map<string, number>();
  const tem = (c: Campo) => col[c] != null;
  try {
    await client.query('BEGIN');
    for (const [chave, u] of porUnidade) {
      // Coluna que não existe na planilha não apaga o que já estava salvo.
      const r = await client.query<{ id: number; nova: boolean }>(
        `INSERT INTO unidades (torre, numero, vaga, vaga_pavimento, vaga_tipo, vaga_area, observacoes)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (torre, numero) DO UPDATE SET
           vaga = CASE WHEN $8 THEN EXCLUDED.vaga ELSE unidades.vaga END,
           vaga_pavimento = CASE WHEN $9 THEN EXCLUDED.vaga_pavimento ELSE unidades.vaga_pavimento END,
           vaga_tipo = CASE WHEN $10 THEN EXCLUDED.vaga_tipo ELSE unidades.vaga_tipo END,
           vaga_area = CASE WHEN $11 THEN EXCLUDED.vaga_area ELSE unidades.vaga_area END,
           observacoes = CASE WHEN $12 THEN EXCLUDED.observacoes ELSE unidades.observacoes END
         RETURNING id, (xmax = 0) AS nova`,
        [u.torre, u.numero, junta(u.vagas), junta(u.pavimentos), junta(u.tipos), u.area, u.obs, tem('vaga'), tem('pavimento'), tem('tipo'), tem('area'), tem('obs')],
      );
      ids.set(chave, r.rows[0].id);
      if (r.rows[0].nova) novas++;
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  let moradores = 0;
  for (const c of contatos) {
    const lead = await one<{ id: number }>(
      `INSERT INTO leads (wa_id, nome) VALUES ($1, $2)
       ON CONFLICT (wa_id) DO UPDATE SET nome = COALESCE(leads.nome, EXCLUDED.nome)
       RETURNING id`,
      [c.wa, c.nome],
    );
    await vincularMorador(lead!.id, ids.get(c.chave)!, c.vinculo ?? 'morador', usuarioId);
    moradores++;
  }
  return { unidades: porUnidade.size, novas, moradores, ignoradas };
}
