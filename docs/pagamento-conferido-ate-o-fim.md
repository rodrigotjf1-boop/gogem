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
{ "confere": true, "totalCentavos": 700, "pausados": [] }                    // pausados: aviso, não recusa (abaixo)
{ "confere": false, "code": "TOTAL_DIFERENTE_DO_COBRADO", "message": "…" }   // ou CODIGO_NAO_ENCONTRADO, NOTA_FISCAL_NAO_SAIRIA
```

| O que o Regem responde | O totem |
|---|---|
| `confere: true` | cobra, a não ser que um item tenha acabado (abaixo) |
| `confere: false` | **não cobra**: explica ao cliente, busca o cardápio novo e volta à escolha |
| `confere: false` com `NOTA_FISCAL_NAO_SAIRIA` (certificado vencido, cadastro fiscal incompleto) | **não cobra** cartão nem PIX: sem o cupom, a venda paga seria desfeita e estornada. O pedido para pagar no caixa segue, e a DMS é avisada |
| 503 dito por ele mesmo; credencial recusada (401); limite de chamadas; sem um token do DMS ID que dure até a venda | **não cobra**: "espere um minuto e tente de novo" |
| nada, ou outro 5xx (com o Regem fora do ar, respondem por ele o proxy, 502 a 504, e a Cloudflare, 520 a 530), e o `/health` dele também não responde | **não cobra**: idem |
| 404 (Regem sem a rota), 400, 403, resposta estranha, ou só a conferência falhou e o `/health` responde | cobra: não se sabe, e a conferência sozinha nunca para a loja |

**O totem nunca fica sem resposta.** Ele espera 15 s e, sem ela, cobra. Por isso o GoGeM responde em até 10 s, mesmo com o
DMS ID ou o Regem se arrastando: "não cobre, tente de novo".

**O item que acabou enquanto o cliente montava o pedido.** O totem relê o que está à venda de minuto em minuto; nesse
meio-tempo ele ainda mostra o que a loja acabou de tirar. A conferência barra em dois casos, e o totem então atualiza o
cardápio e tira o item do pedido:

- o cardápio do GoGeM já diz que saiu (produto, categoria ou adicional);
- o Regem diz que saiu (`pausados`: acabou no estoque, pausado para o totem, fora do cardápio, opção esgotada) **e** o
  cardápio do GoGeM, buscado na hora, confirma. Sem a confirmação a venda segue: o totem não teria como tirar o item, e o
  cliente ficaria sem saída.

Na loja que decide a venda pelo painel do GoGeM ("Disponibilidade segue o Regem" desligado), `pausados` não conta. Falha ao
ler o cardápio nunca impede a venda.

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

`estornoStatus`: `pedir` → `pedido` → `feito`, ou `negado`. Sem resposta do Mercado Pago, o pedido se repete com a mesma
chave: não volta em dobro. Depois de uma **recusa**, a tentativa seguinte leva outra chave, e quem resolve depende de onde
o cancelamento nasceu:

| Quem pediu | O Mercado Pago recusou |
|---|---|
| a rotina (pagou depois de o totem desistir) e o cancelamento feito **no Regem** | a rotina tenta em 30 min, 2 h, 6 h, 12 h e 24 h; depois fica com uma pessoa, com o aviso `:devolver` |
| o totem, e a venda desfeita por falta de nota | o balcão devolve na hora; a rotina não tenta mais |
| o painel do GoGeM (loja sem Regem) | o balcão devolve; "Cancelar" outra vez pede de novo |

Quem devolve é um só. O Regem reenvia o aviso do cancelamento por dias, e o totem repete o pedido cuja resposta se perdeu:
com o caso já nas mãos de uma pessoa, os dois só ouvem isso, e nada é pedido ao Mercado Pago. Se fosse, devolveria também o
que o balcão já devolveu.

## 4. Onde a loja e a DMS veem

- **Relatórios** (painel do GoGeM): o pedido cancelado diz se o dinheiro voltou, está em andamento ou foi recusado.
- **Cupons** (Regem): um aviso de falha por assunto, com a chave `<pedido>:devolvido`, `:conferir`, `:recusado` ou
  `:devolver`. Não é venda, não mexe no caixa nem no estoque. Sai da rotina e do estorno que o **totem** pede: `:devolvido`
  quando o Regem recusou a venda (ela não existe lá; a que existe aparece nele, cancelada), e `:devolver` sempre que o
  Mercado Pago recusa.
- **Console da distribuição**: os avisos de erro dos totens.

## 5. Ajuste

`PAGAMENTO_CONFERENCIA_SEG` (padrão 15): de quantos em quantos segundos a rotina passa. `0` desliga — e aí o cliente que
paga depois volta a ficar sem o pedido e sem o dinheiro.

## 6. Limites conhecidos

- Totem ligado ao servidor da loja: o cancelamento do PIX só passa quando o Regem repassar a rota nova. Sem ela, o QR vale
  até vencer; o pagamento que aparecer é devolvido.
- A cobrança que já está na tela da maquininha só se cancela nela (regra do Mercado Pago para esta integração).
