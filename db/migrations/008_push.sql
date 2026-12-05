-- Notificações push do app (uma linha por aparelho/navegador inscrito).
CREATE TABLE IF NOT EXISTS push_inscricoes (
  id          bigserial PRIMARY KEY,
  usuario_id  bigint NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  p256dh      text NOT NULL,
  auth        text NOT NULL,
  prefs       jsonb NOT NULL DEFAULT '{"mensagens": true, "agente": true, "avisos": true}',
  user_agent  text,
  criado_em   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS push_inscricoes_usuario ON push_inscricoes (usuario_id);
