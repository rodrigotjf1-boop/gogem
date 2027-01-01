# Regem × GoGeM — Contrato de Integração (ENDPOINTS)

> Gerado por Claude Code a partir do código-fonte do Regem em **2026-07-24**. Commit base: **`65a98de`**.
> Todo endpoint marcado ✅ foi confirmado abrindo o handler/serviço real (método, path e campos do payload conferidos contra o código). Onde falta capacidade, está marcado `LACUNA:` seguido da proposta mínima.
> Todos os paths são relativos ao prefixo global **`/api/v1`** (`backend/src/main.ts:71`).

---

## 0. Visão geral técnica

| Item | Valor |
|---|---|
| **Framework/linguagem** | NestJS 10 + TypeScript. Bootstrap em `backend/src/main.ts`. |
| **Padrão de rotas** | Controllers por domínio em `backend/src/modules/<dominio>/<dominio>.controller.ts` (um módulo por domínio: controller + service + dto). ~70 controllers. |
| **Prefixo/versão** | `app.setGlobalPrefix('api/v1')` (`main.ts:71`). Toda rota nasce sob `/api/v1`. Breaking change ⇒ nova versão. |
| **Validação** | `ValidationPipe({ whitelist: true, transform: true })` global (`main.ts:74`) — campos fora do DTO são descartados. |
| **Autenticação padrão** | JWT **Bearer** (`Authorization: Bearer <token>`), HS256, `expiresIn: '12h'` (`auth.module.ts:18`). Guard revalida no banco a cada 30s (`jwt-auth.guard.ts:16,57`). |
| **Contrato/doc** | Swagger em `/api/v1/docs` (produção só com `SWAGGER_ENABLED=true`, `main.ts:77`). `addBearerAuth()`. |
| **Banco e ORM** | PostgreSQL (Supabase na nuvem / Postgres embarcado no edge) via **Drizzle ORM** + `pg`. Schema único em `backend/src/db/schema.ts`. Saldos de estoque e caixa são **derivados de ledger** (não há coluna de saldo). |
| **Segurança de borda** | `helmet()` (`main.ts:57`); CORS por env `CORS_ORIGIN` (`main.ts:62`); `rawBody: true` para assinatura de webhook; segredos `.env` podem ser cifrados com DPAPI no edge (`carregarEnvSeguro`). |
| **Multiempresa** | `tenant_id` em toda tabela de negócio; resolvido do **JWT** (claim `tenant`), nunca do body. `unidade_id` (= "loja") resolvido por `@UnidadeAtual()` (`unidade-atual.decorator.ts`): usuário preso à sua unidade; `presidente` lê header `X-Unidade-Id` (ou `null`=todas); perfil sem unidade → `NIL_UUID` fail-closed. `terminal_id` via header `X-Terminal-Id` (`terminal-atual.decorator.ts`). |

**Modelo de dados canônico relevante:** dinheiro do **catálogo** em **reais decimais** (colunas `numeric`, ex. `precoVenda`); o **fechamento de caixa** faz a conta em **centavos** internamente (`paraCentavos`). Converter na borda do GoGeM.

---

## 1. Autenticação de serviço (máquina-a-máquina)

### 1.00 "Conectar pelo Regem" — a ligação da loja pelo clique (Hub DMS F6, 15/11/2026)

O caminho que substitui o token colado: o presidente da empresa autoriza no **próprio Regem**, loja por
loja, e ninguém copia token (Padrão DMS §3; do lado do Regem: `docs/integracao-gogem/ENDPOINTS.md`,
"Pelo clique", Regem #1013). Nasce **desligado**: sem `GOGEM_REGEM_CLIQUE=true` o cartão segue só com o
token colado (§1.0), que continua valendo até o fim da F6.

| Item | Valor |
|---|---|
| **Começar** | Painel → Integrações → Regem → **"Conectar pelo Regem"** (`POST /integracoes/regem/clique`, gerente+). O servidor empurra o pedido (PAR, RFC 9126) com PKCE S256 em `{GOGEM_REGEM_API_URL}/integracao/autorizacao/pedido`, com o token do DMS ID do GoGeM (`client_credentials`, recurso `{API}/integracao`, as 3 permissões do totem), guarda o pedido (`regem_clique_pedidos`: `state` só em hash, verificador cifrado, 10 min) e devolve a página do Regem para o navegador ir. |
| **Voltar** | O Regem manda o navegador para `{GOGEM_PAINEL_URL}/integracoes/regem/volta` com `code`, `state` e `iss` (RFC 9207). O painel repassa tal como veio (`POST /integracoes/regem/clique/volta`) e tira o código da barra; o servidor confere o `iss` e o `state` (uma vez só, da mesma pessoa e da mesma empresa, dentro dos 10 min) e troca o código (`/integracao/autorizacao/token`) pela **ligação de cada loja marcada** (`dms_lg_regem_…`). A recusa do presidente volta como `recusado`, sem mudar nada. Sessão vencida no meio: o login devolve à volta com a busca. |
| **Guardar** | `integracoes.clique` (jsonb) da integração da empresa: as lojas (id, nome, prefixo, permissões) e a ligação de cada uma **cifrada** (`v1.`, contexto `clique:<loja>`); a matriz (ou a primeira) fica em uso. Nunca vai ao painel nem ao log. Conectar de novo troca tudo e apaga o "último teste" e o registro dos avisos (presos à credencial antiga). |
| **Chamar** | Com a ligação: `Authorization: Bearer <token do DMS ID do GoGeM>` + `DMS-Ligacao: dms_lg_regem_…`, sem token colado nem `X-Sync-Token`. A ligação **vence** o token colado, e a base é a do Regem que a emitiu (o `apiBase` colado antes não vale para ela). 401 → uma nova tentativa com token do DMS ID novo; recusa de novo → a mesma régua do §1.0 (marca no "último teste", segura as chamadas), com a mensagem "Conecte de novo pelo Regem, em Integrações › Regem › "Conectar pelo Regem"." **Diferença da ligação (ERR-052):** a recusa marcada se confere de novo sozinha — a primeira chamada depois de 4 min vai ao Regem; aceitou (qualquer resposta abaixo de 500 que não é 401/403/429) → a marca sai; recusou → marca de novo e espera mais 4 min; 5xx → a marca fica. Revogada continua recusada; recusa passageira do Regem (sem as chaves do DMS ID logo depois de subir) volta sozinha. |
| **O token do DMS ID** | Vale 1 h e é trocado na metade, por trás (`dms-id.cliente.ts`): com o DMS ID fora do ar, os totens seguem vendendo com o que está guardado até o fim dele. A conferência antes de cobrar pede um token que dure mais 6 min, o tempo de o cliente pagar. 401 do **token** (`token-invalido`; nas rotas do totem, o texto que começa por "Token do DMS ID") é passageiro — o Regem acabou de subir, sem as chaves — e não marca nada; 401 da **ligação** marca a recusa e segura as chamadas, conferida de novo a cada 4 min. |
| **Loja em uso** | Com mais de uma loja ligada, a lista "Loja do Regem em uso" no cartão (`POST /integracoes/regem/clique/loja`); a troca registra de novo os avisos pela ligação da loja nova. |
| **Avisos** | Depois da conexão, o GoGeM registra os avisos assinados (§1.0b) pela ligação, sozinho. |
| **Configuração** (a distribuição, no EasyPanel) | `GOGEM_REGEM_CLIQUE`, `GOGEM_REGEM_API_URL`, `GOGEM_REGEM_APP_URL`, `GOGEM_PAINEL_URL` (só https; padrões de produção) e o aplicativo M2M do GoGeM no DMS ID: `DMS_ID_EMISSOR`, `DMS_ID_APLICATIVO`, `DMS_ID_SEGREDO`. Configuração torta não liga: o motivo vai ao log. |
| **Código** | `apps/api/src/integracoes/regem/regem-clique.regras.ts` (config, PAR, volta), `regem-clique.service.ts`, `dms-id.cliente.ts`, `clique-guardado.ts`, `chamada-regem.ts`; painel: `components/integracoes/conectar-pelo-regem.tsx`, `routes/integracoes-regem-volta.tsx`. |
| **Provas** | `apps/api/test/regem-clique.spec.ts` (config, pedido, volta, lojas da troca), `test/regem-clique.service.spec.ts` (o fluxo com o Regem e o DMS ID falsos: iniciar, concluir, `iss` errado, pedido de outra pessoa, recusa do presidente, troca torta, token colado antes, troca de loja) e `apps/admin/test/integracoes-clique.test.tsx` (o cartão, a lista, a volta, a sessão vencida). |

### 1.00b Avisos ao Mister — o totem parado (Padrão DMS §15.6)

O GoGeM conta ao Regem, só em fatos, que um totem parou de dar sinal; quem escreve a frase, escolhe a hora e
pergunta ao dono é o Regem. Nasce **desligado** (`AVISOS_AO_MISTER=1` na API) e depende do "Conectar pelo Regem".

| Item | Valor |
|---|---|
| **Permissão** | Com a chave ligada, o pedido de conexão leva também `mister.propostas.enviar`, opcional. Quem já conectou conecta de novo e liga a permissão no Regem. Sem ela na resposta, nada sai. |
| **Mandar** | `POST {base}/integracao/mister/propostas`, com mais de 10 min sem sinal e de hora em hora enquanto durar: a mesma `chave` (`gogem/totem/<loja do Regem>/<id>`), o mesmo `desde` (o último sinal) e `lido_em` novo. O token do DMS ID é à parte, só com essa permissão. A assinatura (§9) usa o segredo da própria ligação. |
| **Encerrar** | `POST …/propostas/encerrar`: `resolvido` quando o totem volta; `cancelado` quando ele sai da conta (desativado, excluído, guardado há mais de 7 dias, a loja em uso trocada, a integração desligada). |
| **Não conta** | O totem nunca pareado, o que ainda não falou depois do pareamento, o de revisão da Play e o de uma loja com a própria integração do Regem. |
| **Guardar** | A chave `mister` de `integracoes.clique`, só a rotina escreve nela: o que está aberto, a espera pedida pelo Regem e a vez da cópia da API. Um clique novo conserva só o que falta encerrar. |
| **Respostas** | 401 do token: outro token, uma vez. Ligação inválida ou suspensa e permissão retirada: para até um clique novo, e o cartão diz. 404 sem o nome do problema: no dia seguinte. 429 e 503: o `Retry-After`. 400 e 422: o mesmo corpo não vai de novo. Sem resposta: a volta seguinte repete. |
| **Código e provas** | `avisos-ao-mister.regras.ts`, `.service.ts` e `.poller.ts` (a cada 2 min); `test/avisos-ao-mister.spec.ts` e `test/avisos-ao-mister.service.spec.ts` (este também num Postgres real, com `MISTER_PG_URL`). |

### 1.0 Token de integração da loja — `Authorization: Bearer rgm_it_…` (GoGeM, fase 3 da credencial própria, 20/10/2026)

O caminho NOVO, e o que um produto de fora do grupo DMS usaria: a **API de integração** do Regem
(Regem #658/#659, mig 323). O GoGeM a consome só pelo contrato público, sem atalho.

| Item | Valor |
|---|---|
| **Emissão** | Regem → Distribuição › Tokens de integração › "Para quem": **GoGeM**. Um token **por loja**, mostrado uma vez; o Regem guarda só o SHA-256. Formato `rgm_it_` + 43 caracteres base64url (50 no total). |
| **No GoGeM** | Integrações → Regem → campo **"Token de integração (rgm_it_…)"** (`tokenIntegracao`, opcional, cifrado `v1.` como os outros segredos — ver V24; o formato é conferido no salvar). |
| **Cabeçalho** | Com o token: **só** `Authorization: Bearer rgm_it_…` (sem `X-Sync-Token`, sem `X-Integrador`). Sem ele: o caminho de sempre (abaixo). Um lugar só monta isso: `apps/api/src/integracoes/regem/chamada-regem.ts` (`chamarRegem`). |
| **As 6 rotas e os escopos** | `GET /sync/catalogo` (`totem.catalogo.ler`) · `POST /sync/produtos/pausa` (`totem.produtos.pausar`) · `POST /vendas/externa-pdv/conferir` (antes de cobrar, só leitura; devolve também `pausados`, o que a loja tirou do totem; **combinada em 25/12/2026** — enquanto o Regem não a tem, responde 404 e a venda segue como antes), `POST /vendas/externa-pdv`, `POST /vendas/externa-pdv/falha` e `POST /delivery/totem-dinheiro` (`totem.vendas.lancar`). Os corpos: `docs/pagamento-conferido-ate-o-fim.md` e `docs/pagamento-dinheiro-totem.md`. A loja é a do token; a venda sai igual à de hoje (origem = o equipamento marcado como do GoGeM). |
| **Erros (problem+json)** | **401** `token-invalido` (inválido, vencido, revogado) e **403** `escopo-insuficiente`: o GoGeM **NÃO volta para o `X-Sync-Token`** (revogar tem de valer — decisão do dono, 19/10/2026); marca a recusa no "último teste" da integração (o painel mostra o "reconecte"), e as chamadas seguintes nem vão ao Regem até salvar um token novo ou o "Testar conexão" passar. A venda volta ao totem como "indisponível agora" (503) e espera na fila. **429** `limite-de-chamadas` (60/min por token): espera o `Retry-After` antes de chamar de novo. |
| **Rede da loja** | Não muda: o servidor da loja nem aceita o token de integração — o totem que fala com ele segue como sempre. |
| **Provas** | `apps/api/test/regem-credencial-integracao.spec.ts` (cabeçalhos, 401/403 sem volta, chamadas seguradas, 429) e `test/regem-bearer.e2e.spec.ts` (contra o Regem de verdade, opt-in por `REGEM_E2E_URL`: as 5 rotas, revogado → 401, sem escopo → 403, 61ª chamada → 429). |

### 1.0b Avisos assinados do Regem ao GoGeM — contrato 1 (GoGeM, fase 3 da credencial própria, 20/10/2026)

O contrato é o `docs/integracao-gogem/AVISOS-ASSINADOS.md` do Regem (Regem #680, fase 2), no padrão
**Standard Webhooks** (o mesmo do Regem com o Liame e o Farol). Substitui, loja por loja, a volta pelo
`X-Sync-Token` (`/sync/regem/pedido-cancelado` e `/sync/regem/publicar`, que seguem vivas até a fase 4).

| Item | Valor |
|---|---|
| **Ligar** (§2) | Sozinho, no **"Testar conexão"** que passa com o token de integração (decisão do dono, 19/10/2026): o GoGeM gera o segredo `whsec_` + 32 bytes, guarda **cifrado** na coluna `integracoes.avisos` **antes** de ir ao Regem (ao registrar, o cancelamento parado sai na hora) e faz `PUT /integracao/webhook` com o `Bearer rgm_it_…` da loja e `url = {GOGEM_URL_PUBLICA_API}/sync/regem/avisos/<id da integração>` (padrão `https://api.gogem.com.br/api/v1`). A rotina de 5 min só **religa** uma vez a cada 20 h o que já está ligado com o mesmo token (o Regem pausa depois de falhas; um PUT novo religa). Token novo salvo = registro apagado no Regem (o registro é preso ao token): o segredo vira o anterior e o próximo teste religa. |
| **Desligar** | Painel → Integrações → Regem → **"Desligar avisos"** (`POST /integracoes/regem/avisos/desligar` → `DELETE /integracao/webhook`). Só apaga daqui se o Regem confirmar (204/404): o Regem volta na hora ao caminho antigo. |
| **Receber** (§3) | `POST /sync/regem/avisos/:id`, pública. Confere, nesta ordem: integração (existe, ligada, com avisos) → relógio (±5 min) → assinatura (`v1,` + base64 do HMAC-SHA256 de `id.timestamp.corpo`, chave = o segredo decodificado, sobre o **corpo exato** — `rawBody: true` no `main.ts`; várias assinaturas separadas por espaço; o segredo anterior vale 10 min depois da troca) → `contrato` = 1. Falhou → **401** (contrato → **422** `contrato-nao-suportado`). O `X-Sync-Token` que ainda chega junto não autentica nada. A loja do Regem (§3.5) não é conferida: a integração do GoGeM não a guarda, e a assinatura já prende o aviso a ela. |
| **`pedido.cancelado`** (§4) | O mesmo `cancelarPorChave` de hoje; resposta `{ status, pedidoId, estorno: { feito, meio, valorCentavos, refundId, mensagem } }`. **Repetido roda de novo** e devolve o resultado atual (o Regem só repete quando não teve resposta ou o estorno eletrônico falhou). Pedido não encontrado → **422** `{ code: "pedido-nao-encontrado" }`, nunca 404 (na rota nova o Regem lê 404 como "endereço errado" e espera 6 h). `pedido.canceladoPor` (opcional, desde 13/11/2026): `"pessoa"` estorna; `"agente"` → **422** `{ code: "regra-invalida" }`, sem cancelar nem estornar (a exceção do estorno, abaixo); outro valor → **400**; ausente → como antes. |
| **`catalogo.publicar`** (§5) | Sincroniza os linkados e republica: `200 { alterados }`. |
| **Código** | `apps/api/src/integracoes/regem/avisos-regem.ts` (segredo, conferência), `regem-avisos.service.ts` (ligar, desligar, conferir), `regem-inbound.service.ts` (`tratarAviso`). |
| **Provas** | `apps/api/test/regem-avisos.spec.ts` (o **vetor do §3** bate; a ordem da conferência; ligar/religar/trocar/desligar; repetido roda de novo; 422) e o roteiro de ponta a ponta com o Regem real da fase 2 e o GoGeM compilado (18 de 18: ligar pelo "Testar conexão", assinatura feita pela função do próprio Regem, estorno PIX, repetido, 422, 401 de corpo mexido e de relógio, desligar). Em produção: o roteiro do §6 do contrato. |

### 1.1 Token de sincronização — `X-Sync-Token` (o caminho de sempre, até a fase 4)

**Não existe grant `client_credentials` / OAuth de aplicativo terceiro** *(levantamento original; a API de integração do §1.0 fechou essa lacuna)*. Há quatro mecanismos não-humanos; o que o GoGeM usava era o **sync token de dispositivo**.

| Item | Valor |
|---|---|
| **Endpoint de token** | **LACUNA** (não há emissor OAuth M2M). O dispositivo é **provisionado**, não faz login. |
| **Mecanismo recomendado** | **`X-Sync-Token`** (dispositivo `equipamento` tipo `servidor_local`). |
| **Identificação do GoGeM** | Toda chamada do GoGeM ao Regem leva **`X-Integrador: gogem`** junto do `X-Sync-Token` (GoGeM #137, `integracoes/regem/integrador.ts`). Na nuvem, o `SyncTokenGuard` marca aquele equipamento como a credencial do GoGeM (Regem: mig 290, ERR-108), e é com o token MARCADO que o Regem chama o GoGeM de volta (`/sync/regem/pedido-cancelado`, `/sync/regem/publicar`). A marca nasce da chamada do catálogo (sync a cada 5 min e "Testar conexão"). Sem o cabeçalho, o Regem não sabe qual `servidor_local` é o do GoGeM e o aviso de cancelamento sai com outro token (401, ERR-027). Teste: `apps/api/test/regem-integrador.spec.ts`. |
| **Guard** | `SyncTokenGuard` (`backend/src/modules/sync/sync-token.guard.ts:18`). Header `x-sync-token` → `equipamento.service.ts:254 validarToken` (match exato em `equipamento.token`, precisa `ativo`; coluna `unique`, `schema.ts:752`). |
| **Escopo** | Nível-dispositivo, revogável. `req.sync = { tenantId, unidadeId, equipamentoId }` — **tenant derivado do dispositivo, não spoofável pelo body**. Injeta via `@SyncCtx()`. |
| **Onde já é usado** | Telemetria/comandos do edge (`edge.controller.ts:83,109`), ingest de pedidos (`delivery.controller.ts:29`), resultado de TEF (`tef.controller.ts:86`), handshake do Socket.IO. |

**Bootstrap (pareamento por código) — PÚBLICO ✅**
- `POST /api/v1/publico/terminal/parear` (`pareamento.controller.ts:9`, `@Throttle 10/60s`). Body `{ codigo }` (6 dígitos, uso único, expira 15 min). Retorna **uma vez** um segredo hex de 32 bytes (`equipamento.service.ts:74`). É o enrolamento que gera o segredo do terminal.

**Outros mecanismos (contexto, não usar no GoGeM):**
- **Terminal pareado** — `TerminalSegredoInterceptor` (`auth/terminal-segredo.interceptor.ts:25`): headers `X-Terminal-Id` + `X-Terminal-Secret`, valida `segredoHash` (SHA). É **acompanhante de um JWT humano**, não auth de serviço isolada. ⚠️ *hole* de retrocompat: device pré-mig 142 com `segredoHash == null` passa sem segredo (`equipamento.service.ts:131`).
- **Console de distribuição** — `DistribuicaoGuard` (`distribuicao/distribuicao.guard.ts:21`): Bearer com **segredo separado** `DIST_JWT_SECRET`, claim `escopo === 'distribuicao'`, cross-tenant, cloud-only. Não é para o GoGeM.
- **JWT humano** — `POST /api/v1/auth/login` (email|usuario+senha), `/auth/pin`, `/auth/register`, `/auth/senha` (todos `@Throttle 5/60s`, `auth.controller.ts:16-42`). Payload JWT (`auth.service.ts:393`): `{ sub, tenant, cat, setor, uni, perm, nome, func }`. Resposta `{ access_token, user }`.

**LACUNA:** para um produto de terceiro (GoGeM SaaS multi-loja) o ideal é um **client-credentials com escopos** (`catalog:read`, `sale:write`) ou, no mínimo, **provisionar o totem como `equipamento` tipo `servidor_local`/`totem` e autenticar por `X-Sync-Token`** — reaproveita `SyncTokenGuard` (tenant server-side, revogável) sem inventar auth nova. Recomendação: **reusar o sync token no piloto**; evoluir para client-credentials quando abrir a API pública (S12).

---

## 2. Catálogo (leitura)

Controller `@Controller('produtos')` sob `JwtAuthGuard + RolesGuard` (`produto.controller.ts:23`). **Nenhum GET de catálogo é público** (só o menu tokenizado da §2.6). Sem paginação e sem filtros de query — cada endpoint filtra por `tenantId` do token.

### 2.1 Produtos ✅
- `GET /api/v1/produtos` (`produto.controller.ts:159`) — lista. Resposta real (SELECT `produto.service.ts:580`):
  ```
  id, codigo, nome, descricao, tipo, unidadeMedida, precoVenda, precoCusto,
  controlaEstoque, validadeDias, vaiParaProducao, controlaValidade,
  validadeFechadoDias, validadeAbertoDias, disponivelCardapio, pausadoEstoque,
  pausaMotivo, permiteNegativo, disponivelBalcao, ativo, categoriaId, fichaId,
  setorProducaoId, imagemRef, categoriaNome, fichaNome
  ```
- `GET /api/v1/produtos/:id` (`produto.controller.ts:164`, `getOne` service:604) — row inteira de `produto` + `variacoes[]`, `combo[]`, `complementos[]` (grupos+opções), `faixas[]`, `sugestoes[]`.
- ⭐ **Este é o par de endpoints do de-para** — são os únicos que trazem o `codigo` (PDV) e o `codigoPdv` das opções. O menu público (§2.6) **oculta** esses códigos.

- **Campo do código PDV (tabela.coluna): `produto.codigo`** (`schema.ts:1144` — `text('codigo')`, comentário "SKU / índice p/ integrações").
  - Tipo `text` (string livre, **não** UUID); **nullable**.
  - **Único por tenant**, índice parcial: `create unique index idx_produto_codigo on produto (tenant_id, codigo) where codigo is not null and deleted_at is null` (`database/migrations/021_produtos.sql:44`). Não é único por unidade.
  - **De-para recomendado: casar por `(tenantId, codigo)`.** Tratar `codigo` nulo como produto sem PDV (não casável). Existe `produto.unidadeId` (`schema.ts:1143`) mas **não** entra na chave e é opcional.
  - ⚠️ **O `codigo` muda e é reaproveitado** (Regem PR #692, migration 331, 20/10/2026: 61 produtos ganharam o código do iFood/Anota Aí, e o código antigo de uns virou o novo de outros). Por isso o GoGeM guarda também o **`id`** do produto (vem em `/sync/catalogo`) no ref — `{ sistema: 'regem', codigo_pdv, regem_id }` — e casa por ele; o `codigo_pdv` acompanha a troca e continua sendo o que vai na venda e na pausa (ERR-035).

### 2.2 Categorias ✅
- Tabela **`categoria_produto`** (`schema.ts:1120`) — *é a própria tabela de categorias* (nome enganoso; não é uma N:N). Campos: `id, tenantId, nome, parentId (subcategoria), ordem, ativo, imagemRef, descricao, disponibilidade (jsonb de janelas), timestamps, deletedAt`.
- Ligação: **escalar** `produto.categoriaId → categoria_produto.id` (`schema.ts:1147`). Um produto pertence a **uma** categoria. Categoria é **obrigatória** no cadastro (`produto.service.ts:833`).
- `GET /api/v1/produtos/categorias` (`produto.controller.ts:28`) → todas as colunas de `categoria_produto`.

### 2.3 Complementos/adicionais ✅
Dois níveis: **catálogo reutilizável** (migs 113-116) e **motor materializado** (o que o pedido/menu lê).
- Reutilizável: `opcao` (`schema.ts:1500`), `complemento`=etapa (`1524`: `regra`, `obrigatorio`, `min`, `max`, `canais`), `complemento_item` (`1541`: liga complemento↔opção, carrega `preco`), `produto_complemento` (`1557`: liga produto↔complemento com `ordem`).
- Materializado (ler): `complemento_grupo` (`schema.ts:1571`: `produtoId, nome, tipo(remover|adicionar|escolha), min, max, obrigatorio, ordem`) e `complemento_opcao` (`1589`: `grupoId, nome, precoDelta, produtoRefId, itemId, quantidade, codigoPdv, controlaEstoque, padraoMarcada, ordem`).
- Leitura: `GET /api/v1/produtos/:id/complementos` (`produto.controller.ts:203`, `complementosDe` service:717) → `grupos:[{...grupo, opcoes:[{nome, precoDelta, codigoPdv, controlaEstoque, padraoMarcada, quantidade, ordem}]}]`.
- **Preço da opção = `complemento_opcao.precoDelta`** (é **delta/acréscimo**, não absoluto). **Código PDV da opção = `complemento_opcao.codigoPdv`** (`schema.ts:1602`, nullable).
- **Regra confirmada (mig 126):** opção **sem** `codigoPdv` é **informativa** (ex. "ponto da carne", "talheres") — não baixa estoque, não soma preço (`produto.service.ts:320`; `const informativa = !(it.codigoPdv ?? '').trim();`). O menu público expõe só o booleano `informativa`, escondendo o código.

### 2.4 Preços e listas de preço ✅
- **Formato: DECIMAL em reais** (colunas `numeric`, retornadas como string, convertidas com `Number(...)`). Não há divisão por 100 na leitura do catálogo.
- Produto: `precoVenda` (`schema.ts:1151`, notNull default '0'), `precoCusto` (`1152`), `precoPromocional` (`1163`).
- **Preço por loja (per-unidade)? NÃO.** Um único `precoVenda` por registro de produto; não há tabela de preço por unidade.
- `produto_faixa_preco` (`schema.ts:2154`: `qtdMin, preco, ordem`) é **desconto por volume (B2B)**, não preço por loja. Variações (`produto_variacao`) têm `precoVenda` próprio por SKU.

### 2.5 Disponibilidade/estoque consultável ✅
- Flags no produto: `disponivelCardapio` (`schema.ts:1165`), `disponivelBalcao` (`1169`), `pausadoEstoque`+`pausaMotivo` (`1166`), `permiteNegativo` (`1168`), `ativo` (`1188`), `deletedAt`.
- Derivado `esgotado` (menu público, `cardapio.service.ts:919`): `esgotado = semEstoque || disponivelCardapio===false || pausadoEstoque===true`, onde `semEstoque` vem de `computeEsgotados` explodindo a ficha até o insumo no ledger `movimento_estoque` (saldo ≤ 0 e não `permiteNegativo`).
- ⚠️ **Não há endpoint de "saldo por produto"** — saldo existe só a nível de **insumo** (§4). Ver LACUNA abaixo.

### 2.6 Menu público (tokenizado) ✅
- `GET /api/v1/publico/cardapio/:token` (`cardapio.controller.ts:27`, service `menu()` :743) — **público, sem JWT**. `:token` = `cardapio_config.token` (12 hex, exige `ativo`).
- Payload rico: `loja{...}`, `categorias[{id,nome,descricao,imagemRef}]`, `produtos[{id,nome,descricao,precoVenda,precoDe,categoriaId,imagemRef,selos[],esgotado, variacoes[], grupos[{id,nome,tipo,min,max,obrigatorio, opcoes[{id,nome,precoDelta,informativa,padraoMarcada}]}]}]`, `banners[]`, `horarios[]`, `bairros[]`.
- ⚠️ **Limitação crítica p/ o de-para:** o menu público **NÃO inclui `produto.codigo` nem os `codigoPdv` das opções** (só o booleano `informativa`). Serve para **renderizar** o cardápio, não para casar por código PDV. Para o de-para, usar `GET /produtos` autenticado.

### LACUNAS do catálogo
- **L-CAT-1:** o menu público não expõe `codigo`/`codigoPdv`. Se o GoGeM só puder usar o token público, precisa adicionar esses campos ao payload de `menu()`. *(P — se optar pelo caminho público)*
- **L-CAT-2 (baixo custo, alto valor):** não há **endpoint de leitura autenticado por `X-Sync-Token`** (os GET de produtos exigem JWT humano). O import inicial do GoGeM precisará ou de um JWT de serviço ou de um `GET /produtos` aceitando o sync token. *(M)*
- **L-CAT-3:** sem "saldo/disponibilidade por produto" consultável (ver §4/L-EST-1).

---

## 3. Lançamento de venda (escrita) — CRÍTICO

Há **três** caminhos de escrita de venda. Nenhum, hoje, modela exatamente "venda de totem **paga** com split de pagamento + CPF, casada por `codigo_pdv`, com efeito imediato em caixa/estoque/fiscal". Resumo:

| Caminho | Auth | Item por | Idempotência | Caixa | Estoque | Fiscal | Split pgto | CPF |
|---|---|---|---|---|---|---|---|---|
| `POST /vendas/balcao` (`vendaBalcao`) | JWT + `pdv` | **`produtoId` (UUID interno)** | ✅ `idempotencyKey` | exige sessão aberta | imediato | sim | **sim** (`pagamentos[]`) | ❌ |
| `POST /delivery/ingest` (`ingest`→`venderExterno`) | **`X-Sync-Token`** | **`codigo` (PDV)** ou `produtoId` | ✅ por `externalId` | **sem sessão** (pré-pago) | **só na conclusão** | sim (se ativo) | ❌ (forma única) | ❌ |
| `fecharComanda`/`fecharMesa` | JWT + `mesas` | comanda já aberta | id da comanda | exige sessão | imediato | sim | mesa: forma única | ❌ |

### 3.1 Venda de balcão (o modelo de "venda paga") ✅
- `POST /api/v1/vendas/balcao` (`vendas.controller.ts:31`, `@RequirePerm('pdv')`, guards `JwtAuthGuard, RolesGuard, PermissoesGuard`). Injeta `@CurrentUser`, `@TerminalAtual` (`X-Terminal-Id`), body `VendaBalcaoDto`.
- **DTO real** (`dto/venda-balcao.dto.ts`):
  - `VendaBalcaoDto`: `itens: VendaItemDto[]`; `forma?: 'dinheiro'|'pix'|'cartao'|'transferencia'`; `pagamentos?: PagamentoDto[]` (split); `taxaServicoPct?: number`; `mesa?: string`; `unidadeId?: string`; **`idempotencyKey?: string`** ("offline-first").
  - `VendaItemDto`: **`produtoId: string` (UUID interno — NÃO `codigo_pdv`)**; `variacaoId?`; `quantidade`; `complementos?: string[]` (UUIDs de opção); `observacao?`.
  - `PagamentoDto`: `forma: string`; `valor: number`; `formaPagamentoId?: string`.
- **Grava:** `comanda` (status `'fechada'` = o "cupom", `vendas.service.ts:347`), `comandaItem` por linha (`:404`, snapshot `descricao`/`precoUnitario` calculados no servidor), `comandaItemComplemento` (`:420`), `movimentoEstoque` saída (`:458`), `lancamentoCaixa` **um por forma** (`:500`), ordens de produção (`:461`), `auditLog` (`:558`).
- **Retorno:** `{ comandaId, senha, subtotal, taxaServicoPct, total, producaoPayloads, viaClienteItens, unidadeId, nfce:{status,chave,numero}|null }` (`:530`). Replay idempotente ⇒ `{ comandaId, idempotente: true }` (`:331`).
- **Identificador do lançamento no Regem = `comandaId`** (comanda em `'fechada'`); id humano = `senha`.
- ❌ **CPF não é capturado** — nem no DTO nem na tabela `comanda` (grep de `cpf` só acha regex de redação LGPD no edge). **CPF-na-nota é lacuna de todo o caminho de venda.**

### 3.2 Pedido de origem externa (o caminho reutilizável) ✅
Todos os canais (iFood, Anota Aí, 99food, Cardápio Web, Open Delivery, manual) convergem em **um método genérico**: `DeliveryService.ingest()` (`delivery.service.ts:276`).
- **`POST /api/v1/delivery/ingest`** (`delivery.controller.ts:29`) — **`SyncTokenGuard`** (não JWT). Body `{ canal, pedido }`. Tenant/unidade vêm do dispositivo.
- **Shape normalizado** `PedidoNormalizado` (`adapters.ts:6`): `externalId?, displayId?, clienteNome?, clienteTelefone?, tipo:'entrega'|'retirada', endereco?, itens:[{ produtoId?, codigo?, descricao, quantidade, precoUnitario, observacao? }], total, formaPagamento?` — **itens carregam `codigo` (PDV) OU `produtoId`**; pagamento é **string única** (sem split).
- **Materialização:** `ingest` insere `pedido_externo` status `'novo'` (`schema.ts:1868`; default `statusPagamento:'na_entrega'`, `pago:false`). Vira comanda em `aceitar()` (`:470`, auto se `cfg.autoAceitar` e sem edge ativo). Mapeamento item→produto (`:498`): **por `codigo` primeiro, depois por nome** — `porCodigo = Map(prods.filter(p=>p.codigo)...)`. `aceitar` chama `vendas.venderExterno()` (`vendas.service.ts:643`): insere `comanda` `'fechada'` (`forma` = plataforma ou `'online'`), `comandaItem` (produtoId pode ser null → linha livre), `lancamentoCaixa` **sem `sessaoId`** (`:743`, "delivery é pré-pago"). **Estoque baixa só na conclusão** via `baixarEstoqueExterno` (`:876`).
- **Deferral no edge:** se há heartbeat de edge vivo, a nuvem pula a materialização (`deferirParaEdge` `:262`) e o edge processa.

### 3.3 Idempotência da venda ✅
- `vendaBalcao`: **presente e robusta** — `idempotencyKey` (pré-check `:321` + captura `23505` `:543`); coluna `comanda.idempotency_key` com índice parcial único `idx_comanda_idempotency (tenant_id, idempotency_key)` (`migrations/029_revisao_geral.sql:13`).
- `ingest`: dedupe por `externalId` por `(tenant, canal, externalId)` (`:316`). ⚠️ O controller `/delivery/ingest` **não repassa `clientRef`** — do endpoint, o dedupe depende do GoGeM enviar um **`externalId`/`id` estável** no `pedido`.
- **Não há convenção de header `Idempotency-Key`** genérico — é sempre um **campo no body** por endpoint.

### 3.4 Side effects de uma venda de balcão ✅
| Efeito | Onde | Nota |
|---|---|---|
| Estoque (ficha) | `acumularProduto` `:435` → `lancarSaidas` `:458` | `movimentoEstoque` saída, `onConflictDoNothing`; emite `estoque.baixado` |
| Caixa | exige sessão aberta (`:338`, "Abra o caixa"); `lancamentoCaixa` `:500/515` | balcão **requer** `caixa_sessao` origem `pdv` aberta |
| Financeiro | mesmos `lancamentoCaixa` categoria `venda` | sem tabela financeira separada |
| Fiscal | `fiscal.emitirSeAtivo(...)` `:590` | não-bloqueante; só se fiscal ativo na unidade |
| Cashback/fidelidade | **NÃO** no balcão | só no `aceitar` externo (`delivery.service.ts:541`) |
| Impressão | `imprimirViaCliente` `:574` | via do cliente na impressora `cupom` do terminal |
| KDS/produção | `producao.criarPedidos` `:461` + `emitirNovos` `:570` | ordens duráveis roteadas por destino do produto |

### VERDICT + LACUNA/proposta
- **Existe** um ingest externo reutilizável, autenticado por dispositivo, casando por `codigo_pdv` e idempotente: `POST /api/v1/delivery/ingest`. É exatamente como iFood/Anota Aí/99food já lançam. **Serve para "totem como canal de delivery/pré-pago".**
- **Não existe** um endpoint que lance uma **venda de PDV concluída e paga** (split de tender + CPF opcional + efeito **imediato** de caixa/estoque/fiscal) **por `codigo_pdv`** e autenticada por dispositivo. `vendaBalcao` modela a venda paga, mas exige **JWT com perm `pdv`**, **sessão de caixa aberta** e **itens por `produtoId` UUID**.
- **`LACUNA` (prioridade #1 do piloto):** criar um **adaptador fino** `POST /api/v1/vendas/externa-pdv` (ou estender `venderExterno`) que:
  1. autentica por `X-Sync-Token` (dispositivo → tenant);
  2. aceita itens por **`codigo_pdv`** (reusa `porCodigo` do `delivery.service`);
  3. aceita **`pagamentos[]`** (split, forma+valor+NSU/autorização) e marca `pago:true`;
  4. aceita **`cpf?`** e **`idempotencyKey`** (chave única do totem);
  5. decide o modelo de caixa (ver §5) e dispara estoque + fiscal imediatos.
  Assinatura sugerida no §9. É **pequeno** — é um adaptador sobre `venderExterno`/`vendaBalcao`, não construção do zero.

---

## 4. Estoque / ficha técnica

### 4.1 Baixa automática na venda — EXISTS ✅
Explosão recursiva da ficha em insumos, gravando `movimento_estoque` tipo `saida`:
- `vendaBalcao` → `acumularProduto` (`vendas.service.ts:125`) → `acumularFicha` (recursiva, `:61`: `consumo = quantidade * fatorCorrecao / rendimento * multiplicador`, sub-fichas recursam, ciclos protegidos) → `lancarSaidas` (`:196`, insere `movimentoEstoque {tipo:'saida', motivo:'venda', refTipo:'venda', refId:comandaId}` com `onConflictDoNothing`, idempotente por `idx_movimento_ref`).
- **Timing (importante p/ totem):** balcão/mesa baixa **no fechamento**; canal externo (`venderExterno`) **não** baixa no aceite — difere para a **conclusão** (`baixarEstoqueExterno` `:876`). O GoGeM precisa escolher o fluxo deliberadamente.

### 4.2 Consulta de saldo — por insumo EXISTS ✅ / por produto LACUNA
- `GET /api/v1/estoque/itens` (`estoque.service.ts:135`) — saldo **derivado do ledger** (`sum(entrada − saida ± ajuste)`). Row: `{id, nome, unidadeMedida, estoqueMinimo, custoMedio, categoriaItemId, fornecedorId, categoriaNome, fornecedorNome, saldo, valorEstoque, conversoes[]}` (`custoMedio`/`valorEstoque` nulos sem `ver_financeiro`).
- Também: `GET /estoque/inteligencia` (ROP, cobertura, ABC), `/estoque/validades` (FEFO), `/estoque/cmv` (perm financeiro), `/estoque/movimentos?itemId`, `/estoque/alertas`.
- **L-EST-1 (LACUNA):** **não há endpoint de saldo por produto** (o saldo vive só no insumo `item_estoque`). A disponibilidade do produto é recomputada indiretamente. Para o totem perguntar "este produto está disponível?", ou consumir `esgotado` do menu público, ou criar um `GET /produtos/:id/disponibilidade`. *(P/M)*

### 4.3 Ligação produto ↔ insumo (via ficha) — EXISTS ✅
Cadeia: **`produto.fichaId` (`schema.ts:1148`) → `ficha_tecnica` (`1033`: `rendimento`, `metaCmv`) → `ficha_ingrediente` (`1058`: `itemId` **ou** `subFichaId`, mutuamente exclusivos) → `item_estoque`**. Produtos nunca referenciam insumo direto. Contagem gera `movimentoEstoque {tipo:'ajuste'}` (`contagem.service.ts:232`).

---

## 5. Fechamento de caixa

### 5.1 Modelo — EXISTS ✅
- **`caixa_sessao`** (`schema.ts:872`): `{unidadeId, terminalId, origem('pdv'|'delivery'), status('aberta'|'fechada'), turnoNumero, valorAbertura, valorInformado, valorEsperado, diferenca, valoresInformados(jsonb por forma), esperadoPorForma, diferencaPorForma, fechadaEm/PorId, obs}`. **Balcão = sessão por terminal**; **delivery = uma gaveta separada** (`terminalId` null, `origem='delivery'`).
- **`lancamento_caixa`** (`schema.ts:851`): `{unidadeId, tituloId, tipo(entrada|saida), valor, data, categoria, forma, descricao, estornoDe, sessaoId, comandaId, criadoPorId}`. Venda insere **um lançamento por forma** (`vendas.service.ts:500`).

### 5.2 Endpoints (`/api/v1/financeiro/...`) ✅
- `GET /caixa?origem=` — sessão aberta + operador (`financeiro.controller.ts:112`).
- `POST /caixa/abrir` — abre (terminalId via `@TerminalAtual`) (`:126`).
- `POST /caixa/movimentar` — sangria/suprimento (`:139`).
- `POST /caixa/fechar` — **fechamento cego** (`:202`, `fecharSessao` `:690`): operador informa `valoresInformados:{dinheiro,pix,...}`; esperado por forma = soma dos `lancamento_caixa` da sessão. Retorno `{esperado, informado, diferenca, esperadoPorForma, informadoPorForma, diferencaPorForma, formas[], alertou, limite, sessao{...}}`. Diferença > `limiteDiferencaCaixa` (default R$5) cria `ocorrencia` + audit.
- `GET /caixa/fechamentos?inicio&fim` — relatório de sessões fechadas (role presidente/gerente + perm `turnos`) (`:218`).

### 5.3 Totem no fechamento — PARTIAL / LACUNA
- Eixos de quebra hoje: **`origem` (pdv|delivery)**, **`terminalId`**, **`forma`**. Não há coluna de **canal/plataforma** em `lancamento_caixa`.
- Venda externa (`venderExterno`) insere lançamento com `sessaoId` **null** (`vendas.service.ts:743`) ⇒ **receita de totem NÃO entra em nenhum `caixa_sessao`** se lançada como externo; aparece só nos relatórios de fluxo/DRE, invisível ao fechamento de gaveta.
- **L-CX-1 (decisão de arquitetura):**
  - **(a)** Parear o totem como **terminal `pdv`** ⇒ ganha sessão de caixa própria (split por terminal sai de graça). Simples, recomendado quando o totem tem gaveta/pagamento local.
  - **(b)** Se o totem for pré-pago (TEF/PIX sem gaveta), adicionar uma **dimensão de origem/canal** em `lancamento_caixa` para o fechamento discriminar "totem". *(M)*

---

## 6. Fiscal

> **Atualização (24/09/2026):** a emissão é REAL — primeira NFC-e autorizada em homologação em
> 22/09/2026, contingência off-line (tpEmis 9) e cancelamento (110111) entregues. O estado abaixo
> (6.1–6.3) é o levantamento original, mantido como histórico; o contrato vigente com o totem é
> o **6.5**.

### 6.1 Estado real — PARTIAL ✅/LACUNA (levantamento original)
NFC-e (modelo 65) **totalmente modelada**, pipeline roda ponta a ponta, mas **a transmissão real à SEFAZ é stub**:
- Seleção do transmissor (`fiscal.service.ts:48`): `config.certRef ? SefazDireto : SefazMock`.
  - **`SefazMockTransmitter`** (`transmitter.ts:32`) — retorna `status:'autorizada'` com protocolo falso, **não toca a SEFAZ** (caminho ativo hoje).
  - **`SefazDiretoTransmitter`** (`transmitter.ts:57`) — **lança** "SEFAZ direto não configurado: plugue o certificado A1 e a assinatura/transmissão." É o **ponto de plugue** (A1 + XML-DSig + SOAP). **LACUNA:** transmissão real não implementada.
- Chave/XML/QR são reais (`chave.ts`, `nfce-xml.builder.ts`); URL do QR **hardcoded SP** (`fiscal.service.ts:31`) — precisa de trabalho por UF.

### 6.2 Endpoints (`/api/v1/fiscal/...`) ✅
- `POST /fiscal/comandas/:id/emitir` — emite NFC-e da comanda (`:48`, `emitir` service `:153`).
- **Automático após a venda:** `fiscal.emitirSeAtivo` (`fiscal.service.ts:318`) chamado por `vendaBalcao` (`:590`) e `venderExterno` (`:759`) — só se `fiscalConfig.ativo`; nunca bloqueia; erro ⇒ nota `rejeitada`. `vendaBalcao` retorna `nfce:{status,chave,numero}`.
- `GET /fiscal/notas` (perm `fiscal`) → `{id, numero, serie, chave, status, ambiente, valorTotal, motivo, emitidaEm, comandaId}` (`:393`).
- `GET /fiscal/notas/:id` — row completa com `xml`, `qrcode`, `protocolo` (`:59`).
- `POST /fiscal/notas/:id/cancelar` (presidente/gerente, justificativa ≥15) (`:65`).
- `GET/PUT /fiscal/config` (PUT presidente; CSC mascarado na leitura).

### 6.3 Dados p/ DANFE — EXISTS ✅
`nota_fiscal` (`schema.ts:1810`) guarda tudo: **`chave, qrcode, protocolo, serie, numero, xml, valorTotal, ambiente, status, motivo`**. `imprimirDanfe` (`fiscal.service.ts:422`) renderiza cupom texto (banner "*** HOMOLOGACAO - SEM VALOR FISCAL ***" quando `ambiente='2'`) e enfileira `impressao_job via:'fiscal'`. Emissão exige **NCM em todo produto** (`:195`) e puxa campos fiscais do `produto` (ncm, cfop, cest, origem, csosn, cstIcms, aliqIcms, gtin, cstPis, cstCofins…).

### 6.4 SAT / TEF
- **SAT-CF-e: AUSENTE** — só NFC-e modelo 65.
- **TEF: PARTIAL** — o backend é **camada de registro/orquestração**, não driver. PDV cria `pagamento_tef` (`schema.ts:2053`) `status:'pendente'`; o **agente de edge** (auth `X-Sync-Token`) faz `GET /api/v1/tef/pendentes` e `POST /api/v1/tef/:id/resultado` com `{status, nsu, autorizacao, bandeira, mensagem}` (`tef.controller.ts:86`). `tef_config.provedor` ∈ `mock|sitef|paygo|stone`, mas **nenhum SDK de adquirente está integrado no backend** — tudo delegado ao edge. `pagamento_tef` é **separado** de `lancamento_caixa`; liga à comanda por `vincularComanda`.

### 6.5 Resultado fiscal da venda do totem (Regem #574) — o contrato que o GoGeM implementa

No totem **a compra só termina com o cupom fiscal na mão do cliente**. A venda
(`POST /vendas/externa-pdv`, nuvem) e a liberação do pedido retido
(`POST /vendas/:pedidoId/liberar`, servidor da loja) respondem com o campo `nfce`:

| `nfce` | significado | o que o GoGeM faz |
|---|---|---|
| `null` | loja sem fiscal, ou ESTE totem desmarcado no Regem (mig 288) | segue sem DANFE |
| `status:'autorizada'` + `danfe` | nota autorizada (100/120/150) | imprime o DANFE **antes** do cupom da senha |
| `status:'contingencia'` + `danfe` (`protocolo:null`) | emitida off-line | imprime; 2ª via só com `viaEstabelecimento:true` (mig 287) |
| `status:'nao_emitida'`, `danfe:null`, `erro:{etapa,codigo,motivo,repete}` | a nota NÃO saiu e o Regem **desfez a venda** (estoque, caixa, cozinha) | estorna, avisa o cliente, registra o motivo |

- `etapa` ∈ `configuracao | rejeitada | denegada | sem_contingencia | interno`; `repete` = a próxima
  venda vai falhar igual (configuração, certificado, emitente) → o totem trava cartão/PIX por
  10 min depois de **duas** seguidas e alerta (telemetria `erro`). Uma só não trava: `repete`
  também vale para o NCM de um produto.
- **Prazos:** autorização com prazo TOTAL de 10 s no Regem; liberação em ~12 s no pior caso; a
  repetição espera uma emissão em andamento por até 25 s (depois, 503). O totem espera **45 s**
  (tentativa de 30 s + 2 s + repetição de 13 s); a nuvem do GoGeM espera o Regem por 30 s.
- **Repetição = reimpressão:** a mesma chamada, de novo, devolve a MESMA venda e a MESMA nota,
  com o DANFE remontado. A nuvem do GoGeM também guarda a resposta completa (`regemResposta`) e
  a devolve no reenvio.
- **Motivo no relatório:** o texto é o mesmo nos dois lados —
  `NFC-e não emitida (<etapa>[ <cStat>]): <motivo>`.
- **Onde se estorna:** nuvem → a própria nuvem do GoGeM estorna ao receber `nao_emitida` (e
  devolve `cancelado:true` + `estorno`); servidor da loja → o totem chama
  `POST /pagamentos/estorno` (X-Device-Token), que o Regem **repassa** à nuvem do GoGeM (só ela
  tem as credenciais do Mercado Pago). Corpo: `{orderId, motivo, etapa?, senha?, itens?}`;
  idempotente; prazo de 72 h desde o pagamento (depois, só pelo painel). No servidor da loja a
  nuvem cria o pedido já `cancelado`, para o relatório do GoGeM mostrar o motivo.
- **DANFE que não imprimiu:** servidor da loja → `POST /vendas/:pedidoId/falha-impressao
  {motivo}` → `{ok, notaCancelada, cancelamentoPendente}` (autorizada: 110111 na hora;
  contingência: cancelamento agendado para depois da autorização) → só com `ok:true` o totem
  estorna. Nuvem → o totem não desfaz a venda: ela vale, o DANFE vai para a fila de
  reimpressão e a tela manda o cliente ao balcão.
- **Cancelamento (decisão do dono, 25/09/2026):** com a integração do Regem ATIVA, cancela-se
  **no Regem**, nunca no painel do GoGeM (que recusa com 409 e esconde o botão). O Regem desfaz a
  venda e **avisa o GoGeM** em `POST /sync/regem/pedido-cancelado` (X-Sync-Token da integração)
  com `{idempotencyKey, regemComandaId?, motivo}` → o GoGeM estorna o cartão/PIX e responde
  `{status, pedidoId, estorno:{feito, situacao?, meio, valorCentavos, refundId?, mensagem}}`. Funciona nos
  dois modos: na nuvem cancela o pedido; no servidor da loja (a nuvem só tem o pagamento) estorna
  pelo `idempotencyKey` e cria o pedido cancelado para o relatório. Idempotente. Sem
  `idempotencyKey` e sem pedido na nuvem → 404 (não há como achar o pagamento).
- **`estorno.situacao` (25/12/2026):** com `feito:false`, diz quem devolve. `processando` = o
  Mercado Pago recusou agora e o GoGeM ainda tenta (30 min, 2 h, 6 h, 12 h e 24 h): o balcão **não**
  devolve. `negado` = o GoGeM não tenta mais: devolver por outro meio. Depois de uma recusa, o mesmo
  aviso reenviado só responde em que pé está; não pede de novo ao Mercado Pago. O fim chega também
  em "Cupons", pela `/vendas/externa-pdv/falha`: `<pedido>:devolvido` ou `<pedido>:devolver`.
- **A exceção do estorno (Padrão DMS do hub, decisão F5-10; 13/11/2026):** devolver o dinheiro
  sem aprovação no GoGeM só vale para o cancelamento que uma **pessoa** fez no Regem. O corpo leva
  `canceladoPor`: `"pessoa"` estorna; `"agente"` (um agente de IA) → **422**
  `{code:"regra-invalida"}` e nada muda — o agente precisa de um pedido com aprovação, que ainda
  não existe para o estorno; outro valor → **400**; ausente (o Regem de antes desta versão e os
  avisos que já estavam na fila dele) → aceito como antes. O token vem primeiro: sem token válido,
  401, antes da regra. As outras duas condições da regra (`conferirEstornoSemAprovacao` do pacote
  comum) valem pela construção: a venda é procurada só na empresa do token, e o estorno é sempre o
  TOTAL do próprio pagamento, uma vez só (`refunded` segura a segunda). Código:
  `apps/api/src/integracoes/regem/estorno-sem-aprovacao.ts`; provas:
  `apps/api/test/estorno-sem-aprovacao.spec.ts`.
- **Recusa definitiva** (400/422: código PDV que não existe, soma que não fecha) → o totem
  estorna e tira a venda da fila; **falha passageira** (rede, 5xx, 503) → reenvia.

### LACUNAS fiscais
- **L-FIS-3 (revista em 25/09/2026):** o Regem **não chama** `/sync/regem/pedido-cancelado`
  quando uma venda do totem é cancelada lá — o cartão/PIX do cliente não é estornado (só o GoGeM
  tem as credenciais do Mercado Pago). *(pedido ao Regem por prompt)* A rota
  `POST /vendas/externa-pdv/cancelar`, proposta em 24/09, foi DESCARTADA: o cancelamento não
  sai mais do GoGeM.
- **L-FIS-1:** transmissão real SEFAZ (`SefazDireto`) — cert A1, assinatura, SOAP, por UF. *(G — fora do escopo do piloto se o totem operar em "modo sem fiscal" ou "fiscal no integrado/Regem")*
- **L-FIS-2:** para o GoGeM emitir a partir de venda externa, `emitirSeAtivo` já cobre (dispara no `venderExterno`); falta só o CPF na nota (ligado à L-VEN-CPF).

---

## 7. Eventos / Webhooks

- **Barramento externo / assinatura: AUSENTE.** Não há produto de webhook de saída que um terceiro registre; URLs de webhook das plataformas são configuradas manualmente em cada portal.
- **Entrada (externo → Regem):** 99food (`POST /api/v1/integracoes/99food/webhook`, **público, sem assinatura** ⚠️, tenant por `app_shop_id` no body) e Cardápio Web (`.../cardapio-web/webhook`, valida `X-Webhook-Token` mas **cai para loja única** se não bater ⚠️). iFood e Anota Aí são **polling** (`*.poller.ts`), sem controller de entrada.
- **Bus interno (in-process, não assinável):** `@nestjs/event-emitter` (`app.module.ts:81`) — `ponto.marcado`, `estoque.baixado`, `producao.evento`, `kds.alerta.*` etc. Memória, processo único.
- **Tempo real (assinável com credencial):** **Socket.IO** `realtime.gateway.ts:34`. Handshake aceita `auth.token` (sync token de dispositivo) **ou** `auth.jwt` (JWT humano); salas escopadas `tenant:<id>`, `unidade:<id>`. Um sistema externo **pode** consumir eventos ao vivo **se receber um sync token/JWT** — canal privado (KDS/PDV), não feed público.
- **LISTEN/NOTIFY no backend NestJS: AUSENTE** (o uso de LISTEN/NOTIFY é do worker de impressão do edge, não deste backend).
- Saída per-integração: Regem **empurra status de pedido de volta** às plataformas via API delas (ex. 99food `refletirStatusExterno`), hardcoded por plataforma — não é webhook genérico.

**LACUNA/proposta mínima:** para o GoGeM ter atualizações ao vivo (ex. status de pedido, "sold out" de produto), o caminho barato é **conectar ao Socket.IO com o sync token do totem** e ouvir a sala `tenant:<id>`. Se for preciso push HTTP para o backend do GoGeM (SaaS), propor um **registro de webhook** (`order.registered`, `stock.low`, `cashclosing.done`) emitido a partir do bus interno — hoje inexistente. *(M/G)*

---

## 8. Mapa de modelos (tabelas relevantes)

| Tabela (`schema.ts:linha`) | Campos-chave p/ integração | Observações |
|---|---|---|
| `produto` (1138) | **`codigo` (PDV)**, `precoVenda`, `categoriaId`, `fichaId`, `controlaEstoque`, `disponivelCardapio/Balcao`, `pausadoEstoque`, campos fiscais (ncm, cfop, cst…) | de-para por `(tenant_id, codigo)`; preço decimal reais |
| `categoria_produto` (1120) | `id`, `nome`, `parentId`, `ordem` | é a tabela de categorias (não N:N); produto→1 categoria |
| `complemento_grupo` (1571) / `complemento_opcao` (1589) | grupo: `produtoId, tipo, min, max, obrigatorio`; opção: **`codigoPdv`**, `precoDelta`, `informativa` | opção sem `codigoPdv` = informativa (não baixa/soma) |
| `comanda` (1263) | `status('fechada')`, **`idempotencyKey`**, `senha`, `total`, `forma`, `taxaServicoPct` | o "cupom"; `comandaId` é o id do lançamento; **sem CPF** |
| `comanda_item` (1292) / `comanda_pagamento` | linha por produto (snapshot preço); pagamento por forma | — |
| `pedido_externo` (1868) | `canal`, `externalId`, `clientRef`, `status('novo'..)`, `statusPagamento`, `pago` | fila de pedidos externos (delivery/totem-como-canal) |
| `movimento_estoque` (~1783) | `tipo(entrada|saida|ajuste)`, `refTipo`, `refId`, `itemId`, `custoUnitario` | ledger; saldo = soma; idempotente por `idx_movimento_ref` |
| `ficha_tecnica` (1033) / `ficha_ingrediente` (1058) | `rendimento`; `itemId`\|`subFichaId`, `quantidade`, `fatorCorrecao` | produto→ficha→insumo (recursivo) |
| `item_estoque` | insumo real; saldo derivado do ledger | único nível com saldo consultável |
| `caixa_sessao` (872) / `lancamento_caixa` (851) | sessão: `terminalId`, `origem`, `*PorForma`; lançamento: `forma`, `sessaoId`, `comandaId` | fechamento cego por forma; externo entra sem sessão |
| `nota_fiscal` (1810) | `chave`, `qrcode`, `protocolo`, `serie`, `numero`, `xml`, `status`, `ambiente` | tudo p/ DANFE; transmissão real = stub |
| `pagamento_tef` (2053) | `status`, `nsu`, `autorizacao`, `bandeira`, `provedor` | separado do caixa; resolvido pelo agente de edge |
| `equipamento` (724, token unique 752) | `token` (sync), `tipo('servidor_local'|'pdv'|…)`, `segredoHash`, `unidadeId`, `ativo` | base da auth de dispositivo (`X-Sync-Token`) |
| `cardapio_config` | `token` (12 hex), `ativo` | menu público `/publico/cardapio/:token` |

---

## 9. Plano de mudanças mínimas no Regem

> LACUNAS convertidas em tarefas. **Prioridade absoluta do piloto = L-VEN-1** (venda de totem paga por `codigo_pdv`). O restante é encadeável depois.

| # | Tarefa | Arquivos a tocar | Tamanho | Bloqueia piloto? |
|---|---|---|---|---|
| **L-VEN-1** | **Endpoint de venda de totem paga.** `POST /api/v1/vendas/externa-pdv` (`SyncTokenGuard`). Body: `{ idempotencyKey, cpf?, itens:[{codigoPdv, quantidade, complementos?[], observacao?}], pagamentos:[{forma, valor, nsu?, autorizacao?}], taxaServicoPct?, origemTerminalId }`. Resolve produto por `(tenant, codigoPdv)` (reusa `porCodigo`), materializa via `venderExterno`, marca `pago:true`, dispara estoque + fiscal imediatos. Retorna `{ comandaId, senha, total, nfce? }`. | `modules/vendas/vendas.service.ts` (novo `venderTotem` sobre `venderExterno`), `modules/vendas/vendas.controller.ts` (ou novo `vendas-externa.controller.ts`), novo `dto/venda-totem.dto.ts`, `modules/delivery/adapters.ts` (reuso do de-para por código) | **M** | **SIM** |
| **L-VEN-CPF** | Adicionar **`cpf`** opcional ao caminho de venda (coluna em `comanda` + repasse à nota fiscal). | `db/schema.ts` (`comanda.cpf`), migration `NNN_comanda_cpf.sql`, `vendas.service.ts`, `fiscal.service.ts` (destinatário) | **P** | SIM (se totem emite NFC-e com CPF) |
| **L-CAT-2** | **Leitura de catálogo por dispositivo.** Aceitar `X-Sync-Token` em `GET /produtos` (+ `/:id`, `/categorias`) ou criar `GET /api/v1/sync/catalogo` que devolve produtos **com `codigo`** e opções **com `codigoPdv`** para o import inicial do GoGeM. | `modules/produto/produto.controller.ts` (guard alternativo) **ou** `modules/sync/*` (novo endpoint), `sync-token.guard.ts` | **M** | SIM (import inicial) |
| **L-EST-1** | **Disponibilidade por produto.** `GET /api/v1/produtos/:id/disponibilidade` (ou lote) devolvendo `esgotado`/`disponivel` reusando `computeEsgotados`. | `modules/produto/produto.controller.ts` + `produto.service.ts` (expor `computeEsgotados`), ou reuso do campo `esgotado` do menu | **P** | Não (menu público já traz `esgotado`) |
| **L-CX-1** | **Totem no fechamento de caixa.** Decisão (a) parear totem como terminal `pdv` (zero código) **ou** (b) adicionar dimensão `origem/canal` em `lancamento_caixa` para discriminar totem no fechamento. | (b): `db/schema.ts` (`lancamento_caixa.canal`), migration, `financeiro.service.ts` (`fecharSessao` agrupa), `vendas.service.ts` | P (a) / M (b) | Não (definir na config do piloto) |
| **L-AUTH-1** | **Auth M2M própria (pós-piloto).** Client-credentials com escopos (`catalog:read`, `sale:write`) para o GoGeM como app terceiro, em vez de reusar sync token de dispositivo. | novo `modules/oauth/*` ou guard de API-key, `auth/*` | **G** | Não (piloto usa `X-Sync-Token`) |
| **L-EVT-1** | **Webhooks de saída (pós-piloto).** Registro de webhook + emissão de `order.registered`/`stock.low`/`cashclosing.done` a partir do event-emitter interno. Alternativa barata p/ piloto: GoGeM assina o **Socket.IO** com sync token. | `modules/realtime/*`, novo `modules/webhooks/*`, `app.module.ts` | **M/G** | Não |
| **L-FIS-1** | **Transmissão real SEFAZ** (`SefazDireto`): cert A1, XML-DSig, SOAP, por UF, contingência. | `modules/fiscal/transmitter.ts`, `nfce-xml.builder.ts`, `fiscal.service.ts` | **G** | Não (totem em "modo sem fiscal" ou "fiscal no integrado" no piloto) |
| **L-SEC-1** | Endurecer webhooks de entrada: assinatura no 99food; não cair para loja única no Cardápio Web sem token. | `modules/integracoes/food99/*`, `.../cardapio-web/*` | **P** | Não |

**Encadeamento imediato (conforme o plano GoGeM):**
1. Criar o monorepo GoGeM com o `CLAUDE.md`; copiar este arquivo para `integrations/regem/ENDPOINTS.md`.
2. Na S1, desenhar `products.external_refs[] = {sistema:'regem', codigo_pdv}` sobre o `produto.codigo` mapeado aqui (chave `(tenant, codigo)`).
3. Implementar **L-VEN-1** primeiro (é a única indispensável ao piloto). Para o import, **L-CAT-2**.

---

### Anexo — legenda de confiança
Todos os endpoints e campos acima foram confirmados abrindo o handler/serviço/DTO/schema reais no commit `65a98de` (método, path e campos conferidos). Payloads foram copiados dos DTOs/serializers; nenhum foi inventado. Onde a capacidade não existe no código, está explícito como `LACUNA`/`AUSENTE`.
