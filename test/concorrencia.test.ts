import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pool, one, tx } from '../src/db.js';
import { migrate } from '../src/scripts/migrate.js';
import { recordOutgoing, upsertLead } from '../src/crm/leads.js';

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate();
});
afterAll(async () => {
  await pool.end();
});

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('mensagens gravadas ao mesmo tempo', () => {
  it('status da Meta chegando junto com o registro do envio não dá deadlock', async () => {
    // O caso real: a Central manda o formulário de cadastro e o status "sent" da Meta chega antes de a Central gravar o envio.
    // applyStatus trava o contato e insere a mensagem; recordOutgoing grava a mesma mensagem. Antes: "deadlock detected".
    const lead = await upsertLead('5562988887777', 'Lívia');
    const status = await pool.connect();
    try {
      await status.query('BEGIN');
      await upsertLead(lead.wa_id, undefined, status); // como applyStatus: contato primeiro
      const envio = recordOutgoing(lead.id, { waMessageId: 'wamid.cadastro', direcao: 'automacao', tipo: 'interactive', texto: 'Olá! Faça seu cadastro\n[formulário: Fazer cadastro]', status: 'enviando' });
      await espera(300); // recordOutgoing já começou e espera o contato
      await status.query(
        "INSERT INTO mensagens (lead_id, wa_message_id, direcao, tipo, texto, status) VALUES ($1, 'wamid.cadastro', 'automacao', 'text', NULL, 'sent') ON CONFLICT (wa_message_id) DO NOTHING",
        [lead.id],
      );
      await status.query('COMMIT');
      await envio;
    } finally {
      status.release();
    }
    const m = await one('SELECT texto, status, erro FROM mensagens WHERE wa_message_id = $1', ['wamid.cadastro']);
    expect(m).toMatchObject({ texto: 'Olá! Faça seu cadastro\n[formulário: Fazer cadastro]', status: 'sent', erro: null });
  });

  it('transação desfeita por deadlock é repetida; outros erros não', async () => {
    let vezes = 0;
    const r = await tx(async (db) => {
      vezes++;
      await db.query('SELECT 1');
      if (vezes === 1) throw Object.assign(new Error('deadlock detected'), { code: '40P01' });
      return 'ok';
    });
    expect(r).toBe('ok');
    expect(vezes).toBe(2);

    vezes = 0;
    await expect(
      tx(async () => {
        vezes++;
        throw Object.assign(new Error('outro'), { code: '23505' });
      }),
    ).rejects.toThrow('outro');
    expect(vezes).toBe(1);
  });
});
