-- Convites por e-mail para a equipe
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS email text;
CREATE UNIQUE INDEX IF NOT EXISTS usuarios_email_uniq ON usuarios (lower(email)) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS convites (
  id serial PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  email text NOT NULL,
  nome text NOT NULL,
  papel text NOT NULL CHECK (papel IN ('admin', 'atendente')),
  criado_por integer REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL,
  enviado_em timestamptz,
  erro_envio text,
  usado_em timestamptz,
  usuario_id integer REFERENCES usuarios(id) ON DELETE SET NULL
);
