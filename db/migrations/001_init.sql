-- CRM da JapaX: projetos, etapas do funil, leads (contatos do WhatsApp) e mensagens.

CREATE TABLE projetos (
  id          bigserial PRIMARY KEY,
  nome        text NOT NULL UNIQUE,
  cor         text NOT NULL DEFAULT '#1f6f5c',
  descricao   text,
  ordem       int NOT NULL DEFAULT 0,
  arquivado   boolean NOT NULL DEFAULT false,
  criado_em   timestamptz NOT NULL DEFAULT now()
);

-- tipo: 'aberta' (em andamento), 'ganho' (fechado) ou 'perdido'
CREATE TABLE etapas (
  id          bigserial PRIMARY KEY,
  projeto_id  bigint NOT NULL REFERENCES projetos(id) ON DELETE CASCADE,
  nome        text NOT NULL,
  ordem       int NOT NULL DEFAULT 0,
  tipo        text NOT NULL DEFAULT 'aberta' CHECK (tipo IN ('aberta', 'ganho', 'perdido')),
  UNIQUE (projeto_id, nome)
);
CREATE INDEX etapas_projeto ON etapas (projeto_id, ordem);

CREATE TABLE leads (
  id                bigserial PRIMARY KEY,
  wa_id             text NOT NULL UNIQUE,           -- número no formato da Meta (ex.: 5562999998888)
  nome_perfil       text,                           -- nome que vem do WhatsApp
  nome              text,                           -- nome que você digitou no CRM
  empresa           text,
  email             text,
  origem            text,
  valor_centavos    bigint,
  etiquetas         text[] NOT NULL DEFAULT '{}',
  observacoes       text,
  projeto_id        bigint REFERENCES projetos(id) ON DELETE SET NULL,
  etapa_id          bigint REFERENCES etapas(id) ON DELETE SET NULL,
  posicao           int NOT NULL DEFAULT 0,         -- ordem do card dentro da coluna
  repasse_pausado   boolean NOT NULL DEFAULT false, -- true = mensagens deste lead não vão para o Make
  nao_lidas         int NOT NULL DEFAULT 0,
  ultima_entrada_em timestamptz,                    -- última mensagem recebida (janela de 24h)
  ultima_msg_em     timestamptz,
  ultima_msg_texto  text,
  criado_em         timestamptz NOT NULL DEFAULT now(),
  atualizado_em     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leads_ultima_msg ON leads (ultima_msg_em DESC NULLS LAST);
CREATE INDEX leads_projeto ON leads (projeto_id, etapa_id, posicao);

-- direcao: 'entrada' (cliente), 'saida' (painel) ou 'automacao' (Make/Typebot, registrada pela API)
CREATE TABLE mensagens (
  id             bigserial PRIMARY KEY,
  lead_id        bigint NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  wa_message_id  text UNIQUE,
  direcao        text NOT NULL CHECK (direcao IN ('entrada', 'saida', 'automacao')),
  tipo           text NOT NULL DEFAULT 'text',
  texto          text,
  midia_id       text,
  midia_mime     text,
  midia_nome     text,
  status         text,
  erro           text,
  criado_em      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mensagens_lead ON mensagens (lead_id, id);

-- Histórico do lead: mudanças de etapa, notas, etc.
CREATE TABLE atividades (
  id         bigserial PRIMARY KEY,
  lead_id    bigint NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  tipo       text NOT NULL,
  texto      text NOT NULL,
  criado_em  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX atividades_lead ON atividades (lead_id, id DESC);

-- Tudo que a Meta manda fica guardado, junto com o resultado do repasse para o Make.
CREATE TABLE eventos_webhook (
  id              bigserial PRIMARY KEY,
  payload         jsonb NOT NULL,
  recebido_em     timestamptz NOT NULL DEFAULT now(),
  processado      boolean NOT NULL DEFAULT false,
  erro            text,
  repasse         text,  -- 'ok', 'pausado', 'desligado' ou a mensagem de erro
  repassado_em    timestamptz
);
CREATE INDEX eventos_recebido ON eventos_webhook (recebido_em DESC);
