-- Lista de transmissão: um template aprovado enviado para vários contatos, em fila.
-- optout_em: o contato pediu para sair (respondeu SAIR/PARAR) e não entra em novas transmissões.
ALTER TABLE leads ADD COLUMN optout_em timestamptz;

CREATE TABLE transmissoes (
  id           bigserial PRIMARY KEY,
  nome         text NOT NULL,
  template     text NOT NULL,
  idioma       text NOT NULL,
  corpo        text,
  params       jsonb NOT NULL DEFAULT '[]',   -- valores das variáveis; "{nome}" vira o primeiro nome do contato
  filtro       jsonb NOT NULL DEFAULT '{}',
  status       text NOT NULL DEFAULT 'enviando' CHECK (status IN ('enviando', 'concluida', 'cancelada')),
  criado_por   bigint REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em    timestamptz NOT NULL DEFAULT now(),
  concluida_em timestamptz
);

CREATE TABLE transmissao_envios (
  id              bigserial PRIMARY KEY,
  transmissao_id  bigint NOT NULL REFERENCES transmissoes(id) ON DELETE CASCADE,
  lead_id         bigint NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'enviado', 'falhou', 'pulado')),
  wa_message_id   text,
  erro            text,
  enviado_em      timestamptz,
  UNIQUE (transmissao_id, lead_id)
);
CREATE INDEX transmissao_envios_pendentes ON transmissao_envios (transmissao_id, id) WHERE status = 'pendente';
