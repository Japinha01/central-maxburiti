-- Consumo da API da Anthropic (cada chamada da IA), para mostrar gasto e saldo estimado ao admin.
CREATE TABLE IF NOT EXISTS ia_uso (
  id           bigserial PRIMARY KEY,
  criado_em    timestamptz NOT NULL DEFAULT now(),
  lead_id      bigint REFERENCES leads(id) ON DELETE SET NULL,
  modo         text NOT NULL,            -- 'atender' ou 'organizar'
  modelo       text NOT NULL,
  entrada      int NOT NULL DEFAULT 0,   -- tokens de entrada sem cache
  saida        int NOT NULL DEFAULT 0,
  cache_leitura int NOT NULL DEFAULT 0,
  cache_escrita int NOT NULL DEFAULT 0,
  custo_usd    numeric(12, 6) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ia_uso_criado ON ia_uso (criado_em);
