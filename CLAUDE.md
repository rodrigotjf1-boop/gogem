# CLAUDE.md — Monorepo GoGeM (autoatendimento · by DMS)

## O que é este projeto
Plataforma white-label de autoatendimento para food service: app de totem (Android ARM 32/64 + Windows) em modo quiosque, retaguarda multi-tenant com catálogo/relatórios/frota, API pública com webhooks, TEF (SiTef prioridade 1), PIX, fiscal (NFC-e/SAT) e integração nativa com o Regem. Roadmap completo em `docs/roadmap-execucao-gogem.md`.

## Estrutura
```
apps/kiosk    — Flutter (Android armeabi-v7a/arm64 + Windows). UI do totem, kiosk mode, ESC/POS, TEF.
apps/api      — NestJS + TypeScript + Prisma (PostgreSQL). REST + WebSocket + OpenAPI. Multi-tenant.
apps/admin    — React + Vite + Tailwind + shadcn/ui. Retaguarda (cardápio, relatórios, frota).
packages/contracts — DTOs/tipos compartilhados; OpenAPI é a fonte da verdade.
packages/escpos    — driver de impressão (ESC/POS, ASB, near-end) em Dart.
packages/payment   — contrato PaymentProvider + adaptadores (sitef/, paygo/, pix/).
integrations/regem — cliente da API do Regem + ENDPOINTS.md (contrato mapeado do código real).
infra/             — templates EasyPanel/Docker, CI GitHub Actions, scripts de deploy.
docs/              — roadmap, runbooks, manual de provisionamento do totem.
```

## Comandos
```bash
pnpm i                  # raiz (workspaces)
pnpm -F api dev         # API local (precisa de .env; docker compose up db redis minio)
pnpm -F admin dev
pnpm -F api test        # vitest
cd apps/kiosk && flutter run   # totem (dispositivo/emulador)
pnpm lint && pnpm typecheck    # obrigatórios antes de commit
```

## Convenções inegociáveis
1. **Idempotência primeiro**: todo pedido/pagamento nasce com UUID gerado no totem; endpoints de escrita aceitam `Idempotency-Key` e reenvio jamais duplica venda.
2. **Multi-tenant por `tenant_id`** em todas as tabelas de negócio + escopo automático no Prisma middleware. Nunca query sem tenant.
3. **Catálogo versionado**: alterações vão para rascunho; publicar gera `menu_versions`; o totem sincroniza por versão (delta).
4. **De-para PDV**: produtos carregam `external_refs[] {sistema, codigo_pdv, loja, regem_id?}`. As chamadas ao Regem (venda, pausa) SEMPRE referenciam `codigo_pdv`, nunca id interno. O `regem_id` (id do produto no Regem, que o catálogo manda) só mantém o vínculo: o produto casa por ele e, se o Regem trocar o código, o `codigo_pdv` acompanha (ERR-035). Código é chave mutável — nunca a única chave de um vínculo.
5. **Impressora**: nunca iniciar pagamento sem `DLE EOT` OK; ASB ligado sempre; papel/tampa mudam estado do totem e geram evento de telemetria.
6. **TEF**: nenhuma confirmação sem cupom persistido; resolução de pendências no boot é obrigatória e testada (teste "tomada arrancada").
7. **Offline-first no totem**: SQLite é a verdade local; fila de sync com backoff; app funciona sem rede exceto TEF.
8. **Segurança**: nada de segredos no repo; tokens por dispositivo (pareamento por código); logs sem dados de cartão (PCI fica na integradora). O CI confere a cada envio os segredos nos commits novos (gitleaks) e os próprios workflows (zizmor); as ações vêm presas pelo commit, o token só lê, nenhum checkout guarda a credencial e o `pubspec.lock` é exigido como o `pnpm-lock.yaml`. O Dependabot (`.github/dependabot.yml`) propõe às segundas, em grupo, as versões menores publicadas há 3 dias ou mais; a principal não vem (plano próprio), nem o totem, e das imagens Docker vem só o digest novo da mesma versão. O pnpm é um só, o do `packageManager` do `package.json` da raiz (9.15.9): o CI e o Dependabot o leem dali, e as imagens preparam o mesmo — com outro pnpm, o lock perde as `pnpm.overrides`, e o `--frozen-lockfile` do CI recusa. O primeiro passo de cada job, em todos os workflows, é o harden-runner (anota as conexões, não barra); nos jobs que instalam do npm (`js` e `admin`), as peças vêm pelo Secure Registry dele (versão publicada há menos de 3 dias e peça conhecida como comprometida não chegam, e o `pnpm install` para), e o `setup-node` vai sem o cache do pnpm. Script de instalação de dependência só roda o liberado em `pnpm.onlyBuiltDependencies` do `package.json` da raiz (hoje o `@prisma/client` e o `@prisma/engines`; vale no CI, nas imagens e no PC com o pnpm 9.15.9); as peças revisadas e negadas ficam em `pnpm.ignoredBuiltDependencies`. O job `js` roda `scripts/conferir-pecas-com-script.mjs` depois do install: peça nova com script e sem decisão, ou peça de git ou de endereço solto no lock, PARA o CI — ler o que o script faz e pôr o nome numa das duas listas.
9. **API pública**: toda rota nova nasce documentada no OpenAPI de `packages/contracts`; breaking change = nova versão `/v2`.
10. PRs pequenos, com teste, descrição em PT-BR e checklist de aceite do sprint correspondente.

## Contexto de negócio que você deve lembrar
- Diferencial nº 1: gestão de papel (o concorrente Gototem trava pedido pós-pagamento quando o papel acaba — nós nunca).
- TEF confirmado do mercado-alvo: **SiTef/CliSiTef (Software Express-Fiserv)**; pinpad Gertec PPC 930 USB; impressora Epson TM-T88VII.
- Hardware legado alvo: Tinker Board S (Android 11, ARM 32-bit, 2GB) — performance importa; compilar armeabi-v7a.
- Kiosk mode: launcher próprio + watchdog (legado rooteado) / Device Owner (hardware novo); Windows: Shell Launcher.
- Infra: VPS Ubuntu com EasyPanel (staging/prod separados) + n8n para alertas WhatsApp.
- Nomes da família DMS: Regem (gestão) · Farol · GoGeM (este produto).

## Integração com o Regem
O contrato de integração (auth de serviço, catálogo por `codigo_pdv`, lançamento de venda, estoque, fechamento, fiscal, idempotência e eventos) está mapeado do código real do Regem em `integrations/regem/ENDPOINTS.md`. Pontos-chave já levantados:
- **Código PDV = `produto.codigo`** no Regem (chave `(tenant_id, codigo)`). É o alvo do de-para `external_refs`.
- **Auth de serviço**: o Regem não tem `client_credentials`; o encaixe é o token de dispositivo (`X-Sync-Token`). Evoluir para client-credentials na API pública (S12).
- **Lançamento de venda paga por `codigo_pdv`** é a lacuna #1 do piloto (L-VEN-1) — endpoint novo no Regem, adaptador fino sobre o fluxo externo existente.

## Kiosk (Flutter) — pré-voo obrigatório antes de qualquer PR
Código do kiosk/escpos gerado sem SDK no ambiente é **pré-validado só por análise estática**; o gate executável é `apps/kiosk/PRE-VOO.md`, rodado onde há SDK (máquina local / Claude Code / CI):
```bash
cd packages/escpos && dart pub get && dart analyze && dart test
cd apps/kiosk && flutter pub get && flutter analyze --fatal-infos && flutter test
```
Regras aprendidas (inegociáveis):
1. **Cor:** nunca `withOpacity` (deprecado no stable novo) nem `withValues` (inexistente em stables antigos) — usar `withAlpha(...)` p/ alfa dinâmico e `Color(0xAARRGGBB)` const p/ alfa fixo.
2. **`pumpAndSettle` PROIBIDO** em teste com `AnimationController.repeat`/spinner na árvore — usar `tester.pump(Duration(...))` em passos fixos.
3. **Viewport do harness = 800×600:** taps por coordenada dentro disso; preferir `tester.tap(find...)` a `tapAt`.
4. Warning novo do analyze = corrigir antes do PR, nunca suprimir.

## O que NÃO fazer
- Não usar bibliotecas de UI pesadas no kiosk (2GB RAM); nada de WebView para o fluxo principal.
- Não acoplar o app a uma integradora TEF: tudo via `packages/payment` (contrato `PaymentProvider`).
- Não criar migrações destrutivas sem plano de rollback.
- Não commitar assets binários grandes fora de `docs/` (usar MinIO/CDN).
