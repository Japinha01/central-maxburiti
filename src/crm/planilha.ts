import { inflateRawSync } from 'node:zlib';

/**
 * Lê uma planilha enviada pelo painel (CSV ou XLSX) e devolve as linhas como texto.
 * Sem dependência externa: o XLSX é um ZIP com XML dentro, e só precisamos da primeira aba.
 */
export function lerPlanilha(data: Buffer, filename = ''): string[][] {
  const zip = data.length > 4 && data.readUInt32LE(0) === 0x04034b50;
  if (zip) return lerXlsx(data);
  if (/\.xls$/i.test(filename) || data.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]))) {
    throw new Error('Planilha no formato antigo (.xls). Abra no Excel ou Google Planilhas e salve como .xlsx ou .csv.');
  }
  return lerCsv(data.toString('utf8'));
}

export function lerCsv(texto: string): string[][] {
  const t = texto.replace(/^﻿/, '');
  const primeira = t.split(/\r?\n/, 1)[0] ?? '';
  // Excel em português salva com ponto e vírgula; Google Planilhas com vírgula.
  const sep = [';', '\t', ','].reduce((a, b) => (primeira.split(b).length > primeira.split(a).length ? b : a), ',');
  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = '';
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') {
        campo += '"';
        i++;
      } else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) {
      linha.push(campo);
      campo = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      linha.push(campo);
      linhas.push(linha);
      linha = [];
      campo = '';
    } else campo += c;
  }
  if (campo !== '' || linha.length) {
    linha.push(campo);
    linhas.push(linha);
  }
  return linhas.map((l) => l.map((v) => v.trim())).filter((l) => l.some((v) => v !== ''));
}

/** Arquivos de dentro do ZIP (só os que pedirmos). */
function unzip(data: Buffer, querer: (nome: string) => boolean): Map<string, Buffer> {
  // Fim do diretório central: assinatura 0x06054b50 nos últimos ~64 KB.
  let fim = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      fim = i;
      break;
    }
  }
  if (fim < 0) throw new Error('Arquivo .xlsx corrompido.');
  const total = data.readUInt16LE(fim + 10);
  let p = data.readUInt32LE(fim + 16);
  const out = new Map<string, Buffer>();
  for (let n = 0; n < total; n++) {
    if (data.readUInt32LE(p) !== 0x02014b50) throw new Error('Arquivo .xlsx corrompido.');
    const metodo = data.readUInt16LE(p + 10);
    const tamanho = data.readUInt32LE(p + 20);
    const lenNome = data.readUInt16LE(p + 28);
    const lenExtra = data.readUInt16LE(p + 30);
    const lenComent = data.readUInt16LE(p + 32);
    const local = data.readUInt32LE(p + 42);
    const nome = data.toString('utf8', p + 46, p + 46 + lenNome);
    p += 46 + lenNome + lenExtra + lenComent;
    if (!querer(nome)) continue;
    const ini = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const bruto = data.subarray(ini, ini + tamanho);
    if (metodo === 0) out.set(nome, bruto);
    else if (metodo === 8) out.set(nome, inflateRawSync(bruto));
    else throw new Error('Compressão do .xlsx não suportada. Salve como .csv.');
  }
  return out;
}

const xmlTexto = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');

/** Junta os pedaços <t> (texto com formatação vem em vários <r><t>). */
const textos = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => xmlTexto(m[1] ?? '')).join('');

const coluna = (ref: string) => {
  let n = 0;
  for (const ch of ref.replace(/\d+/g, '').toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};

export function lerXlsx(data: Buffer): string[][] {
  const arquivos = unzip(data, (n) => /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(n));
  const workbook = arquivos.get('xl/workbook.xml')?.toString('utf8') ?? '';
  const rels = arquivos.get('xl/_rels/workbook.xml.rels')?.toString('utf8') ?? '';
  // Primeira aba, na ordem em que aparece no Excel.
  const rid = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1];
  let alvo = rid ? new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*\\bTarget="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`<Relationship\\b[^>]*\\bTarget="([^"]+)"[^>]*\\bId="${rid}"`).exec(rels)?.[1] : undefined;
  if (alvo) alvo = alvo.startsWith('/') ? alvo.slice(1) : `xl/${alvo}`;
  const sheet = (alvo && arquivos.get(alvo)) || [...arquivos.entries()].find(([n]) => n.startsWith('xl/worksheets/'))?.[1];
  if (!sheet) throw new Error('Não achei nenhuma aba na planilha.');
  const shared = [...(arquivos.get('xl/sharedStrings.xml')?.toString('utf8') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textos(m[1]));

  const linhas: string[][] = [];
  for (const row of sheet.toString('utf8').matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const linha: string[] = [];
    let auto = 0;
    for (const c of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1];
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const idx = ref ? coluna(ref) : auto;
      auto = idx + 1;
      const tipo = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const corpo = c[2] ?? '';
      const v = /<v>([\s\S]*?)<\/v>/.exec(corpo)?.[1];
      let valor = '';
      if (tipo === 's') valor = shared[Number(v)] ?? '';
      else if (tipo === 'inlineStr') valor = textos(corpo);
      else if (v != null) valor = xmlTexto(v);
      while (linha.length < idx) linha.push('');
      linha[idx] = valor.trim();
    }
    if (linha.some((v) => v !== '')) linhas.push(linha);
  }
  return linhas;
}
