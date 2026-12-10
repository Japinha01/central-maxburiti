-- Morador pediu pelo menu (ou o assistente passou) para falar com alguém da equipe.
-- Fica marcado em destaque no painel até alguém da equipe responder, o morador voltar ao menu ou o bot ser reativado.
ALTER TABLE leads
  ADD COLUMN pedido_setor text,          -- ex.: "Zelador · Wellington" ou "a equipe (pelo assistente)"
  ADD COLUMN pedido_em    timestamptz;
