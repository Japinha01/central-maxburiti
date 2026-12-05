import { one, query } from '../db.js';

/** Configurações guardadas no banco (editáveis pelo painel). */
export async function getSetting<T>(chave: string, padrao: T): Promise<T> {
  const row = await one<{ valor: T }>('SELECT valor FROM configuracoes WHERE chave = $1', [chave]);
  return row ? row.valor : padrao;
}

export async function setSetting(chave: string, valor: unknown) {
  await query(
    `INSERT INTO configuracoes (chave, valor, atualizado_em) VALUES ($1, $2, now())
     ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`,
    [chave, JSON.stringify(valor)],
  );
}
