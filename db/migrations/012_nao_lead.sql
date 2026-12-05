-- "Não é lead": contato que não é cliente em potencial (spam, engano, pessoal). Sai do funil e dos números.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS nao_lead_em timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS nao_lead_motivo text;
-- Pedido de organização pela IA quando a equipe mexe nas observações ou escreve nota interna.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS organizar_pedido_em timestamptz;
