import { config } from './config.js';
import { pool } from './db.js';
import { migrate } from './scripts/migrate.js';
import { buildServer } from './server.js';
import { iniciarOrganizador } from './crm/agente.js';
import { iniciarTransmissoes } from './crm/transmissoes.js';
import { iniciarRetorno } from './crm/retorno.js';

const applied = await migrate();
if (applied.length) console.log(`Migrações aplicadas: ${applied.join(', ')}`);

const app = buildServer();
await app.listen({ port: config.PORT, host: config.HOST });
iniciarOrganizador();
iniciarTransmissoes();
iniciarRetorno();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
}
