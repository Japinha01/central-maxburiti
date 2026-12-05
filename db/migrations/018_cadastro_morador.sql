-- Etapa 4 (modo condomínio): cadastro do morador na primeira conversa.
-- O morador diz o apartamento pelo formulário do WhatsApp; fica "não confirmado" até a equipe confirmar em Moradores.
-- Informação sensível (ex.: senha do Wi-Fi) só vai para quem tem o apartamento confirmado.
ALTER TABLE leads
  ADD COLUMN unidade_confirmada_em timestamptz,
  ADD COLUMN cadastro_pedido_em    timestamptz,             -- última vez que o formulário de cadastro foi enviado
  ADD COLUMN cadastro_pedidos      int NOT NULL DEFAULT 0;   -- quantas vezes (para lembrar sem insistir)

-- Quem já estava ligado a um apartamento foi ligado pela equipe (ficha, lista ou planilha): já conta como confirmado.
UPDATE leads SET unidade_confirmada_em = now() WHERE unidade_id IS NOT NULL;
