-- Agente de IA: entra na equipe como um usuário sem login, e cada projeto ganha base de conhecimento e imagens.

ALTER TABLE usuarios DROP CONSTRAINT IF EXISTS usuarios_papel_check;
ALTER TABLE usuarios ADD CONSTRAINT usuarios_papel_check CHECK (papel IN ('admin', 'atendente', 'agente'));

-- senha_hash '!' nunca confere: o agente não entra no painel.
INSERT INTO usuarios (usuario, nome, senha_hash, papel)
VALUES ('assistente', 'Assistente JapaX', '!', 'agente')
ON CONFLICT (usuario) DO NOTHING;

-- O que o agente sabe sobre o projeto: o que é, para quem, preços, perguntas frequentes.
ALTER TABLE projetos ADD COLUMN IF NOT EXISTS conhecimento text;

-- Imagens de exemplo do projeto (o agente pode mandar para o cliente).
CREATE TABLE IF NOT EXISTS projeto_imagens (
  id          bigserial PRIMARY KEY,
  projeto_id  bigint NOT NULL REFERENCES projetos(id) ON DELETE CASCADE,
  legenda     text NOT NULL DEFAULT '',
  mime        text NOT NULL,
  dados       bytea NOT NULL,
  ordem       int NOT NULL DEFAULT 0,
  criado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS projeto_imagens_projeto ON projeto_imagens (projeto_id, ordem, id);
