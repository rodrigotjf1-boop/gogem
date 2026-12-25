# GoGeM — ficha da Play e o caminho até a produção

Estado em 13/12/2026: app `br.com.dms.gogem_kiosk` na conta de organização da DMS (a mesma do Regem Entregador —
uma advertência de política atinge as duas). Até aqui só teste interno; agora, a produção. O que é do Play Console e
o que é do código está separado abaixo. ERR-058 tem o porquê de cada mudança no app.

## 1) Detalhes do app (Presença na loja › Versão principal da página)

- **Nome do app** (máx. 30): `GoGeM`
- **Descrição breve** (máx. 80):
  `Autoatendimento em totem: monte seu pedido e pague com cartão ou Pix.`
- **Descrição completa** (máx. 4000):

```text
O GoGeM é o aplicativo de autoatendimento em totem para restaurantes, lanchonetes e
food service. O cliente monta o pedido na tela, personaliza os itens e paga no próprio
totem, com cartão na maquininha ou Pix. O pedido vai direto para a cozinha e o cliente
recebe o comprovante com a senha de retirada.

Recursos:
• Cardápio com fotos, categorias e complementos, publicado pela loja.
• Sugestões e combos configuráveis pela loja.
• Pagamento com cartão na maquininha Mercado Pago Point ou Pix.
• Impressão do comprovante, com controle do papel da impressora.
• Nome para chamar o pedido e CPF na nota, os dois opcionais.
• Modelos de tela que a loja escolhe no painel.
• Atualização pela Google Play.

O GoGeM é usado nos totens dos estabelecimentos que contratam a solução. O totem
precisa ser pareado com a loja (código gerado no painel do GoGeM) para funcionar.
```

- **Categoria**: App › `Empresa`.
- **Contato** (Configurações da página da loja): e-mail `distribuicao@gogem.com.br`, site `https://gogem.com.br`, sem
  telefone. ✅ salvo em 13/12.
- **Política de privacidade (URL)**: `https://gogem.com.br/privacidade/` ✅ salvo em 13/12. A página mora no repositório
  `dms-sites` (`sites/gogem/src/pages/privacidade.astro`); tem a seção `#exclusao`, que a declaração de exclusão de
  dados aponta. **O site não sobe sozinho com o merge**: vai ao ar pelo **Implantar** do serviço do GoGeM no projeto
  `landings` do EasyPanel (`deploy/NOVA-LANDING.md` do `dms-sites`, passo 5). Conferir depois:
  `curl -s https://gogem.com.br/privacidade/ | grep -c 'id="exclusao"'` → 1. Sem isso, o link da exclusão aponta para
  uma seção que não existe — não enviar à revisão antes.
- **Gráficos** ✅ na ficha desde 23–24/11: ícone `gogem-icone.png` (512×512), recurso gráfico `gogem-destaque.png`
  (1024×500) e 3 capturas de telefone **do app de verdade** no totem (9:16, 685×1217). A Play recusa arte que não mostra
  o app: os protótipos de `docs/templates/mockups/` NÃO servem (são do protótipo HTML e mostram o que o app não faz —
  ver o README de lá). Para o selo de promoção a Play pede 4 capturas com 1.080 px ou mais de lado — opcional.
- **Textos** ✅ salvos em 13/12 (rascunho da página, nome trocado de "Gogem" para "GoGeM").
- **Declaração de recursos de IA** (etapa "Avaliação" da página): pergunta se alguma imagem da ficha foi criada ou
  editada com IA. Ícone e capturas não foram; o recurso gráfico `gogem-destaque.png` (23/11) é o dono quem sabe. Com a
  resposta, **Salvar** (não "Salvar como rascunho") deixa a página pronta para o envio.
- **Produção direta**: a conta é de organização, então o painel não exige o teste fechado com 12 testadores antes da
  produção (exigência só das contas pessoais).

## 2) Segurança dos dados — respostas (✅ rascunho salvo em 13/12; envia depois do Público-alvo)

- Coleta ou compartilha dados: **Sim**. Criptografados em trânsito: **Sim**.
- Criação de conta: **o app não permite criar conta**; login com conta de fora: **Não**.
- O usuário pode pedir a exclusão: **Sim** — `https://gogem.com.br/privacidade/#exclusao`.

| Tipo de dado (Play) | Coleta | Compartilha | Obrigatório | Finalidade |
|---|---|---|---|---|
| Informações pessoais › Nome | Sim | Não | Opcional | Funcionalidade do app |
| Informações pessoais › Outras informações (CPF) | Sim | Não | Opcional | Funcionalidade · Segurança e compliance |
| Informações financeiras › Histórico de compras | Sim | Não | Obrigatório | Funcionalidade do app |
| Informações e desempenho do app › Registros de falhas | Sim | Não | Obrigatório | Análise |
| Informações e desempenho do app › Diagnóstico | Sim | Não | Obrigatório | Funcionalidade · Análise |

- "Não compartilha": para a Play, entregar ao **prestador do serviço** (Mercado Pago, o estabelecimento que opera o
  totem) e a autoridade por **obrigação legal** não conta como compartilhamento.
- Dados do cartão: **não coletados pelo app** (a maquininha da Mercado Pago lê e processa).
- **Não** coleta: localização, contatos, arquivos, câmera, áudio, ID de publicidade, identificadores do aparelho (o
  app não lê número de série nem IMEI — conferido em 13/12).
- Mudou o que o app coleta? Mudam juntos: esta tabela, a política do site, `lib/features/privacidade/` e a declaração
  no Play Console.

## 3) Classificação de conteúdo (IARC)

O questionário exige aceitar os Termos da IARC — é o dono que aceita. Respostas: categoria "Todos os outros tipos de
app"; sem violência, sexo, linguagem imprópria, drogas, jogos de azar; sem interação entre usuários, sem
compartilhamento de localização, sem compras digitais (o pagamento é de comida, fora do app). Esperado: **Livre**.

## 4) Público-alvo e conteúdo

Faixa etária-alvo: **18 anos ou mais** (ferramenta do estabelecimento). Não é destinado a crianças.

## 5) Acesso ao app (Detalhes do login) — o revisor do Google

O totem só funciona pareado, e o código normal vale 15 min e uma vez. Para a revisão existe **um código fixo** (ERR-058,
`apps/api/src/dispositivo/revisao-da-play.ts`):

1. Uma loja de **demonstração** no GoGeM (empresa própria, sem integração com loja real, cardápio de exemplo, pagamento
   "Dinheiro"/"pague no caixa" — o revisor não pode pagar nem precisa). **Todo produto e toda opção com código PDV
   preenchido** (qualquer número): item sem código é barrado antes de pagar, e o revisor não concluiria o pedido.
2. Na Frota dessa loja, um totem chamado exatamente **`Revisão Google Play`** (o nome é a trava: o código não toma
   nenhum outro totem).
3. Na API (EasyPanel), a variável `PLAY_REVISAO_TOTEM=<6 dígitos>:<id do totem>`. Sem a variável, o código é desligado.
4. **Modo demonstração (ERR-059, desde a 0.6.12+43):** o celular do revisor não tem a impressora USB do totem, e sem
   ela o totem fica "fora de operação". Por isso o pareamento pelo código da revisão (e só ele) responde
   `demonstracao: true`, e o app, nesse aparelho, usa a impressora simulada e **não fixa a tela** (sem Device Owner o
   Android pediria a fixação de tela ao revisor). O totem da loja pareado pelo código normal recebe
   `demonstracao: false` e segue igual: impressora de verdade, tela fixada. Um pareamento normal depois apaga a marca.
   O `.aab` 0.6.11+42 **não** serve para a revisão — fica bloqueado no celular.
5. No Play Console, as instruções (em inglês), com o código de 6 dígitos:

```text
The GoGeM app is a self-service kiosk for restaurants. It only works after the
kiosk is paired with a store. To review it:
1. Open the app. The first screen is "PAREAR TOTEM" (pair kiosk).
2. Type the 6-digit pairing code below and tap "PAREAR".
3. The app opens the demo store's menu. Tap the screen, pick any item, open the
   bag and continue. On "Seus dados" (your details) name and tax ID (CPF) are
   optional: tap "Pular" (skip).
4. Choose "Dinheiro" (pay at the counter). No real payment is made.
The review code opens the app in demonstration mode: the receipt printer is
simulated (a phone has no kiosk printer) and the screen is not pinned.
The privacy policy is available inside the app on the pairing screen and on the
"Seus dados" screen ("Política de privacidade").
Pairing code: <CÓDIGO>
```

Depois da aprovação, apagar a variável e o totem `Revisão Google Play` só quando o app sair da revisão (as atualizações
também passam por revisão — melhor manter).

## 6) Permissões

- O pacote da Play **não pede `REQUEST_INSTALL_PACKAGES`**: o `build-play-aab.yml` tira a permissão
  (`tools:node="remove"`) e um portão reprova o `.aab` que ainda a tenha. A Play só aceita essa permissão para quem
  instala outros apps como função principal, e proíbe o app de se atualizar por fora dela — no pacote da Play a
  atualização é a da loja (`in_app_update`, `GOGEM_SELF_UPDATE=false`).
- Conferido no `.aab` 0.6.11+42 (13/12): o app pede só `INTERNET`, `ACCESS_NETWORK_STATE` e `WAKE_LOCK`. O
  `android.permission.DUMP` que o `grep` acha no manifesto é a proteção do receptor `ProfileInstallReceiver` do AndroidX
  (vem em todo app), não um pedido do app.
- O APK de instalação direta (`build-apk.yml`) continua com ela: é por onde o atualizador próprio instala nos totens
  que não vêm da Play.
- Enquanto um `.aab` antigo (com a permissão) estiver numa trilha ativa (teste interno), o console pede a declaração
  "Permissão solicitar pacotes de instalação": a versão nova vai também para o teste interno, e a declaração some.

## 7) Os totens da loja e a Play

O app da Play é assinado pela chave do **Google** (Play App Signing); o APK direto, pela chave de upload. Um totem com
o APK direto **não atualiza** para o da Play por cima: trocar exige desinstalar e parear de novo. Os totens da loja
seguem no APK direto e na Distribuição do GoGeM até decisão do dono.
