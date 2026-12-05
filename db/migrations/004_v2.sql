-- v2: usuários com login próprio, sessões, logos dos projetos e configurações do painel (fluxo do bot).

CREATE TABLE usuarios (
  id          bigserial PRIMARY KEY,
  usuario     text NOT NULL UNIQUE,
  nome        text NOT NULL,
  senha_hash  text NOT NULL,
  papel       text NOT NULL DEFAULT 'atendente' CHECK (papel IN ('admin', 'atendente')),
  ativo       boolean NOT NULL DEFAULT true,
  criado_em   timestamptz NOT NULL DEFAULT now()
);

-- Guardamos só o hash do token do cookie.
CREATE TABLE sessoes (
  token_hash  text PRIMARY KEY,
  usuario_id  bigint NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criado_em   timestamptz NOT NULL DEFAULT now(),
  expira_em   timestamptz NOT NULL,
  user_agent  text
);
CREATE INDEX sessoes_usuario ON sessoes (usuario_id);

ALTER TABLE projetos ADD COLUMN logo bytea, ADD COLUMN logo_mime text, ADD COLUMN logo_versao int NOT NULL DEFAULT 0;

CREATE TABLE configuracoes (
  chave          text PRIMARY KEY,
  valor          jsonb NOT NULL,
  atualizado_em  timestamptz NOT NULL DEFAULT now()
);

-- Dono da conversa e quem respondeu cada mensagem.
ALTER TABLE leads ADD COLUMN responsavel_id bigint REFERENCES usuarios(id) ON DELETE SET NULL;
CREATE INDEX leads_responsavel ON leads (responsavel_id);
ALTER TABLE mensagens ADD COLUMN usuario_id bigint REFERENCES usuarios(id) ON DELETE SET NULL;
ALTER TABLE atividades ADD COLUMN usuario_id bigint REFERENCES usuarios(id) ON DELETE SET NULL;

-- Aviso de transferência para quem recebeu.
CREATE TABLE avisos (
  id          bigserial PRIMARY KEY,
  usuario_id  bigint NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  lead_id     bigint REFERENCES leads(id) ON DELETE CASCADE,
  texto       text NOT NULL,
  lido        boolean NOT NULL DEFAULT false,
  criado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX avisos_usuario ON avisos (usuario_id, lido);

-- Notas internas da equipe aparecem na conversa, mas nunca vão para o cliente.
ALTER TABLE mensagens DROP CONSTRAINT mensagens_direcao_check;
ALTER TABLE mensagens ADD CONSTRAINT mensagens_direcao_check CHECK (direcao IN ('entrada', 'saida', 'automacao', 'nota'));
