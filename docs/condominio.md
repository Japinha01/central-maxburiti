# Modo condomínio (Central Max Buriti)

Este repositório (`Japinha01/central-maxburiti`) é uma cópia do CRM JapaX dedicada a condomínios.
Plano: adicionar `PERFIL=condominio` (padrão neste repositório) para trocar menu, telas e palavras, mantendo o código
do CRM o mais parecido possível para facilitar trazer correções de lá. Cada condomínio = uma instância separada na VPS.

Primeiro cliente: **Residencial Max Buriti** (Goiânia), 192 unidades (Torres A e B, 12 andares × 8 aptos),
~85 moradores no WhatsApp. Hoje o bot roda em Make + Typebot; a meta é tirar o Make e dar à gestão um painel.

## Princípios de interface (pedido do Japa)

- **Simples e organizado**: o síndico não pode achar confuso.
- Menu curto, só com o que o condomínio usa: **Início · Conversas · Chamados · Avisos · Moradores · Assistente · Equipe**.
- Palavras do condomínio, não de vendas: morador (não lead), chamado (não card de funil), aviso (não transmissão).
- Nada de funil de vendas, valor em R$, etiquetas de produto, "Não é lead" etc. no modo condomínio.
- Referência visual: protótipo aprovado para apresentação (Central Max Buriti, artifact `ee6ee803-cf6b-497b-9f51-efe5e8d0b74c`).

## Como o WhatsApp é atendido

| O morador… | Quem responde |
|---|---|
| toca num botão do menu | Typebot (fluxo atual "Residencial Max buriti", publicId `whatsapp-project-bvn50go`) |
| envia formulário (Flow) de chamado ou vaga | CRM direto (`interactive.type = nfm_reply`, diferenciado pelo `flow_token`) |
| escreve texto livre | assistente de IA (se ligado); senão menu ou equipe |
| está numa conversa com dono | ninguém automático; só a equipe |

"Falar com Administração / Zelador / Jurídico / Financeiro / Portaria" deixa de mandar cartão de contato:
vira **transferência** para o usuário da equipe, na mesma conversa.

## Banco (migração 017_condominio.sql)

- `unidades`: torre, número, vaga, pavimento (SS1/Térreo/PG1), tipo, área. Importada da planilha de vagas.
- `leads.unidade_id` e `leads.vinculo` (proprietário/inquilino/morador).
- `chamados`: protocolo, categoria, local, área (comum/unidade), urgência, status
  (aberto → andamento → construtora → concluído; cancelado), foto, responsável (usuário ou externo).
- `chamado_eventos`: linha do tempo; `avisou_morador` marca o que foi enviado ao morador.

## Etapas

1. **Base** ✅: migração 017, `PERFIL` no config (`src/perfil.ts`), menu e nomes do modo condomínio, marca verde/laranja,
   telas Chamados (quadro por status, só leitura) e Moradores (unidades e vagas, só leitura). A tela Assistente não edita nem
   publica o fluxo do Typebot no condomínio. Testes do modo condomínio em `test/condominio.test.ts`; `crm.test.ts` roda com `PERFIL=crm`.
2. **Moradores e vagas** ✅: importar planilha de vagas (.xlsx ou .csv, sem dependência nova: `src/crm/planilha.ts`) em Moradores
   (só admin; atualiza os apartamentos da planilha e não apaga nenhum; vaga dupla em duas linhas vira `169 + 169A`;
   colunas Nome/Telefone/Vínculo opcionais ligam o morador). Botão para criar os 192 apartamentos sem vagas
   (`CONDOMINIO_TORRES`, `CONDOMINIO_ANDARES`, `CONDOMINIO_APTOS_POR_ANDAR`). Ligar contato ↔ apartamento pela ficha da
   conversa (campo Apartamento + vínculo) ou pela lista "Contatos sem apartamento" em Moradores. Regras em `src/crm/unidades.ts`.
3. **Chamados** ✅ (regras em `src/crm/chamados.ts`, telas em `src/painel/condominio.ts`):
   - Formulário do WhatsApp (`nfm_reply`) vira chamado: protocolo `AAMMDDHHmm` (horário de Brasília; `-2`, `-3` se repetir),
     apartamento do formulário ou o já ligado ao morador, "Minha unidade" no local = área `unidade`. O morador recebe a confirmação
     com o protocolo (e o link do portal da construtora quando é dentro do apartamento). Formulário não passa pelo bot nem pela IA.
     `flow_token` começando com `vaga` ou `cadastro` fica para a etapa 4. A conversa mostra o resumo do chamado.
   - Botão "Abrir Chamado" do menu: com `WA_FLOW_CHAMADO_ID`, a Central manda o formulário antes da resposta do Typebot.
   - Quadro → detalhe (`/painel/chamados/:id`): dados, histórico, situação com recado e "Avisar o morador", responsável
     (equipe ou alguém de fora), nota interna, "Enviar para a construtora" (chamado de unidade). "Novo chamado" pela equipe,
     também a partir da ficha da conversa, que lista os chamados do morador.
   - Aviso ao morador: texto dentro das 24h; fora delas, template de utilidade `CHAMADO_TEMPLATE` (padrão `chamado_atualizado`,
     variáveis {{1}} protocolo, {{2}} assunto, {{3}} situação), que **precisa ser criado e aprovado na Meta** antes da virada.
   - Falta para a virada: o ID do Flow "Abrir Chamado" (o Flow atual pode ser reaproveitado; os nomes dos campos e das opções são lidos
     de forma tolerante) e o template aprovado. O e-mail para a administração que o Make manda hoje é substituído pelo painel.
4. **Vaga e cadastro pelo WhatsApp** ✅ (regras em `src/crm/moradores.ts`, migração `018_cadastro_morador.sql`):
   - **Vaga**: botão "Vaga de Garagem" do menu, com `WA_FLOW_VAGA_ID` (Flow "Vaga de garagem", tela `VAGA`), manda o formulário
     ("Consultar vaga", o texto do Typebot já fala desse botão) antes da resposta do Typebot. A resposta (`flow_token` `vaga-…`,
     campos `torre` e `apto`) é respondida pela Central com vaga, pavimento e tipo de `unidades` (substitui o Apps Script).
     Apartamento inexistente ou sem vaga cadastrada recebe uma resposta clara. Como hoje, qualquer número pode consultar.
     Quem ainda não tem apartamento no perfil fica ligado ao que consultou, **a confirmar** (nunca troca um apartamento já gravado).
     Quem já tem recebe a vaga direto, sem formulário e sem o Typebot, com os botões "Consultar outro", "Corrigir cadastro" e
     "Voltar ao menu".
   - **Cadastro na primeira conversa** (decidido com o Japa em 05/12/2026): com `WA_FLOW_CADASTRO_ID`, quem ainda não tem apartamento
     recebe o Flow de cadastro (modelo em `docs/maxburiti/flows/cadastro.json`: nome, torre, andar, final, vínculo; tela `CADASTRO`)
     antes do menu, sem bloquear o atendimento. Quem pular é lembrado depois de `CADASTRO_LEMBRETE_DIAS` (7) dias, no máximo 3 vezes
     no total. Não vai para conversa com dono, nem junto com outro formulário, nem para quem mandou "SAIR".
   - O cadastro confere o apartamento em `unidades` (errado = formulário de novo, "Corrigir cadastro") e liga o morador **a confirmar**
     (`leads.unidade_confirmada_em` vazio). A equipe confirma em Moradores ("Cadastros para confirmar") ou na ficha da conversa.
     Ligar pelo painel ou pela planilha já conta como confirmado; quem já estava ligado antes da migração 018 ficou confirmado.
     `moradorConfirmado()` (em `src/crm/unidades.ts`) é o que a etapa 6 usa para a informação sensível (senha do Wi-Fi).
   - Para a virada, no `.env`: `WA_FLOW_VAGA_ID=4161321144174425` (Flow "Vaga de garagem") e
     `WA_FLOW_CADASTRO_ID=1891364865375913` (Flow "Cadastro de morador", criado a partir do modelo em 05/12/2026).
5. **Avisos** ✅:
   - Público do aviso por **torre** (apartamento ligado), **vínculo** (proprietário, inquilino, morador) e **cadastro**
     (com apartamento, só confirmados, sem apartamento), além de "falou nos últimos N dias". Etiqueta, projeto e etapa
     ficam escondidos no condomínio. A tela do aviso enviado mostra para quem foi ("Para: Torre A · proprietários").
   - **Importar telefones** em Moradores (só admin): colar a lista, um número por linha. Aceita o export do Data Store do Make
     como veio (ignora sessionId, "Empty" e versão; números de fora do Brasil ficam como estão). Cria o contato com origem
     "Lista de telefones (bot antigo)", sem mandar mensagem e sem mexer em quem já existe. O contato entra nos avisos e em
     "Contatos sem apartamento", mas só aparece em Conversas depois de trocar mensagem (ou na busca). Regras em `src/crm/moradores.ts`.
   - A lista do Make (~120 números) **não vai para o Git**: é colada nessa tela na instância, depois do deploy (etapa 7).
   - Para mandar aviso, precisa de pelo menos uma mensagem aprovada na Meta para avisos (ex.: `aviso_geral`, Utilidade,
     "Aviso do condomínio: {{1}}"), criada em Avisos → Mensagens aprovadas. Aviso só para quem não pediu SAIR.
6. **Assistente** ✅ (regras em `src/crm/assistente.ts`, IA em `src/crm/agente.ts`, tela em `src/painel/bot.ts`):
   - **Quem responde**: toque em botão do menu (e "menu" escrito) vai para o Typebot; texto livre vai para o assistente de IA,
     se ligado; conversa com dono fica só com a equipe. Antes, com a IA ligada, até os botões iam para a IA.
   - **O que o assistente sabe**: card na tela Assistente (só admin edita). Começa com um texto montado do comunicado de reformas,
     do menu do bot e do book (`CONHECIMENTO_PADRAO`), sem telefones, sem senha e sem o link do FastBuilt (bug 5 do bot atual,
     falta o síndico confirmar). "Voltar ao texto inicial" desfaz as edições. Falta acrescentar o regulamento interno e o resumo
     dos manuais do FastBuilt quando chegarem.
   - **Ferramentas da IA no condomínio**: `mostrar_menu` (o Typebot manda o menu; usado em "oi" e "menu"), `enviar_formulario`
     (chamado, vaga ou cadastro), `enviar_wifi` e `transferir_para_equipe` (sem funil de vendas). A ficha que a IA lê traz
     apartamento, situação do cadastro e os últimos chamados. "Organizar as conversas" (funil) não roda no condomínio.
   - **Wi-Fi**: rede e senha ficam na tela Assistente (banco da instância, nunca no Git). A senha vai só para morador com
     apartamento confirmado (`moradorConfirmado()`); sem cadastro, recebe o formulário de cadastro; cadastro a confirmar, recebe
     um aviso. O botão "Wi-Fi do Condomínio" do menu é respondido pela Central (o Typebot nem é chamado), com o botão
     "Voltar ao menu". A IA nunca vê a senha e a conversa grava só "senha enviada".
   - **"Falar com…"** (decidido com o Japa em 05/12/2026): o cartão de contato do Typebot (`{"type":"contact",...}`) não vai como
     cartão. Na tela Assistente, card "Contatos do menu" (só admin altera): cada contato tem nome, telefone, destino e "Alertar".
     **Equipe** = a conversa passa para a equipe neste número ("Já chamei a equipe (Síndico)…"); **Link** = o morador recebe
     `wa.me/<telefone>` (telefone do painel ou, se vazio, o do Typebot) e o menu segue. **Alertar** = aviso no painel e push
     para os admins. Padrão: Síndico, Subsíndico, Administração, Zelador, Jurídico, Financeiro, Portaria → equipe com alerta;
     Portaria remota, Nayane, Responsável pelo app Support, Caio, Roni, Walisson → link sem alerta. Contato não cadastrado vai
     como link se o Typebot tiver telefone (com alerta); link sem telefone vai para a equipe. Casa pelo nome sem acento/espaço.
   - **Links do Typebot**: blocos de redirecionamento (PDF do regulamento, apps, grupos, portal) chegam como link no WhatsApp.
   - Formulário automático da Central (ex.: cadastro) logo depois da mensagem do morador não impede a IA de responder.
7. **Virada** ✅ (05/12/2026, 22:39 de Brasília): instância em `/opt/central-maxburiti` na VPS (porta 127.0.0.1:3110,
   `deploy/maxburiti/instalar.sh`), https://maxburiti.japax01.com.br, webhook do app "Residencial Max Buriti" apontado para ela,
   192 apartamentos com vagas e 115 telefones do Make importados (`src/scripts/importar.ts`), Wi-Fi e assistente ligados,
   chave da Anthropic própria da Central. Cenário do Make **pausado (não apagado)** por 2–4 semanas como plano de volta
   (para voltar: recolocar a URL do Make no webhook do app). Depois: tirar a senha do bloco Wi-Fi do Typebot, trocar o token
   da Meta e a chave secreta do app, e decidir se pede revisão do `aviso_geral` (a Meta classificou como Marketing).

## Pendências com o Japa

- Credenciais da Meta do número do Max Buriti (app próprio ou o JapaX_Manager? — define se precisa
  rotear por `phone_number_id`).
- Planilha de vagas atual (a do Apps Script) e export do Data Store do Make.
- Typebot: token de API e ID do bot.
- Corrigir no Typebot atual: "Falar com o Zelador" aponta para a Portaria; "Falar com o Jurídico" aponta para
  a Nayane; "Falar c/ Sub Síndico" sem saída e sem telefone.

## Só o Síndico atende (30/12/2026)

Pedido do Japa: por enquanto não há ninguém nos outros setores, e as conversas ficavam paradas na fila.

- Em Assistente → Contatos do menu, "Só o Síndico atende" vem **ligado**. Subsíndico, Zelador, Portaria etc. continuam cadastrados,
  mas quem os procura recebe um aviso com os botões "Falar com o Síndico" e "Voltar ao menu"; a conversa não é pausada.
- Contatos que são link do WhatsApp continuam iguais. O assistente de IA também transfere só para o síndico.
- Conversa parada há mais de 2 h volta para o bot quando o morador escreve, mesmo com a IA desligada (aí responde o menu).
- Para reativar as equipes: desmarcar a opção e salvar os contatos.
