-- Funis da equipe: um "projeto" que não é produto (ex.: Desenvolvimento), para onde vão as conversas
-- que a IA passa para a equipe. Dentro dele dá para ver por etapa ou por atendente.
ALTER TABLE projetos ADD COLUMN tipo text NOT NULL DEFAULT 'produto' CHECK (tipo IN ('produto', 'equipe'));

INSERT INTO projetos (nome, cor, ordem, tipo, descricao)
VALUES ('Desenvolvimento', '#2d6cdf', 100, 'equipe', 'Funil da equipe: pedidos que a equipe atende (desenvolvimento sob medida e conversas passadas pela IA).')
ON CONFLICT (nome) DO NOTHING;

INSERT INTO etapas (projeto_id, nome, ordem, tipo)
SELECT p.id, e.nome, e.ordem, e.tipo
FROM projetos p
CROSS JOIN (VALUES
  ('Novo pedido', 1, 'aberta'),
  ('Entendendo a necessidade', 2, 'aberta'),
  ('Orçamento', 3, 'aberta'),
  ('Em desenvolvimento', 4, 'aberta'),
  ('Entregue', 5, 'ganho'),
  ('Cancelado', 6, 'perdido')
) AS e(nome, ordem, tipo)
WHERE p.nome = 'Desenvolvimento' AND p.tipo = 'equipe'
ON CONFLICT (projeto_id, nome) DO NOTHING;
