import { z } from 'zod';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const list = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(3100),
  HOST: z.string().default('0.0.0.0'),

  // condominio = Central do condomínio (menu, telas e palavras de condomínio); crm = CRM de vendas da JapaX.
  PERFIL: z.enum(['condominio', 'crm']).default('condominio'),
  // Nome do condomínio mostrado no painel, no app e nos e-mails (modo condomínio).
  CONDOMINIO_NOME: z.string().default('Residencial Max Buriti'),
  // Para criar a lista de apartamentos sem planilha: torres, andares e apartamentos por andar (101…1208).
  CONDOMINIO_TORRES: z.string().default('A,B').transform((v) => v.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)),
  CONDOMINIO_ANDARES: z.coerce.number().int().min(1).max(60).default(12),
  CONDOMINIO_APTOS_POR_ANDAR: z.coerce.number().int().min(1).max(99).default(8),

  // Chamados (etapa 3). ID do WhatsApp Flow "Abrir Chamado": com ele, o botão do menu manda o formulário (vazio = só o Make manda).
  WA_FLOW_CHAMADO_ID: optional,
  // Etapa 4. ID do WhatsApp Flow "Vaga de garagem" (campos torre e apto): o botão "Vaga de Garagem" do menu manda o formulário
  // e a Central responde com a vaga do apartamento (vazio = só o Make manda).
  WA_FLOW_VAGA_ID: optional,
  // ID do WhatsApp Flow de cadastro (nome, torre, andar, final, vínculo; modelo em docs/maxburiti/flows/cadastro.json).
  // Vazio = a Central não pede cadastro; a equipe liga o morador ao apartamento pelo painel.
  WA_FLOW_CADASTRO_ID: optional,
  // Quem não preencher o cadastro é lembrado de novo depois destes dias (no máximo 3 vezes no total).
  CADASTRO_LEMBRETE_DIAS: z.coerce.number().int().min(1).max(365).default(7),
  // Conversa pausada em que o morador escreveu e a equipe não respondeu nestes minutos volta para o assistente de IA.
  // Vazio = 20 no condomínio (desligado no CRM); 0 = nunca volta sozinho.
  BOT_RETORNO_MINUTOS: z.coerce.number().int().min(0).max(1440).optional(),
  // Template de utilidade para avisar o morador fora da janela de 24h: {{1}} protocolo, {{2}} categoria, {{3}} novo status.
  CHAMADO_TEMPLATE: z.string().default('chamado_atualizado'),
  // Portal de assistência técnica da construtora (problema dentro do apartamento).
  CONDOMINIO_PORTAL_CONSTRUTORA: z.string().default('https://vegatrinus.cvcrm.com.br/cliente/'),

  DATABASE_URL: z.string().default('postgres://crm:crm@localhost:5432/crm'),

  WA_PHONE_NUMBER_ID: optional,
  WA_ACCESS_TOKEN: optional,
  WA_APP_SECRET: optional,
  WA_VERIFY_TOKEN: optional,
  WA_GRAPH_VERSION: z.string().default('v23.0'),
  // Conta do WhatsApp Business (WABA): usada para listar os templates aprovados no painel.
  WA_WABA_ID: optional,

  // Para onde o webhook da Meta é repassado (ex.: o webhook do Make). Vários separados por vírgula.
  FORWARD_WEBHOOK_URLS: list,

  // Typebot ligado direto ao CRM (sem Make). Vazio = desligado.
  TYPEBOT_URL: z.string().default('https://typebot.io'),
  TYPEBOT_PUBLIC_ID: optional,
  TYPEBOT_API_TOKEN: optional,
  // Para editar o fluxo pelo painel: ID do bot no editor (URL /typebots/<id>/edit) e endereço do editor.
  TYPEBOT_ID: optional,
  TYPEBOT_BUILDER_URL: z.string().default('https://app.typebot.io'),

  // E-mail de convite (Resend). Sem a chave, o painel mostra o link do convite para copiar.
  RESEND_API_KEY: optional,
  EMAIL_FROM: z.string().default('JapaX CRM <convites@japax01.com.br>'),
  // Endereço público do painel, usado nos links dos e-mails.
  PUBLIC_URL: z.string().default('https://crm.japax01.com.br'),

  // Agente de IA (Claude). Sem a chave, o agente fica indisponível no painel.
  ANTHROPIC_API_KEY: optional,
  AGENTE_MODELO: z.string().default('claude-opus-5-5'),

  // Notificações push. Vazio = o CRM gera as chaves e guarda no banco.
  VAPID_PUBLIC_KEY: optional,
  VAPID_PRIVATE_KEY: optional,

  // Token que o Make usa para registrar no CRM as mensagens que a automação enviou.
  API_TOKEN: optional,

  ADMIN_USER: z.string().default('admin'),
  ADMIN_PASSWORD: optional,
  DEMO_MODE: bool,
});

export type Config = z.infer<typeof schema>;
export const config: Config = schema.parse(process.env);
