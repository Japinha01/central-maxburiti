# CRM JapaX

Painel para gerenciar as conversas do WhatsApp da JapaX: caixa de entrada, projetos com funil (kanban), ficha de cada lead e convivência com o fluxo Make + Typebot que já existe.

## O que tem

- **Login de equipe**: cada pessoa entra com usuário e senha (sessão de 30 dias, botão Sair, troca de senha em Ajustes › Minha conta, "sair dos outros aparelhos"). Perfis: **Administrador** (tudo) e **Atendente** (conversas e leads). O primeiro administrador é criado com `ADMIN_USER`/`ADMIN_PASSWORD` do `.env` quando a tabela de usuários está vazia.
- **Início**: números do dia (conversas, não lidas, sem dono, minhas, valor no funil, fechado no mês), avisos de transferência, cards dos projetos e quem está esperando resposta.
- **Conversas**: busca e filtros (Todas, Minhas, Sem dono, Não lidas, Com o bot e por projeto), atualização automática, envio de texto, foto, vídeo, áudio e documento. Fora da janela de 24h da Meta, o painel oferece o envio de um template aprovado.
- **Dono da conversa e transferência**: quem responde uma conversa sem dono vira o responsável, e a conversa some para os outros atendentes (o admin vê tudo). Na ficha dá para transferir para outra pessoa com um recado; ela passa a ver a conversa e todo o histórico e recebe um aviso no Início.
- **Templates para puxar conversa**: fora da janela de 24h (ou com contato novo), a conversa mostra os templates aprovados da sua conta para escolher, com as variáveis `{{1}}`, `{{2}}`… em campos (o `{{1}}` já vem com o primeiro nome do cliente) e prévia. Precisa de `WA_WABA_ID` (id da conta do WhatsApp Business); sem ele, o painel pede o nome do template.
- **Agente de IA (Claude)**: em Bot, ligue o *Assistente JapaX*, um membro da equipe sem login. Ele responde as conversas sem dono usando só o que está escrito em cada projeto (Ajustes › Projetos › "O que o agente sabe"), manda as imagens de exemplo cadastradas, coloca o lead no funil certo e passa para a equipe quando não sabe, quando o cliente quer fechar ou pede uma pessoa. Para de responder assim que alguém da equipe escreve na conversa. Precisa de `ANTHROPIC_API_KEY` (modelo em `AGENTE_MODELO`, padrão `claude-opus-5-5`). Se a API falhar, a conversa vai para a fila da equipe.
- **Limpar conversa**: na ficha, admin pode apagar as mensagens de uma conversa de teste ou o contato inteiro.
- **Convites por e-mail**: em Ajustes › Equipe, informe nome e e-mail; a pessoa recebe um link (vale 7 dias) para criar o próprio usuário e senha. O envio usa o Resend (`RESEND_API_KEY`, remetente em `EMAIL_FROM`, links com `PUBLIC_URL`). Sem a chave, o painel mostra o link para copiar.
- **Assinatura**: o cliente recebe `*Nome*: mensagem`, com o primeiro nome de quem respondeu.
- **Notas internas**: aba "Nota interna" no rodapé da conversa. Fica em amarelo no histórico e nunca vai para o cliente.
- **Projetos com logo**: em Ajustes › Projetos e etapas, envie a logo (PNG, JPG, WebP ou GIF até 1 MB), mude nome e cor, arquive e edite as etapas.
- **Funil (kanban)**: um quadro por projeto, com abas entre projetos, total em aberto, fechados e conversão. Arraste os cards entre as etapas (no celular, use o seletor do card).
- **Bot de atendimento**: editor do fluxo no painel com prévia de celular. "Salvar e publicar" atualiza o Typebot na hora. Botão para ligar e desligar o bot.
- **App instalável (PWA)**: no celular, abra o painel e use "Adicionar à tela inicial" (ou o botão Instalar em Ajustes › App). Funciona em tela cheia, com barra de abas embaixo e modo escuro automático.

## Bot de atendimento com Typebot (sem Make)

O CRM conversa direto com a API de chat do Typebot: cada mensagem recebida vai para o Typebot, e as respostas voltam para o cliente no WhatsApp. Menus do Typebot viram botões (até 3 opções curtas) ou lista (até 10).

- **Fluxo pronto:** `typebot/japax-atendimento.json`. Boas-vindas, pergunta o nome e mostra o menu (Guilda, duam, Central YouTube, Outro assunto). Depois agradece.
- **Classificação automática:** se a opção escolhida tem o nome de um projeto do CRM, o lead entra nele, na primeira etapa. "Central YouTube" também casa com "Central YouTube (painel-Luiz)".
- **Passagem para humano:** quando o fluxo termina, o bot pausa sozinho naquele contato e você assume pelo painel. Para o bot voltar a atender, use "Reativar bot" na ficha do lead. Ele recomeça o fluxo na próxima mensagem.
- **Histórico:** tudo o que o bot envia aparece na conversa, marcado como "bot".
- **Variáveis preenchidas pelo CRM:** `telefone` e `nome_whatsapp`.

Como ligar:
1. No Typebot, use **Importar** com o arquivo `typebot/japax-atendimento.json`, ajuste os textos se quiser e clique em **Publicar**.
2. Em Compartilhar, copie o identificador público (o final da URL, ex.: `japax-atendimento-abc123`).
3. No `.env`: `TYPEBOT_PUBLIC_ID=<identificador>`. Se o Typebot for instalado no seu servidor, coloque também `TYPEBOT_URL=https://<endereço do viewer>`. O padrão é `https://typebot.io`.
4. `docker compose up -d` e mande um "oi" para o número.

### Editar o fluxo pelo painel

Em **Bot de atendimento** você muda boas-vindas, pergunta do nome, menu (até 10 opções, cada uma ligada a um projeto e com resposta própria) e mensagem final. "Salvar e publicar no Typebot" substitui o fluxo do bot no Typebot e publica. Para isso o servidor precisa de:

- `TYPEBOT_API_TOKEN`: token criado em Typebot › Configurações › Tokens de API.
- `TYPEBOT_ID`: id do typebot no editor (o trecho da URL `app.typebot.io/typebots/<id>/edit`).
- `TYPEBOT_BUILDER_URL`: só se o editor não for `https://app.typebot.io`.

A opção escolhida pelo cliente coloca o lead no projeto ligado a ela.

Com o Typebot ligado assim, o Make é opcional. `FORWARD_WEBHOOK_URLS` continua funcionando se você quiser mandar os eventos para lá também.

## Como convive com o Make e o Typebot

Um número da Cloud API entrega o webhook para uma URL por app. Há dois cenários:

1. **O Make recebe por um "Custom webhook" cadastrado no seu app da Meta** (a URL `hook.*.make.com/...` está em *WhatsApp > Configuração > Webhook*):
   troque essa URL na Meta por `https://crm.japax01.com.br/webhooks/whatsapp` e coloque a URL antiga do Make em `FORWARD_WEBHOOK_URLS`. O CRM grava tudo e repassa ao Make **os mesmos bytes, com a mesma assinatura**, então o cenário continua igual.
2. **O Make usa o app nativo "WhatsApp Business Cloud" dele** (módulo *Watch Events*): o Make tem o app próprio inscrito na sua conta do WhatsApp. Aí basta cadastrar o webhook do CRM no **seu** app da Meta e deixar `FORWARD_WEBHOOK_URLS` vazio: os dois recebem os eventos. O botão "Pausar bot" só funciona no cenário 1.

### Mensagens que o bot envia

A Meta não manda no webhook o texto das mensagens que o Make/Typebot enviam, só o status (enviada, entregue, lida). O CRM mostra essas mensagens como "(mensagem enviada pela automação)". Para ver o texto, adicione no cenário do Make, depois do envio, um módulo **HTTP > Make a request**:

```
POST https://crm.japax01.com.br/api/mensagens
Authorization: Bearer <API_TOKEN>
Content-Type: application/json

{ "telefone": "{{telefone}}", "texto": "{{texto enviado}}", "wa_message_id": "{{messages[].id da resposta da Meta}}" }
```

### Colocar o lead num projeto pela automação

Se o Typebot pergunta o assunto, o Make pode já classificar o lead:

```
POST https://crm.japax01.com.br/api/leads
Authorization: Bearer <API_TOKEN>

{ "telefone": "5562999998888", "nome": "Maria", "projeto": "Guilda", "etapa": "Novo", "etiquetas": "anúncio", "origem": "Instagram", "pausar_bot": true }
```

Todos os campos menos `telefone` são opcionais. Projeto e etapa são pelo nome (sem diferenciar maiúsculas). `pausar_bot: true` serve para o Typebot "passar para humano".

## Rodar local

```bash
npm install
# Postgres local com usuário/banco crm (ou ajuste DATABASE_URL)
echo "ADMIN_PASSWORD=teste
DEMO_MODE=true
DATABASE_URL=postgres://crm:crm@localhost:5432/crm" > .env
npm run dev          # http://localhost:3100 (usuário admin, senha teste)
npm test             # usa o banco crm_test
```

Com `DEMO_MODE=true` aparece "Simular mensagem recebida" na lista de conversas. Sem as chaves da Meta, os envios só vão para o log (aparecem como "simulado").

## Publicar na VPS (crm.japax01.com.br)

```bash
git clone git@github.com:Japinha01/japax-crm.git /opt/japax-crm && cd /opt/japax-crm
cp .env.example .env && nano .env      # POSTGRES_PASSWORD, ADMIN_PASSWORD, chaves da Meta, FORWARD_WEBHOOK_URLS, API_TOKEN
docker compose up -d --build
sudo cp deploy/nginx-crm.conf /etc/nginx/sites-available/crm
sudo ln -s /etc/nginx/sites-available/crm /etc/nginx/sites-enabled/crm
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d crm.japax01.com.br
```

As migrações do banco rodam sozinhas ao iniciar. Backup diário em `./backups`.

### Ligar na Meta

1. Em developers.facebook.com > seu app > WhatsApp > Configuração > Webhook: URL `https://crm.japax01.com.br/webhooks/whatsapp`, token de verificação = `WA_VERIFY_TOKEN`.
2. Assine o campo **messages**.
3. Mande uma mensagem para o número e veja chegar em Conversas. Confira no Make se o cenário continuou rodando.

Para voltar atrás, é só recolocar a URL antiga do Make na Meta.

## Instância do Max Buriti (maxburiti.japax01.com.br)

```bash
git clone https://github.com/Japinha01/central-maxburiti.git /opt/central-maxburiti && cd /opt/central-maxburiti
bash deploy/maxburiti/instalar.sh     # cria o .env com senhas geradas, sobe na porta 127.0.0.1:3110, nginx e HTTPS
# Importar (os arquivos ficam fora do Git; apague depois):
docker compose exec -T app node dist/scripts/importar.js vagas Vagas_MB.xlsx < Vagas_MB.xlsx
docker compose exec -T app node dist/scripts/importar.js telefones < telefones.txt
```

Para atualizar depois de um merge: `git pull && docker compose up -d --build`.
