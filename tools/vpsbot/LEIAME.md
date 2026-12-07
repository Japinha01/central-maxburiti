# VPS Bot (Telegram)

Bot universal para rodar comandos na VPS pelo Telegram, com progresso ao vivo e aviso no fim.
Um arquivo Python, sem dependências. Só obedece ao seu ID do Telegram, em conversa privada.

## Comandos
- `/p` escolhe o projeto (botões) ou `/p maxburiti`
- `/status` `/logs` `/deploy` `/reset` no projeto escolhido (`/deploy crm` roda direto em outro)
- `/sh comando` roda na pasta do projeto, sempre com botão de confirmação
- `/jobs`, `/cancelar`, `/recarregar` (relê os projetos), `/ajuda`

Enquanto roda, uma mensagem é editada a cada 3 s com barra, tempo e últimas linhas, e tem botão Cancelar.
No fim chega uma mensagem nova (com notificação) dizendo se deu certo.
A barra é real quando o comando imprime `##PASSO 2/5 descrição`, `[3/7]` do docker build ou `45%`; senão é animada.

## Instalar
1. No BotFather: `/newbot`, copie o token. Seu ID: mande qualquer coisa para `@userinfobot`.
2. Copie esta pasta para a VPS e rode `sudo bash instalar.sh` (ele pergunta token e ID; o token fica só em `/etc/vpsbot/vpsbot.env`).
3. Projetos em `/etc/vpsbot/projetos.json`; depois de editar, mande `/recarregar`.

Roda como usuário `duam` (que tem sudo sem senha), serviço `vpsbot` (`journalctl -u vpsbot -f`).
