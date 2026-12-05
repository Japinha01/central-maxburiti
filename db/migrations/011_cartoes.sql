-- Dados estruturados de mensagens especiais (ex.: cartões de contato compartilhados).
ALTER TABLE mensagens ADD COLUMN IF NOT EXISTS dados jsonb;
