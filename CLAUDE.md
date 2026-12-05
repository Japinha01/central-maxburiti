# Central Max Buriti

Painel de atendimento e gestão do **Residencial Max Buriti** (Goiânia/GO), feito pela **JapaX · Software e Automação**
(dono: Japa / Gabriel, GitHub `Japinha01`). Responda sempre em **português**, curto e direto.

Este repositório nasceu de uma cópia do **CRM JapaX** (`Japinha01/japax-crm`, branch `condominio-base`, commit d5bc5d3 + migração 017).
Ele roda em **modo condomínio**: o mesmo motor do CRM (WhatsApp Cloud API, caixa de entrada da equipe, Typebot, IA, push, transmissões),
com menu, telas e palavras de condomínio. Correções feitas aqui que também valham para o CRM de vendas devem ser avisadas ao Japa.

## Regra número 1: painel simples e organizado

O síndico e a administração não são técnicos. O painel **não pode parecer confuso**.

- Menu: **Início · Conversas · Chamados · Avisos · Moradores · Assistente · Equipe** (e Minha conta). Nada além disso.
- Palavras do condomínio: morador (não lead), chamado (não card/funil), aviso (não transmissão), equipe (não atendentes).
- Fora do modo condomínio: funil de vendas, valor em R$, "Não é lead", projetos/produtos, anúncios.
- Referência visual aprovada para apresentar ao síndico: `docs/maxburiti/prototipo-aprovado.html`
  (verde e laranja da marca Max, cartões claros, menu lateral no PC e barra inferior no celular).

## Leia antes de trabalhar

| Arquivo | O que tem |
|---|---|
| `docs/condominio.md` | Plano técnico e etapas (o que fazer e em que ordem) |
| `docs/maxburiti/condominio.md` | Dados do condomínio: unidades, vagas, áreas comuns, construtora, portal FastBuilt |
| `docs/maxburiti/bot-atual.md` | Como o bot funciona hoje (Make + Typebot + Flows), menu completo e bugs conhecidos |
| `docs/maxburiti/regras.md` | Regras oficiais já conhecidas (comunicado de reformas) — base do assistente |
| `docs/maxburiti/proposta.md` | Planos e preços apresentados ao síndico e decisões comerciais |
| `typebot/maxburiti-atual.json` | Export do fluxo atual do Typebot (telefones, senha do Wi-Fi e links de grupo **mascarados**) |
| `README.md` | Documentação do motor herdado do CRM JapaX (variáveis, deploy, API) |

## Como o WhatsApp deve ser atendido

| O morador… | Quem responde |
|---|---|
| toca num botão do menu | Typebot (fluxo atual, publicId `whatsapp-project-bvn50go`) |
| envia um formulário (WhatsApp Flow) de chamado ou de vaga | o CRM direto (`interactive.type = nfm_reply`, diferenciado pelo `flow_token`) |
| escreve texto livre | assistente de IA, se ligado; senão menu ou equipe |
| está numa conversa que já tem dono | só a equipe (bot e IA não respondem) |

"Falar com Administração / Zelador / Jurídico / Financeiro / Portaria" **não manda mais cartão de contato**:
vira transferência para a equipe, na mesma conversa e no mesmo número.

## Infra e segurança

- Roda na **VPS Hostinger** do Japa (KVM 1, Ubuntu 24.04, 1 CPU, 4 GB), entrando como `ssh duam@<IP>` (root bloqueado, sudo sem senha).
  Nginx + certbot na frente; serviços só em 127.0.0.1; DNS curinga `*.japax01.com.br`.
- Instância própria (pasta, docker compose, banco e `.env` próprios), sugestão de endereço: `maxburiti.japax01.com.br`.
- **Não mexer** nos outros serviços da mesma VPS: CRM de vendas (`crm.japax01.com.br`, `/opt/japax-crm`),
  **Motor DUAM** (`~/DUAM`), JapaX Central / painel do YouTube (`/opt/central`, `/opt/youtube-mcp`).
- Segredos (tokens da Meta, Typebot, Anthropic, Resend, VAPID) **só no `.env` da VPS**. Nunca no Git, nunca no chat.
- Dados reais de moradores (telefones, nomes) só no banco da instância, nunca no repositório.

## Pode fazer sozinho × perguntar antes

Pode fazer sozinho: código, testes, PRs e merge **neste** repositório, deploy da instância do Max Buriti na VPS,
migrações do banco **desta** instância (com backup antes), importar planilhas que o Japa mandar.

Pergunte ao Japa antes de:
- trocar o webhook da Meta para esta instância (é o que tira o bot do Make);
- mexer no Make — só **pausar** o cenário, nunca apagar (fica 2 a 4 semanas como plano de volta);
- apagar dados, mandar mensagem real para moradores ou disparar aviso;
- mexer em qualquer coisa fora desta instância na VPS.

## Trabalhar no código

- Node 22 + TypeScript, Fastify 5, Postgres, HTML renderizado no servidor (sem framework de front), Vitest.
- `npm run dev` (porta 3100), `npm test` (banco `crm_test`), `npm run typecheck`. `DEMO_MODE=true` mostra "Simular mensagem recebida".
- Migrações em `db/migrations/NNN_nome.sql`, rodam sozinhas ao iniciar e em ordem. Nunca editar uma que já rodou em produção.
- Repo editado no Windows: manter quebras de linha LF (`.gitattributes`).
