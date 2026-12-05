-- Arquivar (some da lista até o cliente escrever de novo) e bloquear contato (mensagens dele são ignoradas).
ALTER TABLE leads ADD COLUMN IF NOT EXISTS arquivado_em timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS bloqueado_em timestamptz;
