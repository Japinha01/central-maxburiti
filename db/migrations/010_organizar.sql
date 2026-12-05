-- Quando a Yukie organizou a ficha a partir da conversa da equipe pela última vez.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS organizado_em timestamptz;
