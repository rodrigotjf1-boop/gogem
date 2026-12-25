# O pagamento do totem, conferido até o fim

> Desde 25/12/2026 (API) e o APK 0.6.13+44. Nasceu de dois casos reais: o cliente que pagou e o Regem recusou a venda
> depois, e o estorno "solicitado" que ninguém sabia dizer se voltou.

Duas regras valem para tudo o que está aqui:

- **Só se cobra a venda que o Regem aceitaria agora.**
- **Todo pagamento tem um destino conhecido**: virou venda, ninguém pagou, voltou ao cliente ou está com uma pessoa.

## 1. Antes de cobrar

O totem pergunta `POST /vendas/conferir` (`{ itens, totalCentavos, taxaServicoPct? }`) e o GoGeM repassa ao Regem:

```jsonc
// POST /vendas/externa-pdv/conferir — a mesma credencial e a mesma conta da venda; não grava nada
{ "itens": [ { "codigoPdv": "10", "quantidade": 1 } ], "totalCentavos": 700 }

// resposta: sempre 200 quando deu para conferir
{ "confere": true, "totalCentavos": 700 }
{ "confere": false, "code": "TOTAL_DIFERENTE_DO_COBRADO", "message": "…" }   // ou CODIGO_NAO_ENCONTRADO
```

| O que o Regem responde | O totem |
|---|---|
| `confere: true` | cobra |
| `confere: false` | **não cobra**: explica ao cliente, busca o cardápio novo e volta à escolha |
| nada (rede, ou 502/503/504) e o `/health` dele também não responde; ou credencial recusada (401); ou limite de chamadas | **não cobra**: "espere um minuto e tente de novo" |
| 404 (Regem sem a rota), 400, 403, 500, resposta estranha, ou só a conferência lenta | cobra: não se sabe, e a conferência sozinha nunca para a loja |

A loja sem a integração com o Regem segue como sempre. O preço que muda **entre** a conferência e o fim do pagamento
(1 a 3 minutos) ainda é recusado na venda, e o valor volta.

## 2. Enquanto cobra e depois

Cada cobrança (cartão na maquininha ou PIX) abre uma linha em `pagamento_conferencias`. A rotina (`ConferenciaService`, a
cada 15 s) consulta o Mercado Pago até saber o desfecho:

| `desfecho` | Quer dizer |
|---|---|
| `vendido` | virou venda no Regem |
| `sem_cobranca` | o Mercado Pago confirmou que ninguém pagou |
| `estornado` | o dinheiro voltou, confirmado pelo Mercado Pago |
| `com_a_loja` | totem ligado ao servidor da loja: a venda mora lá |
| `manual` | ficou com uma pessoa, com aviso |

Quem pagou **depois** de o totem desistir recebe o valor de volta sozinho. Só uma de duas frases pode ser dita sobre a
mesma cobrança, e quem chega depois perde: "aprovado" ao totem (a venda é dele e tem de chegar) ou "o totem desistiu" (o
pagamento que aparecer é devolvido). A rotina **nunca** devolve uma venda que existe ou que o totem ainda pode estar
mandando: aí ela avisa e espera.

Desistir também cancela: `POST /pagamentos/pix/:id/cancelar` e `POST /pagamentos/point/:id/cancelar`. A maquininha só
aceita o cancelamento enquanto a cobrança não apareceu na tela dela; depois, cancela-se nela.

## 3. Estorno: "pedido" não é "voltou"

`estornoStatus`: `pedir` → `pedido` → `feito`, ou `negado`. Recusa do Mercado Pago é tentada de novo em 30 min, 2 h, 6 h,
12 h e 24 h; depois fica com uma pessoa. O mesmo pagamento usa sempre a mesma chave de estorno: não volta em dobro.

## 4. Onde a loja e a DMS veem

- **Relatórios** (painel do GoGeM): o pedido cancelado diz se o dinheiro voltou, está em andamento ou foi recusado.
- **Cupons** (Regem): um aviso de falha por assunto, com a chave `<pedido>:devolvido`, `:conferir`, `:recusado` ou
  `:devolver`. Não é venda, não mexe no caixa nem no estoque.
- **Console da distribuição**: os avisos de erro dos totens.

## 5. Ajuste

`PAGAMENTO_CONFERENCIA_SEG` (padrão 15): de quantos em quantos segundos a rotina passa. `0` desliga — e aí o cliente que
paga depois volta a ficar sem o pedido e sem o dinheiro.

## 6. Limites conhecidos

- Totem ligado ao servidor da loja: o cancelamento do PIX só passa quando o Regem repassar a rota nova. Sem ela, o QR vale
  até vencer; o pagamento que aparecer é devolvido.
- A cobrança que já está na tela da maquininha só se cancela nela (regra do Mercado Pago para esta integração).
