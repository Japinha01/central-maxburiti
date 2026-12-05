-- Projetos atuais da JapaX com as etapas padrão (dá para renomear e reorganizar no painel).
INSERT INTO projetos (nome, cor, ordem) VALUES
  ('Guilda', '#7a4fd6', 1),
  ('duam', '#1f6f5c', 2),
  ('Central YouTube (painel-Luiz)', '#c0392b', 3)
ON CONFLICT (nome) DO NOTHING;

INSERT INTO etapas (projeto_id, nome, ordem, tipo)
SELECT p.id, e.nome, e.ordem, e.tipo
FROM projetos p
CROSS JOIN (VALUES
  ('Novo', 1, 'aberta'),
  ('Em conversa', 2, 'aberta'),
  ('Proposta enviada', 3, 'aberta'),
  ('Negociação', 4, 'aberta'),
  ('Fechado', 5, 'ganho'),
  ('Perdido', 6, 'perdido')
) AS e(nome, ordem, tipo)
ON CONFLICT (projeto_id, nome) DO NOTHING;
