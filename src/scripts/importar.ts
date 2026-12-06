import { readFileSync } from 'node:fs';
import { pool } from '../db.js';
import { lerPlanilha } from '../crm/planilha.js';
import { importarVagas } from '../crm/unidades.js';
import { importarTelefones } from '../crm/moradores.js';

/**
 * Importação pela linha de comando, para a virada na VPS (os dados chegam pela entrada padrão e nunca ficam no Git):
 *   docker compose exec -T app node dist/scripts/importar.js vagas planilha.xlsx < Vagas_MB.xlsx
 *   docker compose exec -T app node dist/scripts/importar.js telefones < telefones.txt
 * Faz o mesmo que os botões "Importar planilha de vagas" e "Importar telefones" da tela Moradores.
 */
async function main() {
  const [tipo, nome = 'planilha.xlsx'] = process.argv.slice(2);
  const dados = readFileSync(0);
  if (tipo === 'vagas') {
    const r = await importarVagas(lerPlanilha(dados, nome));
    console.log(`Vagas: ${r.unidades} apartamentos (${r.novas} novos), ${r.moradores} moradores ligados, ${r.ignoradas.length} linhas ignoradas.`);
    for (const i of r.ignoradas) console.log(`  linha ${i.linha}: ${i.motivo}`);
  } else if (tipo === 'telefones') {
    const r = await importarTelefones(dados.toString('utf8'));
    console.log(`Telefones: ${r.novos} novos, ${r.existentes} já existiam, ${r.invalidos.length} inválidos.`);
  } else {
    throw new Error('Use: importar.js vagas [nome.xlsx|nome.csv] < arquivo  ou  importar.js telefones < lista.txt');
  }
}

main()
  .then(() => pool.end())
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
