import pg from 'pg';
import { config } from './config.js';

// bigint (int8) e numeric chegam como string por padrão; ids bigserial cabem em number.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

export const pool = new pg.Pool({ connectionString: config.DATABASE_URL, max: 10 });

export type Db = Pick<pg.PoolClient, 'query'>;

export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool.query<T>(text, params);
  return res.rows;
}

export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []): Promise<T | undefined> {
  const rows = await query<T>(text, params);
  return rows[0];
}

/** Erros em que o Postgres desfez a transação por conflito com outra: repetir é seguro. */
const CONFLITO = new Set(['40P01' /* deadlock_detected */, '40001' /* serialization_failure */]);

/**
 * Roda fn numa transação. Em deadlock (ou falha de serialização) repete até 3 vezes:
 * o Postgres já desfez tudo, e as funções passadas aqui só mexem no banco.
 */
export async function tx<T>(fn: (db: pg.PoolClient) => Promise<T>, tentativas = 3): Promise<T> {
  for (let i = 1; ; i++) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (i >= tentativas || !CONFLITO.has((err as any)?.code)) throw err;
    } finally {
      client.release();
    }
    await new Promise((r) => setTimeout(r, 20 * i + Math.random() * 30));
  }
}
