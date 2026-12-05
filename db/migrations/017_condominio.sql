-- Modo condomínio (PERFIL=condominio): unidades com vaga de garagem, moradores ligados à unidade
-- e chamados de manutenção com status e histórico. Na instância de vendas (PERFIL=crm) estas tabelas
-- ficam vazias e nada muda.

-- Uma linha por apartamento. A vaga vem do quadro de vagas do empreendimento (planilha importada).
CREATE TABLE unidades (
  id              bigserial PRIMARY KEY,
  torre           text NOT NULL,                  -- 'A', 'B'
  numero          text NOT NULL,                  -- '302', '1203'
  vaga            text,                           -- '42', '169/169A', '95-PCD'
  vaga_pavimento  text,                           -- 'SS1', 'Térreo', 'PG1'
  vaga_tipo       text,                           -- 'Coberta', 'Semidescoberta', 'Descoberta'
  vaga_area       numeric(6,2),
  observacoes     text,
  criado_em       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (torre, numero)
);

-- O contato do WhatsApp (lead) passa a poder ser morador de uma unidade.
ALTER TABLE leads
  ADD COLUMN unidade_id bigint REFERENCES unidades(id) ON DELETE SET NULL,
  ADD COLUMN vinculo text CHECK (vinculo IN ('proprietario', 'inquilino', 'morador', 'outro'));
CREATE INDEX leads_unidade ON leads (unidade_id);

-- status: aberto → andamento → (construtora) → concluido; cancelado em qualquer ponto.
-- area 'unidade' = problema dentro do apartamento, que vai para a assistência técnica da construtora.
CREATE TABLE chamados (
  id                  bigserial PRIMARY KEY,
  protocolo           text NOT NULL UNIQUE,                 -- AAMMDDHHmm (+ sufixo se repetir)
  lead_id             bigint REFERENCES leads(id) ON DELETE SET NULL,
  unidade_id          bigint REFERENCES unidades(id) ON DELETE SET NULL,
  nome_informado      text,                                 -- nome digitado no formulário
  unidade_informada   text,                                 -- unidade digitada no formulário
  categoria           text NOT NULL,
  local               text,
  area                text NOT NULL DEFAULT 'comum' CHECK (area IN ('comum', 'unidade')),
  urgencia            text NOT NULL DEFAULT 'media' CHECK (urgencia IN ('baixa', 'media', 'alta')),
  status              text NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'andamento', 'construtora', 'concluido', 'cancelado')),
  descricao           text,
  foto_midia_id       text,                                 -- mídia do WhatsApp (baixada pelo /painel/midia)
  responsavel_id      bigint REFERENCES usuarios(id) ON DELETE SET NULL,
  responsavel_externo text,                                 -- ex.: 'Empresa do elevador', 'Construtora'
  origem              text NOT NULL DEFAULT 'whatsapp' CHECK (origem IN ('whatsapp', 'painel', 'ia')),
  criado_em           timestamptz NOT NULL DEFAULT now(),
  atualizado_em       timestamptz NOT NULL DEFAULT now(),
  concluido_em        timestamptz
);
CREATE INDEX chamados_status ON chamados (status, criado_em DESC);
CREATE INDEX chamados_lead ON chamados (lead_id);
CREATE INDEX chamados_unidade ON chamados (unidade_id);

-- Linha do tempo do chamado. avisou_morador = a mudança foi enviada ao morador no WhatsApp.
CREATE TABLE chamado_eventos (
  id              bigserial PRIMARY KEY,
  chamado_id      bigint NOT NULL REFERENCES chamados(id) ON DELETE CASCADE,
  tipo            text NOT NULL,          -- 'aberto', 'status', 'responsavel', 'nota', 'aviso'
  texto           text NOT NULL,
  usuario_id      bigint REFERENCES usuarios(id) ON DELETE SET NULL,
  avisou_morador  boolean NOT NULL DEFAULT false,
  criado_em       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chamado_eventos_chamado ON chamado_eventos (chamado_id, id);
