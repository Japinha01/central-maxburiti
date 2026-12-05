-- Conversa em andamento com o Typebot, uma por lead.
CREATE TABLE bot_sessoes (
  lead_id        bigint PRIMARY KEY REFERENCES leads(id) ON DELETE CASCADE,
  session_id     text NOT NULL,
  opcoes         jsonb NOT NULL DEFAULT '[]', -- opções do último menu (títulos completos), para casar com a resposta cortada do WhatsApp
  atualizado_em  timestamptz NOT NULL DEFAULT now()
);
