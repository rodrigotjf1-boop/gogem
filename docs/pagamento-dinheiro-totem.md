# Pagamento em dinheiro no totem + reporte de falha — GoGeM ↔ Regem

> Estado: **lado GoGeM implementado** (PR #130). O totem ganha a forma **Dinheiro**
> (pago no caixa) e passa a informar o Regem em **dois momentos distintos**, cada um
> num endpoint próprio. O lado Regem (endpoints receptores) é do usuário.

## Roteamento (o que o GoGeM envia)

O totem sempre fala com o **backend GoGeM** (`POST /vendas`, device-token). O backend
decide o destino no Regem conforme o caso:

| Momento | Endpoint no Regem (X-Sync-Token) | Efeito no Regem |
|---|---|---|
| **Dinheiro** (cliente escolheu) | `POST /delivery/totem-dinheiro` | Retirada **"Totem GoGeM" a receber**, cobrada no balcão (finaliza lá). **Sem caixa/estoque até pagar.** |
| **Falha** no pagamento (erro/recusa/timeout/cancelamento) | `POST /vendas/externa-pdv/falha` | Cupom **"falha no pagamento"** + motivo. Sem caixa/estoque. |
| **Cartão/PIX aprovado** | `POST /vendas/externa-pdv` (já existia) | Venda fechada normal (caixa/estoque/KDS). |

Os dois são **idempotentes** por `idempotencyKey`. O dinheiro que não chegou ao Regem fica na fila do totem, que
reenvia; a falha é só um aviso (se não chegar, nada quebra).

### Dinheiro → `POST /delivery/totem-dinheiro`
```jsonc
{
  "idempotencyKey": "<uuid do totem>",
  "itens": [ { "codigoPdv": "...", "quantidade": 1 } ],
  "cliente": "Fulano",         // opcional
  "senhaPlataforma": "123",    // opcional (nº do pedido no totem)
  "totalCentavos": 3390,       // opcional (o Regem recalcula pelo preço do servidor)
  "consumo": "local",          // comer aqui ("local") ou "viagem": MESA/VIAGEM na comanda da cozinha
  "cpf": "00000000000"         // opcional: o que o cliente digitou no totem; a nota sai no caixa, e é daqui que ela o lê
}
```
Auth = `X-Sync-Token` (o mesmo do `/delivery/ingest`). Resposta: a senha é a do `displayId` do pedido (repetir o mesmo
pedido dá sempre a mesma) com a letra da série em `senhaPrefixo` — o cliente lê **"T-5"**. Sem resposta do Regem, o totem
usa a **senha local** e diz que ela é provisória.

### Falha → `POST /vendas/externa-pdv/falha`
```jsonc
{
  "idempotencyKey": "<uuid do totem>",
  "itens": [ { "codigoPdv": "...", "quantidade": 1 } ],
  "formaTentada": "credito",
  "totalCentavos": 3390,
  "senhaPlataforma": "123",
  "motivo": "Pagamento não aprovado. Tente outra forma."
}
```
Reporta **erros E cancelamentos** (o `motivo` distingue).

## Lado GoGeM (implementado — PR #130)

**Totem (Flutter):**
- `FormaPagamento.dinheiro` + botão **Dinheiro** (telas padrão + GoGen) — finaliza **sem cobrar**.
- Cupom do cliente: **"PAGUE NO CAIXA PARA SER PRODUZIDO"** em duas tarjas pretas, de um lado ao outro do papel
  (`recibo.dart`; em duas linhas porque a frase não cabe numa só em letra grande).
- Confirmação: **contador de 40s** (auto-retorno) + a mesma frase, **"PAGUE NO CAIXA PARA SER PRODUZIDO"**, nas sete
  telas de sucesso.
- `reportarFalha` best-effort no `_falhaPagamento` (erro/cancelamento).

**Backend (NestJS):**
- `VendasService.registrarVendaTotem`: se `forma == 'dinheiro'` → `relayDinheiro` → `RegemSalesClient.lancarTotemDinheiro` (`/delivery/totem-dinheiro`, best-effort). Senão, `/vendas/externa-pdv`.
- `POST /vendas/falha` → `registrarFalhaTotem` → `RegemSalesClient.relatarFalha` (`/vendas/externa-pdv/falha`).
- `Pedido` (espelho) fica `enviado` no sucesso / `falha` + `erro` na falha do relay.

## Lado Regem (usuário)

- `POST /delivery/totem-dinheiro` → cria a retirada "Totem GoGeM" a receber; cobra/finaliza no balcão.
- `POST /vendas/externa-pdv/falha` → lista o cupom "falha no pagamento" + motivo.

## Cancelamentos (Regem → GoGeM)

Regra: **o cancelamento de um pedido já criado nasce no Regem** (dono de estoque/perda/caixa); o GoGeM **espelha** e o
totem nunca origina. O Regem avisa pelo aviso assinado `pedido.cancelado` (ou `POST /sync/regem/pedido-cancelado`), o
GoGeM cancela o pedido e devolve o pagamento de cartão ou PIX — acompanhado até voltar
(`pagamento-conferido-ate-o-fim.md`).

## Decisões

- **Dinheiro = retirada "a receber"** (NÃO venda fechada) → financeiro correto: só entra no caixa quando pago no balcão.
- **Dinheiro:** se o Regem não responde, o GoGeM devolve o erro e a fila do totem reenvia até ele receber (ERR-015); o
  cliente já saiu com o cupom. **Falha:** best-effort (o cliente já viu o erro na tela).
- Idempotência dupla `(tenantId, idempotencyKey)` local + dedupe no Regem.
- Vale nos **dois modelos** (nuvem hoje, edge amanhã) — mesmos contratos.
