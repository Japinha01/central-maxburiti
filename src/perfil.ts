import { config } from './config.js';

/**
 * Perfil da instância. Mesmo motor do CRM JapaX; no modo condomínio mudam menu, telas, palavras e marca.
 * Mantém o resto do código igual ao CRM para facilitar trazer correções de lá.
 */
export const condominio = config.PERFIL === 'condominio';

export const marca = condominio
  ? { app: 'Central Max Buriti', sigla: 'MB', titulo: 'Central', sub: config.CONDOMINIO_NOME, quem: `do ${config.CONDOMINIO_NOME}`, cor: '#0f4526' }
  : { app: 'JapaX CRM', sigla: 'JX', titulo: 'JapaX', sub: 'CRM de atendimento', quem: 'da JapaX', cor: '#15131f' };

/** Palavras que mudam com o perfil. */
export const termo = condominio
  ? { contato: 'morador', Contato: 'Morador', transmissoes: 'avisos', Transmissoes: 'Avisos', Bot: 'Assistente' }
  : { contato: 'lead', Contato: 'Lead', transmissoes: 'transmissões', Transmissoes: 'Transmissões', Bot: 'Bot de atendimento' };
