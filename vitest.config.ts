import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: {
      NODE_ENV: 'test',
      // crm.test.ts cobre o motor herdado no modo CRM; condominio.test.ts liga o modo condomínio.
      PERFIL: 'crm',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://crm:crm@localhost:5432/crm_test',
      ADMIN_PASSWORD: 'teste',
      DEMO_MODE: 'true',
      API_TOKEN: 'token-teste',
      WA_APP_SECRET: 'segredo',
      WA_PHONE_NUMBER_ID: '',
      WA_ACCESS_TOKEN: '',
      FORWARD_WEBHOOK_URLS: 'https://hook.make.test/abc',
      TYPEBOT_PUBLIC_ID: 'japax-atendimento',
      TYPEBOT_URL: 'https://typebot.test',
      RESEND_API_KEY: 're_teste',
      PUBLIC_URL: 'https://crm.test',
      ANTHROPIC_API_KEY: 'sk-teste',
    },
    fileParallelism: false,
  },
});
