/**
 * O totem pergunta "já pagou?" a cada 2 ou 3 s, e todos os totens da loja saem pelo mesmo endereço. No
 * limite geral (120 por minuto), quatro vendas no cartão ao mesmo tempo bloqueavam a consulta por um
 * minuto — com o cliente já pago e o totem sem saber.
 */
export const LIMITE_DA_CONSULTA = { default: { limit: 600, ttl: 60_000 } };
