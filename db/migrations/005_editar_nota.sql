-- Notas internas editáveis
ALTER TABLE mensagens ADD COLUMN IF NOT EXISTS editado_em timestamptz;
