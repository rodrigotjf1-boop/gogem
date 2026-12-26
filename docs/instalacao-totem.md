# Instalação e configuração do totem GoGeM

> Procedimento completo para colocar um totem GoGeM em operação: da nuvem ao
> pinpad. Siga na ordem. Cada passo diz **onde** fazer e **como confirmar** que
> deu certo.

## 0. Visão geral

O totem é um APK Android que fala com:

- a **nuvem GoGeM** (`api.gogem.com.br`) — catálogo, pedidos, pareamento, PIX;
- o **Regem** (opcional) — importa o cardápio e recebe as vendas;
- o **Mercado Pago** (opcional) — PIX por QR;
- o **pinpad Elgin** (opcional) — cartão crédito/débito pelo TEF.

Pagamento é modular (contrato `PaymentProvider`): **PIX pelo PSP** e **cartão
pelo TEF** convivem e ligam/desligam por configuração.

---

## 1. Pré-requisitos

**Hardware**

- Tablet/totem Android (ARM64 recomendado; ARM 32 suportado).
- (Cartão) Pinpad homologado Elgin — ex.: **Gertec PPC930** — + app **IDH
  ElginTef** instalado no aparelho.
- (Impressão) Impressora térmica ESC/POS (USB/rede), se for imprimir cupom.

**Contas / acessos**

- Login no **admin** do GoGeM (`app.gogem.com.br`), perfil gerente+.
- (Regem) token do equipamento **servidor_local** no Regem.
- (PIX) **Access token** do Mercado Pago da loja.
- (Cartão) terminal Elgin **ativado** (CNPJ credenciado no SiTef/adquirente).

---

## 2. Nuvem (uma vez por ambiente)

No serviço **`gogem-api`** (EasyPanel):

1. **Migrations** — aplicar as pendentes no `gogem-db`, em especial:
   - `20260801000000_kiosk_release` (auto-update do APK);
   - `20260804000000_pix_charge` (PIX).
2. **Variáveis de ambiente** (só o que usar):
   - `CORS_ORIGIN=https://app.gogem.com.br` (a API já libera `*.gogem.com.br`).
   - `GOGEM_PSP` / `MERCADOPAGO_ACCESS_TOKEN` — **não precisa**: o PIX é
     configurado por loja no admin (env é só fallback de dev).
3. **Confirmação:** `GET https://api.gogem.com.br/api/v1/health` responde ok.

---

## 3. Build/obtenção do APK

O APK já sai apontando para produção (`api.gogem.com.br`). Escolha os
`--dart-define` conforme o que a loja usa:

```bash
flutter build apk --release --split-per-abi \
  --dart-define=GOGEM_API_URL=https://api.gogem.com.br/api/v1 \
  --dart-define=GOGEM_PAYMENT_PROVIDER=elgin   # só se for usar cartão no pinpad
```

- `GOGEM_PAYMENT_PROVIDER`: `fake` (padrão, bancada) · `elgin` (cartão no pinpad).
  **PIX independe disso** (vai sempre pelo PSP).
- Artefato: `build/app/outputs/flutter-apk/app-arm64-v8a-release.apk`.
- **Confirmação:** instala e abre na tela de descanso (sem "sem conexão").

> Depois do primeiro APK instalado, as próximas versões chegam sozinhas (§8).

---

## 4. Pareamento do totem

1. **Admin → Auto atendimentos** → cadastrar totem → gera um **código de 6
   dígitos** (vale 15 min).
2. **No totem:** abra o portão admin (5 toques no canto superior esquerdo da tela
   de descanso) → digite o código.
3. **Confirmação:** o totem sai do "aguardando pareamento" e sincroniza o
   cardápio (badge de sync no catálogo).

### 4.1 Senha do painel do totem

O painel do totem abre com 5 toques no canto superior esquerdo da tela de
descanso e pede uma senha, a mesma em todos os totens da loja.

1. Em **Admin → Auto atendimentos**, no cartão **Senha do painel do totem**,
   clique em **Definir senha** e escolha 6 números. Anote antes de salvar: ela
   não aparece de novo.
2. O totem ligado recebe a senha em até 1 minuto. Daí em diante só ela abre o
   painel, mesmo sem internet; a de fábrica deixa de valer.
3. O cartão diz quais totens ainda abrem com a de fábrica: a senha da loja vale
   a partir do app 0.6.15.

Cinco erros seguidos travam a porta por 1 minuto; se continuarem, por 2, 4, 8 e
15. Esqueceu a senha? **Trocar senha**, no mesmo cartão, com o totem na internet.

---

## 5. Integração com o Regem (opcional)

Para importar o cardápio e mandar as vendas do totem ao Regem.

1. No **Regem**: Gestão → Equipamentos & Apps → cadastre/pegue o **Servidor
   local (edge)** e copie o **token**.
2. No **admin GoGeM → Integrações → Regem → Configurar**:
   - URL da API: `https://api.dmsregem.com/api/v1`
   - Token de sincronização: o token do servidor_local
   - **Token de integração (recomendado):** o `rgm_it_…` da loja, emitido pela
     distribuição no Regem (Distribuição › Tokens de integração › "Para quem":
     GoGeM). Aparece uma vez só: copie na hora. Com ele, o GoGeM chama o Regem
     pela API de integração; o token de sincronização continua (é por ele que o
     Regem avisa o GoGeM, até a troca dos avisos).
   - marque **Integração ativa** → **Salvar**.
3. **Testar conexão** → "Conexão ok — N produto(s) … (pelo token de integração).
   Avisos do Regem: ligados (assinados)." — com o token de integração, o teste
   também liga os **avisos assinados** do Regem (cancelamento com estorno e o
   "Publicar no GoGeM" chegam assinados). Para voltar ao caminho antigo, use
   **Desligar avisos** no cartão do Regem; para religar, **Testar conexão** de novo.
   Depois **Importar catálogo** (traz produtos + imagens).
   - Se aparecer "O Regem recusou o token de integração…" ou "…não tem
     permissão…": o token foi revogado, venceu ou não tem os escopos do totem.
     Emita outro no Regem, cole aqui e teste de novo — enquanto isso, as vendas
     esperam na fila do totem.
4. **Confirmação:** os produtos (com foto) aparecem no Catálogo do totem.

---

## 6. PIX (Mercado Pago) — por loja

1. **Admin → Integrações → Mercado Pago (PIX) → Configurar**:
   - **Access token** (produção `APP_USR-…`; teste `TEST-…`) → **Salvar** →
     **Ativar**.
2. **Testar conexão** → "Conexão ok — conta X".
3. **Webhook (recomendado):** no painel do Mercado Pago, aponte as notificações
   de `payment` para `https://api.gogem.com.br/api/v1/pagamentos/pix/webhook`.
   Ao salvar, o Mercado Pago mostra a **assinatura secreta** da aplicação: copie
   assim que ela aparecer e cole em **Admin → Integrações → Mercado Pago →
   Assinatura secreta dos avisos** → **Salvar**. O GoGeM confere essa assinatura
   em todo aviso; **sem ela, os avisos são recusados (401)** e o totem confirma o
   pagamento só pela consulta que faz enquanto espera (funciona, só não acelera).
4. **Confirmação:** no totem, escolha PIX → aparece o QR; pague → o totem detecta
   a aprovação (polling + webhook) e conclui o pedido.

> **Sem configurar**, o PIX roda em **sandbox** (QR de teste que aprova sozinho
> em ~6s) — ótimo para validar o fluxo antes de ligar a conta real.

---

## 7. Cartão pelo pinpad (Elgin TEF) — opcional

1. **Instale o app IDH ElginTef** no totem (loja Elgin / APK do IDH).
2. **Configure e ative o terminal** (uma vez), pela interface do IDH ou pelos
   intents `configurar` + `ativar` (CNPJ credenciado).
3. **APK do totem** buildado com `--dart-define=GOGEM_PAYMENT_PROVIDER=elgin`
   (§3).
4. **Confirmação:** no totem, escolha **Crédito/Débito** → o IDH assume a tela e
   pede o cartão no pinpad; ao aprovar, o totem conclui o pedido.

**Teste da tomada (recomendado antes de operar):** arranque o cabo do pinpad no
meio da transação → o totem cancela e volta ao descanso, sem pedido órfão.

> A validação real do cartão **exige o PPC930 + IDH ativado**. Sem eles, a forma
> de cartão responde indisponível/cancelado.

---

## 8. Atualização do app

O totem procura versão nova a cada 30 minutos, baixa enquanto está na tela de
descanso e instala quando ninguém está usando. O totem **preparado** (8.1) faz
isso sozinho. No que não foi preparado, o Android pede um toque em **Instalar** a
cada versão (8.3).

### 8.1 Preparar o totem para atualizar sozinho (uma vez por totem)

O Android só instala sem perguntar quando o app é o **dono do aparelho** (device
owner). Com esse papel, a tela também fica presa no GoGeM, sem a saída
"Voltar + Visão geral".

Você precisa de um computador na rede da loja com o `adb` e o Git Bash, do APK
da loja (artifact `gogem-totem-apk-producao`, versão 0.6.14 ou mais nova) e do
totem ligado, sem cliente, com a depuração já liberada para esse computador.

1. Na pasta `apps/kiosk`, com o IP do totem:
   ```bash
   bash tool/totem-dono-do-aparelho.sh 192.168.0.17 app-release.apk
   ```
   O roteiro confere o modelo do aparelho, instala o APK por cima, dá o papel ao
   GoGeM e espera o totem voltar. Pareamento, vendas e a permissão da impressora
   continuam. Pode repetir.
2. **Confirmação:** a última linha é `PRONTO: este totem passa a atualizar
   sozinho.` No totem, **Painel → Atualização** diz "em dia · atualiza sozinho".

Se ele parar, o motivo vem escrito depois de `PAROU:`. Se o aparelho tiver uma
conta cadastrada (do Google, por exemplo), remova em **Configurações do
Android → Contas** e rode de novo.

### 8.2 Publicar uma versão

1. Gere o APK em **Actions → Build APK (totem)**, perfil `producao`. O número
   depois do `+` na `version` do `apps/kiosk/pubspec.yaml` tem de ser maior que o
   da versão anterior.
2. **Console da Distribuição → Versões**: suba o `.apk`, informe a versão e o
   code → **Publicar**. A publicação confere o arquivo: recusa o APK de teste, o
   da Google Play e o que não é a versão digitada.
3. Em cada loja atualiza **um totem por vez**, e os outros só depois de o
   primeiro **vender** com a versão nova. Se em 3 dias ele não vender, mas estiver
   ligado e com a impressora pronta, os outros seguem. **Liberar para todos**
   dispensa essa espera.
4. **Versão de cada totem**, na mesma tela, mostra quem já recebeu e o que falta
   nos outros.
5. A versão saiu com defeito? **Pausar**: quem ainda não instalou deixa de
   receber. O Android não volta para uma versão menor, então quem já instalou só
   se corrige com uma versão mais nova.

Um totem que não voltou da atualização segura os outros da loja, e a tela diz
qual foi. Para liberar sem ele, desative-o em **Admin → Auto atendimentos** ou
publique uma versão mais nova.

### 8.3 Totem sem o preparo

Uma vez por totem, libere a instalação pelo próprio app:
`adb shell appops set br.com.dms.gogem_kiosk REQUEST_INSTALL_PACKAGES allow`.

A pergunta do Android aparece **ao ligar o totem** ou em **Painel do totem →
ATUALIZAR O APP**: toque em **Instalar**. O totem fecha e abre sozinho na versão
nova. Se ninguém tocar, a pergunta some em 2 minutos e o totem volta a vender na
versão atual.

**Totem ainda na 0.6.13 ou numa anterior:** atualize ao ligar, com a tela solta.

1. Em "O app está fixado", toque em **Não, obrigado**.
2. Em "Quer instalar uma atualização para este aplicativo?", toque em
   **Instalar**.
3. O totem volta na versão nova e pergunta de novo se fixa a tela: toque em
   **Entendi**.

Com a tela fixada no passo 1, o Android trava depois do Instalar e reinicia
sozinho, o que leva 1 minuto ou mais. O totem volta na versão nova do mesmo jeito
(ERR-087).

### 8.4 Mexer no aparelho e devolver

- **Painel do totem → SAIR DO MODO KIOSK** solta a tela e abre as Configurações
  do Android (rede, som, impressora). O botão **Início** volta para o totem, que
  prende a tela de novo.
- **Painel do totem → DEVOLVER O APARELHO** tira o papel de dono. Faça isto antes
  de desinstalar o app ou de dar outro uso ao aparelho: o Android não desinstala
  nem limpa o dono do aparelho, e só o próprio app consegue devolver.

---

## 9. Aparência (tema da loja)

**Admin → Configurações → Aparência do totem**: cores, logo, tela de descanso e
**Estilo do totem** (Padrão / Brasa / Burger House — este aplica a paleta em 1
clique). Aplica no próximo sync do totem.

---

## 10. Checklist final

- [ ] `gogem-api` no ar, migrations aplicadas.
- [ ] APK instalado e **pareado** (sincroniza o cardápio).
- [ ] Senha do painel definida pela loja (§4.1).
- [ ] Totem preparado para atualizar sozinho (§8.1).
- [ ] Catálogo com produtos e fotos (Regem importado, se usar).
- [ ] PIX: "Conexão ok" + QR aparece no totem (ou sandbox aprovando).
- [ ] Cartão (se usar): IDH ativado + crédito/débito concluindo no pinpad.
- [ ] Teste ponta a ponta: pedido → pagamento → cupom/senha → aparece no Regem
      (se integrado).

Pronto: totem em operação.
