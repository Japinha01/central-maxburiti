# Bot atual (antes da Central)

Hoje: **WhatsApp Cloud API → Make (cenário "Max Buriti") → Typebot**. Sem painel: ninguém vê as conversas.

## Make

- Cenário **"Max Buriti"**: webhook da Meta → Data Store "Sessões Typebot" (ID 126590, estrutura 448297: `phone`, `sessionId`,
  `versao`) → Typebot startChat/continueChat → roteador por tipo de resposta (texto, imagem, arquivo, link, vCard,
  1–3 opções = botões, 4+ = lista, link do Drive = documento, sessão expirada = recomeça).
- Truque de versão: para forçar o fluxo novo, troca-se o número da versão nos módulos 47, 55 e 157. Na Central isso acaba.
- Respostas de formulário (`nfm_reply`): chamado de área comum → confirmação + Gmail para a administração; "Minha unidade" →
  botão para o portal da construtora; vaga (`flow_token` começa com `vaga`) → Apps Script da planilha → vaga, pavimento e tipo.
- Cenário **"Aviso"**: formulário do Tally → todos os telefones do Data Store (imagem, PDF ou vídeo). Nunca apagar linhas
  do Data Store: é a lista de transmissão (~85 moradores).
- Plano Core, ~2.000–2.700 operações/mês. Token da Meta fixo nos módulos HTTP (risco; resolve-se ao sair do Make).
- Regras aprendidas: `escapeJSON` no texto do morador; lista do WhatsApp com título de até 24 caracteres e no máximo 10 itens.

## WhatsApp Flows (estáticos, versão 7.0)

- **Abrir Chamado**: telas CHAMADO → DETALHES; campos `categoria` (Elétrica, Hidráulica, Elevador, Portão/portaria,
  Interfone/câmeras, Infiltração, Limpeza, Jardim, Piscina/lazer, Outro), `local`, `unidade`, `descricao`, `urgencia`, `nome`.
  Protocolo = data/hora `AAMMDDHHmm`. O botão do menu tem de se chamar exatamente "Abrir Chamado".
- **Vaga de Garagem**: tela VAGA, campos torre e apto; `flow_token` = `vaga-<telefone>`.
- Pedido do síndico (27/11): chamado **dentro da unidade** → portal da construtora; **área comum** → confirmação + e-mail,
  e a construtora também recebe.

## Menu do Typebot (export de 26/11/2026, em `typebot/maxburiti-atual.json`)

Boas-vindas: "Olá, Seja Bem Vindo ao *CONDOMINIO MAX BURITI*!"

1. **Abrir Chamado** → abre o Flow de chamado
2. **Comunicação e Suporte** → Falar com Administração (Síndico / Sub Síndico), Falar com o Zelador, Falar com o Jurídico,
   Grupos do Condomínio (GP Aberto | Morador, GP Oficial | Avisos), Wi-Fi do Condomínio (rede "MAX BURITI" + senha)
3. **Gestão e Serviços** → Assistência Técnica (portal Vegatrinus), Concessionárias (Água, Energia, Gás com 3 fornecedores
   e PDF passo a passo), Regras de Reformas/Obras (horários + PDF), Taxas e Reserva Espaço (app Support; Financeiro/Boletos
   com "Falar com Financeiro" e "Falar com Nayane"; Reserva de Espaços com links das lojas e "Contatar responsável")
4. **Acesso e Garagem** → Portaria Remota (imagens + app Advisor Android/iOS, falar com portaria remota ou portaria),
   Vaga de Garagem (abre o Flow de vaga)
5. **Institucional e Projetos** → Projetos (Portal do Cliente FastBuilt)

"Falar com…" hoje envia um **cartão de contato** (JSON `{"type":"contact",...}` que o Make transforma em vCard).
Na Central, essas opções viram transferência para a equipe.

## Bugs conhecidos no fluxo atual

1. "Falar com o Zelador" está ligado à tela "Falar com Portaria" (manda o contato da portaria).
2. "Falar com o Jurídico" está ligado à tela "Falar com Nayane" (cobrança).
3. "Falar c/ Sub Sindico" não tem saída, e o contato do subsíndico está sem telefone.
4. A senha do Wi-Fi é enviada para **qualquer** número que escrever. Na Central (etapa 6): só para morador com apartamento
   confirmado; o botão é respondido pela Central e o Typebot não é chamado. Depois da virada, tirar a senha do bloco do Typebot.
5. O botão "Projetos" manda a todos o link do portal FastBuilt do síndico (com notas fiscais e laudos). Confirmar com o síndico.
