import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VendasService } from '../src/vendas/vendas.service';
import type { DeviceCtxInfo } from '../src/vendas/vendas.service';
import {
  ConferirVendaDto,
  VendaTotemDto,
} from '../src/vendas/dto/venda-totem.dto';
import {
  RegemRecusouError,
  type RegemSalesClient,
} from '../src/integracoes/regem/regem-sales.client';
import type { CatalogoPublicacaoService } from '../src/catalogo/catalogo-publicacao.service';
import type { RegemInboundService } from '../src/integracoes/regem/regem-inbound.service';
import type { CancelamentoService } from '../src/pagamentos/cancelamento.service';
import type { ConferenciaRegistro } from '../src/pagamentos/conferencia-registro.service';
import type { PrismaService } from '../src/prisma/prisma.service';

const CTX: DeviceCtxInfo = {
  tenantId: 't-1',
  deviceId: 'dev-1',
  unidadeId: 'u-1',
};

function dto(overrides: Partial<VendaTotemDto> = {}): VendaTotemDto {
  return {
    idempotencyKey: 'idem-1',
    itens: [{ codigoPdv: 'PROD-1', quantidade: 2 }],
    pagamentos: [
      { forma: 'cartao', valor: 5980, nsu: '123', autorizacao: 'A9' },
    ],
    senhaLocal: 42,
    ...overrides,
  } as VendaTotemDto;
}

/** Monta o serviço com Prisma e RegemSalesClient 100% mockados (sem DB/rede). */
function makeService() {
  const prisma = {
    pedido: {
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      // Reabrir e gravar a falha são condicionais (`count` diz se valeu).
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    // Correção da forma real do cartão consulta o PointPayment; sem cobrança
    // (null) mantém a forma que o totem mandou — não altera os casos abaixo.
    pointPayment: { findFirst: vi.fn().mockResolvedValue(null) },
  };
  const regem = {
    lancarVendaExterna: vi.fn(),
    lancarTotemDinheiro: vi.fn(),
    relatarFalha: vi.fn(),
    conferirVenda: vi.fn().mockResolvedValue({ situacao: 'nao_se_sabe' }),
  };
  const cancelamento = {
    estornarPorOrder: vi.fn().mockResolvedValue({
      pedidoId: 'p-1',
      estorno: {
        feito: true,
        meio: 'debito',
        valorCentavos: 5980,
        refundId: 'R1',
        mensagem: 'Estorno solicitado ao Mercado Pago.',
      },
    }),
  };
  const conferencia = {
    vendida: vi.fn().mockResolvedValue(undefined),
    desistir: vi.fn().mockResolvedValue(true),
    alertar: vi.fn().mockResolvedValue(undefined),
  };
  const inbound = {
    atualizarCardapio: vi.fn().mockResolvedValue({ alterados: 1 }),
    disponibilidadeSegueRegem: vi.fn().mockResolvedValue(true),
  };
  // Tudo à venda no cardápio do GoGeM.
  const catalogo = { foraDaVenda: vi.fn().mockResolvedValue([]) };
  const service = new VendasService(
    prisma as unknown as PrismaService,
    regem as unknown as RegemSalesClient,
    cancelamento as unknown as CancelamentoService,
    conferencia as unknown as ConferenciaRegistro,
    inbound as unknown as RegemInboundService,
    catalogo as unknown as CatalogoPublicacaoService,
  );
  return {
    service,
    prisma,
    regem,
    cancelamento,
    conferencia,
    inbound,
    catalogo,
  };
}

/** Junta os args de TODAS as escritas Prisma para inspeção de tenantId. */
function todasEscritas(prisma: {
  pedido: {
    create: { mock: { calls: unknown[] } };
    update: { mock: { calls: unknown[] } };
    updateMany: { mock: { calls: unknown[] } };
  };
}): string {
  return JSON.stringify([
    ...prisma.pedido.create.mock.calls,
    ...prisma.pedido.update.mock.calls,
    ...prisma.pedido.updateMany.mock.calls,
  ]);
}

describe('VendasService.registrarVendaTotem — idempotência local', () => {
  beforeEach(() => vi.clearAllMocks());

  it('Pedido já ENVIADO → devolve o guardado e NÃO chama o Regem', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue({
      id: 'p-1',
      status: 'enviado',
      regemComandaId: 'cmd-9',
      regemSenha: 7,
      regemResposta: null,
    });

    const res = await service.registrarVendaTotem(CTX, dto());

    expect(res).toEqual({
      comandaId: 'cmd-9',
      senha: 7,
      total: null,
      nfce: null,
      idempotente: true,
    });
    expect(regem.lancarVendaExterna).not.toHaveBeenCalled();
    expect(prisma.pedido.create).not.toHaveBeenCalled();
    expect(prisma.pedido.update).not.toHaveBeenCalled();
  });

  // ERR-019 — o reenvio é justamente o caso em que a 1ª resposta se perdeu: tem de trazer
  // a nota de volta, senão o cliente sai sem o DANFE de uma NFC-e emitida.
  it('reenvio de venda ENVIADA devolve a MESMA resposta da 1ª vez — com a NFC-e', async () => {
    const { service, prisma, regem } = makeService();
    const primeira = {
      comandaId: 'cmd-9',
      senha: 7,
      total: 59.8,
      nfce: { status: 'autorizada', chave: '3326', danfe: 'DANFE NFC-e' },
    };
    prisma.pedido.findFirst.mockResolvedValue({
      id: 'p-1',
      status: 'enviado',
      regemComandaId: 'cmd-9',
      regemSenha: 7,
      regemResposta: primeira,
    });

    const res = await service.registrarVendaTotem(CTX, dto());

    expect(res).toEqual({ ...primeira, idempotente: true });
    expect(regem.lancarVendaExterna).not.toHaveBeenCalled();
  });

  it('pedido CANCELADO não reabre: devolve o resultado guardado, marcado cancelado', async () => {
    const { service, prisma, regem } = makeService();
    const naoEmitida = {
      status: 'nao_emitida',
      danfe: null,
      erro: { etapa: 'rejeitada', codigo: '778', motivo: 'NCM', repete: true },
    };
    prisma.pedido.findFirst.mockResolvedValue({
      id: 'p-1',
      status: 'cancelado',
      regemComandaId: 'cmd-9',
      regemSenha: 7,
      regemResposta: { comandaId: 'cmd-9', senha: 7, nfce: naoEmitida },
    });

    const res = await service.registrarVendaTotem(CTX, dto());

    expect(res).toMatchObject({
      cancelado: true,
      idempotente: true,
      nfce: naoEmitida,
    });
    // Reenviar ao Regem ressuscitaria no faturamento uma venda desfeita.
    expect(regem.lancarVendaExterna).not.toHaveBeenCalled();
    expect(prisma.pedido.update).not.toHaveBeenCalled();
  });

  // Era 409 — que o totem lê como "já foi processado": imprimia a senha de um pedido que não existe.
  it('pedido CANCELADO sem resposta do Regem → 200 com cancelado=true (o totem diz que não se concluiu)', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue({
      id: 'p-1',
      status: 'cancelado',
      regemComandaId: null,
      regemSenha: null,
      regemResposta: null,
    });

    expect(await service.registrarVendaTotem(CTX, dto())).toEqual({
      comandaId: '',
      senha: null,
      total: null,
      nfce: null,
      idempotente: true,
      cancelado: true,
    });
    expect(regem.lancarVendaExterna).not.toHaveBeenCalled();
  });

  // O dinheiro voltou entre a leitura do pedido e a reabertura: vendê-lo daria a comida E o valor.
  it('a conferência devolveu o dinheiro no meio → não reabre nem vende', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst
      .mockResolvedValueOnce({ id: 'p-1', status: 'falha' })
      .mockResolvedValueOnce({
        id: 'p-1',
        status: 'cancelado',
        regemComandaId: null,
        regemSenha: null,
        regemResposta: null,
      });
    prisma.pedido.updateMany.mockResolvedValue({ count: 0 });

    const res = await service.registrarVendaTotem(CTX, dto());

    expect(prisma.pedido.updateMany.mock.calls[0][0].where).toEqual({
      id: 'p-1',
      status: { in: ['falha', 'pendente'] },
    });
    expect(res).toMatchObject({ cancelado: true });
    expect(regem.lancarVendaExterna).not.toHaveBeenCalled();
  });
});

// 24/12/2026 — a senha do totem tem série própria no Regem (T), que recomeça todo dia: o NÚMERO dela
// se repete com o do balcão. Sem a letra, dois clientes esperavam pela mesma "5".
describe('a senha que o cliente leva tem a letra da série', () => {
  beforeEach(() => vi.clearAllMocks());

  it('venda paga: "T-5"', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 5,
      senhaPrefixo: 'T',
    });
    const res = await service.registrarVendaTotem(CTX, dto());
    expect(res.senha).toBe('T-5');
    // No banco fica o número (a coluna é inteira) e a resposta inteira, com a série.
    const gravado = prisma.pedido.update.mock.calls.at(-1)?.[0].data;
    expect(gravado.regemSenha).toBe(5);
    expect(gravado.regemResposta.senhaPrefixo).toBe('T');
  });

  it('pedido em dinheiro: "T-6"', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    regem.lancarTotemDinheiro.mockResolvedValue({
      comandaId: 'r-1',
      senha: 6,
      senhaPrefixo: 'T',
    });
    const res = await service.registrarVendaTotem(
      CTX,
      dto({ pagamentos: [{ forma: 'dinheiro', valor: 3390 }] }),
    );
    expect(res.senha).toBe('T-6');
  });

  it('reenvio devolve a MESMA senha, com a letra', async () => {
    const { service, prisma } = makeService();
    prisma.pedido.findFirst.mockResolvedValue({
      id: 'p-1',
      status: 'enviado',
      regemComandaId: 'cmd-1',
      regemSenha: 5,
      regemResposta: { comandaId: 'cmd-1', senha: 5, senhaPrefixo: 'T' },
    });
    expect((await service.registrarVendaTotem(CTX, dto())).senha).toBe('T-5');
  });

  it('nota não emitida: a senha da comanda também vai com a letra', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 5,
      senhaPrefixo: 'T',
      nfce: { status: 'nao_emitida', erro: null },
    });
    expect((await service.registrarVendaTotem(CTX, dto())).senha).toBe('T-5');
  });

  it('dinheiro sem senha do Regem → a do próprio totem, como antes', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    regem.lancarTotemDinheiro.mockResolvedValue({ comandaId: 'r-1' });
    const res = await service.registrarVendaTotem(
      CTX,
      dto({ pagamentos: [{ forma: 'dinheiro', valor: 3390 }] }),
    );
    expect(res.senha).toBe(42);
  });
});

describe('VendasService.registrarVendaTotem — NFC-e não emitida (Regem #574)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('nao_emitida → estorna NA HORA com o motivo do Regem e devolve cancelado + estorno', async () => {
    const { service, prisma, regem, cancelamento } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    const nfce = {
      status: 'nao_emitida',
      danfe: null,
      erro: {
        etapa: 'rejeitada',
        codigo: '778',
        motivo: 'Informado NCM inexistente',
        repete: true,
      },
    };
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 55,
      total: 59.8,
      nfce,
    });

    const res = await service.registrarVendaTotem(CTX, dto());

    // Mesmo texto que o Regem grava (`motivoVendaDesfeita`): os dois relatórios batem.
    expect(cancelamento.estornarPorOrder).toHaveBeenCalledWith(
      'idem-1',
      'NFC-e não emitida (rejeitada 778): Informado NCM inexistente',
      'regem-fiscal',
      { etapa: 'rejeitada' },
    );
    expect(res).toMatchObject({
      comandaId: 'cmd-1',
      cancelado: true,
      nfce,
      estorno: { feito: true, refundId: 'R1' },
    });
    // A resposta do Regem fica guardada ANTES do estorno: o reenvio devolve a mesma.
    expect(
      prisma.pedido.update.mock.calls.at(-1)?.[0].data.regemResposta,
    ).toMatchObject({
      nfce,
    });
  });

  it('nota autorizada NÃO estorna', async () => {
    const { service, prisma, regem, cancelamento } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 55,
      nfce: { status: 'autorizada', danfe: 'x' },
    });

    const res = await service.registrarVendaTotem(CTX, dto());

    expect(cancelamento.estornarPorOrder).not.toHaveBeenCalled();
    expect(res.cancelado).toBeUndefined();
  });
});

describe('VendasService.registrarVendaTotem — relay de sucesso', () => {
  beforeEach(() => vi.clearAllMocks());

  it('cria o Pedido, chama o Regem e grava enviado + comandaId/senha', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 55,
      total: 5980,
      nfce: { status: 'autorizada' },
    });

    const res = await service.registrarVendaTotem(CTX, dto());

    // Repasse com plataforma + senhaPlataforma derivada de senhaLocal.
    expect(regem.lancarVendaExterna).toHaveBeenCalledTimes(1);
    const body = regem.lancarVendaExterna.mock.calls[0][0];
    expect(body.plataforma).toBe('GoGeM Totem');
    // Contrato do Regem: senha em STRING e valor em REAIS (não centavos).
    expect(body.senhaPlataforma).toBe('42');
    expect(body.pagamentos[0].valor).toBe(59.8); // 5980 centavos → 59.80
    expect(body.idempotencyKey).toBe('idem-1');
    // Consumo default 'local' vai ao Regem e é gravado no Pedido.
    expect(body.consumo).toBe('local');
    expect(prisma.pedido.create.mock.calls[0][0].data.consumo).toBe('local');

    // Grava enviado com o resultado do Regem.
    const updateData = prisma.pedido.update.mock.calls.at(-1)?.[0].data;
    expect(updateData.status).toBe('enviado');
    expect(updateData.regemComandaId).toBe('cmd-1');
    expect(updateData.regemSenha).toBe(55);

    expect(res).toEqual({
      comandaId: 'cmd-1',
      senha: 55,
      total: 5980,
      nfce: { status: 'autorizada' },
    });
  });

  it('o nome do cliente segue para a cozinha e a TV de senhas', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    regem.lancarVendaExterna.mockResolvedValue({ comandaId: 'c', senha: 1 });
    await service.registrarVendaTotem(CTX, dto({ cliente: 'Ana' }));
    expect(regem.lancarVendaExterna.mock.calls[0][0].cliente).toBe('Ana');
  });

  it('venda aceita → a conferência do dinheiro se encerra; se ela falhar, a venda vale igual', async () => {
    const { service, prisma, regem, conferencia } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    regem.lancarVendaExterna.mockResolvedValue({ comandaId: 'c', senha: 1 });
    conferencia.vendida.mockRejectedValue(new Error('banco fora'));
    const res = await service.registrarVendaTotem(CTX, dto());
    expect(conferencia.vendida).toHaveBeenCalledWith('idem-1');
    expect(res.comandaId).toBe('c');
  });

  it('consumo "viagem" é gravado e repassado ao Regem', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-2',
      senha: 1,
    });

    await service.registrarVendaTotem(CTX, dto({ consumo: 'viagem' }));

    expect(prisma.pedido.create.mock.calls[0][0].data.consumo).toBe('viagem');
    expect(regem.lancarVendaExterna.mock.calls[0][0].consumo).toBe('viagem');
  });

  it('sem senhaLocal → senhaPlataforma omitida (não vira "undefined"/0)', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 1,
    });

    await service.registrarVendaTotem(CTX, dto({ senhaLocal: undefined }));

    const body = regem.lancarVendaExterna.mock.calls[0][0];
    expect(body.senhaPlataforma).toBeUndefined();
  });

  it('grava o dispositivoId do contexto (não do body)', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 1,
    });

    await service.registrarVendaTotem(CTX, dto());

    expect(prisma.pedido.create.mock.calls[0][0].data.dispositivoId).toBe(
      'dev-1',
    );
  });
});

describe('VendasService.registrarVendaTotem — relay de falha', () => {
  beforeEach(() => vi.clearAllMocks());

  it('Regem fora (rede/5xx) → grava falha + erro e devolve 503 (o totem reenvia)', async () => {
    const { service, prisma, regem, conferencia } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarVendaExterna.mockRejectedValue(new Error('Regem 500'));

    await expect(service.registrarVendaTotem(CTX, dto())).rejects.toMatchObject(
      { status: 503, message: expect.stringContaining('Regem 500') },
    );

    // Condicional: a tentativa que falhou não rebaixa a venda que a outra já concluiu.
    const { where, data } = prisma.pedido.updateMany.mock.calls.at(-1)![0];
    expect(where).toEqual({ id: 'p-1', status: 'pendente' });
    expect(data.status).toBe('falha');
    expect(data.erro).toContain('Regem 500');
    // Passageiro: a venda ainda vai chegar — ninguém desiste do dinheiro dela.
    expect(conferencia.desistir).not.toHaveBeenCalled();
  });

  // ERR-009 — recusa definitiva virava 500 genérico: o totem insistia para sempre e travava
  // a fila inteira atrás da venda recusada.
  it('Regem RECUSA (400) → 422 com o motivo limpo do Regem (definitivo, não reenvia)', async () => {
    const { service, prisma, regem, conferencia } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarVendaExterna.mockRejectedValue(
      new RegemRecusouError(
        400,
        'Código(s) PDV não encontrado(s) neste tenant: X9',
        'Venda no Regem respondeu 400 Bad Request (...)',
      ),
    );

    const err = await service.registrarVendaTotem(CTX, dto()).catch((e) => e);

    expect(err.status).toBe(422);
    expect(err.getResponse()).toMatchObject({
      motivo: 'Código(s) PDV não encontrado(s) neste tenant: X9',
    });
    expect(prisma.pedido.updateMany.mock.calls.at(-1)?.[0].data.status).toBe(
      'falha',
    );
    // O dinheiro volta mesmo que o totem apague antes de pedir: a vez é dele por um minuto.
    expect(conferencia.desistir).toHaveBeenCalledWith(
      'idem-1',
      expect.stringContaining('recusou a venda'),
      { mesmoAvisado: true, conferirEmMs: 60_000 },
    );
  });

  it('reabre um Pedido que falhou antes (mesma chave) em pendente', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue({ id: 'p-1', status: 'falha' });
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-2',
      senha: 8,
    });

    const res = await service.registrarVendaTotem(CTX, dto());

    // Não recria: reabre (a primeira gravação = pendente).
    expect(prisma.pedido.create).not.toHaveBeenCalled();
    expect(prisma.pedido.updateMany.mock.calls[0][0].data.status).toBe(
      'pendente',
    );
    expect(res.comandaId).toBe('cmd-2');
  });
});

describe('VendasService.registrarVendaTotem — DINHEIRO → retirada', () => {
  beforeEach(() => vi.clearAllMocks());

  it('dinheiro → /delivery/totem-dinheiro (NÃO chama a venda fechada)', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-9' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarTotemDinheiro.mockResolvedValue({
      comandaId: 'ret-1',
      senha: 77,
    });

    const res = await service.registrarVendaTotem(
      CTX,
      dto({ pagamentos: [{ forma: 'dinheiro', valor: 3390 }] }),
    );

    expect(regem.lancarTotemDinheiro).toHaveBeenCalledTimes(1);
    expect(regem.lancarVendaExterna).not.toHaveBeenCalled();
    const body = regem.lancarTotemDinheiro.mock.calls[0][0];
    expect(body.idempotencyKey).toBe('idem-1');
    // Sem isto a cozinha não sabe se embala: a via do dinheiro saía sem MESA nem VIAGEM.
    expect(body.consumo).toBe('local');
    expect(body.totalCentavos).toBe(3390); // centavos (não reais)
    expect(body.senhaPlataforma).toBe('42');
    expect(res.senha).toBe(77);
    expect(prisma.pedido.update.mock.calls.at(-1)?.[0].data.status).toBe(
      'enviado',
    );
  });

  // A nota deste pedido sai no caixa: sem o CPF aqui, ela saía sem ele, e o cliente já o tinha digitado.
  it('o CPF digitado no totem vai com o pedido pago no caixa', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-9' });
    regem.lancarTotemDinheiro.mockResolvedValue({ senha: 77 });
    const pagamentos = [{ forma: 'dinheiro', valor: 3390 }];

    await service.registrarVendaTotem(
      CTX,
      dto({ pagamentos, cpf: '11122233344' }),
    );
    await service.registrarVendaTotem(CTX, dto({ pagamentos, cpf: '' }));

    const [com, sem] = regem.lancarTotemDinheiro.mock.calls.map((c) => c[0]);
    expect(com.cpf).toBe('11122233344');
    expect(sem.cpf).toBeUndefined(); // não digitou: o campo nem vai
  });

  // ERR-015 — antes: 201 com a senha local e NINGUÉM reenviava; o pedido nunca chegava ao
  // balcão. Agora o erro volta ao totem (503) e a fila dele reenvia com a mesma chave.
  it('relay dinheiro falhando → grava falha e devolve 503 (a fila do totem reenvia)', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-9' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarTotemDinheiro.mockRejectedValue(new Error('Regem 500'));

    await expect(
      service.registrarVendaTotem(
        CTX,
        dto({ pagamentos: [{ forma: 'dinheiro', valor: 3390 }] }),
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(prisma.pedido.updateMany.mock.calls.at(-1)?.[0].data.status).toBe(
      'falha',
    );
  });

  it('reenvio do dinheiro que falhou reabre e chega ao Regem', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue({ id: 'p-9', status: 'falha' });
    prisma.pedido.update.mockResolvedValue({ id: 'p-9' });
    regem.lancarTotemDinheiro.mockResolvedValue({
      comandaId: 'ret-1',
      senha: 77,
    });

    const res = await service.registrarVendaTotem(
      CTX,
      dto({ pagamentos: [{ forma: 'dinheiro', valor: 3390 }] }),
    );

    expect(regem.lancarTotemDinheiro).toHaveBeenCalledTimes(1);
    expect(res.senha).toBe(77);
    expect(prisma.pedido.update.mock.calls.at(-1)?.[0].data.status).toBe(
      'enviado',
    );
  });
});

describe('VendasService — sem tenantId manual (§2)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('NENHUMA escrita Prisma carrega tenantId', async () => {
    const { service, prisma, regem } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    prisma.pedido.create.mockResolvedValue({ id: 'p-1' });
    prisma.pedido.update.mockResolvedValue({});
    regem.lancarVendaExterna.mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 1,
    });

    await service.registrarVendaTotem(CTX, dto());

    expect(todasEscritas(prisma)).not.toContain('tenantId');
    // findFirst também não filtra por tenantId à mão (middleware injeta).
    expect(JSON.stringify(prisma.pedido.findFirst.mock.calls)).not.toContain(
      'tenantId',
    );
  });
});

describe('VendasService.registrarFalhaTotem — o totem diz que não concluiu', () => {
  beforeEach(() => vi.clearAllMocks());

  const falha = () => ({ ...dto(), motivo: 'Tempo esgotado' });

  it('desiste do pagamento (se ele entrar, volta) e relata ao Regem', async () => {
    const { service, prisma, regem, conferencia } = makeService();
    prisma.pedido.findFirst.mockResolvedValue(null);
    await service.registrarFalhaTotem(CTX, falha());
    expect(conferencia.desistir).toHaveBeenCalledWith(
      'idem-1',
      'Tempo esgotado',
      { mesmoAvisado: true },
    );
    expect(prisma.pedido.create.mock.calls[0][0].data.status).toBe('falha');
    expect(regem.relatarFalha).toHaveBeenCalledTimes(1);
  });

  it.each(['enviado', 'cancelado', 'pendente'])(
    'não rebaixa o pedido %s (no pendente, a venda está sendo enviada agora)',
    async (status) => {
      const { service, prisma } = makeService();
      prisma.pedido.findFirst.mockResolvedValue({ id: 'p-1', status });
      await service.registrarFalhaTotem(CTX, falha());
      expect(prisma.pedido.update).not.toHaveBeenCalled();
      expect(prisma.pedido.updateMany).not.toHaveBeenCalled();
      expect(prisma.pedido.create).not.toHaveBeenCalled();
    },
  );
});

describe('VendasService.conferirVendaTotem — antes de cobrar', () => {
  beforeEach(() => vi.clearAllMocks());

  const pedido = (): ConferirVendaDto => ({
    itens: [{ codigoPdv: 'X1', quantidade: 2 }],
    totalCentavos: 10300,
  });

  it('não deu para conferir (Regem sem esta rota) → segue com a venda', async () => {
    const { service, conferencia, inbound } = makeService();
    expect(await service.conferirVendaTotem(CTX, pedido())).toEqual({
      confere: true,
      motivo: null,
    });
    expect(conferencia.alertar).not.toHaveBeenCalled();
    expect(inbound.atualizarCardapio).not.toHaveBeenCalled();
  });

  it('confere → segue, e nada é registrado', async () => {
    const { service, regem, prisma } = makeService();
    regem.conferirVenda.mockResolvedValue({
      situacao: 'confere',
      pausados: [],
    });
    const r = await service.conferirVendaTotem(CTX, pedido());
    expect(r.confere).toBe(true);
    expect(todasEscritas(prisma)).toBe('[]');
  });

  it('o Regem não receberia o pedido agora → não cobra, e diz ao totem para tentar de novo', async () => {
    vi.useFakeTimers();
    try {
      const { service, regem, conferencia, inbound, prisma } = makeService();
      regem.conferirVenda.mockResolvedValue({
        situacao: 'indisponivel',
        mensagem: 'O Regem respondeu 503',
      });
      const r = await service.conferirVendaTotem(CTX, pedido());
      expect(r).toEqual({
        confere: false,
        motivo: expect.stringContaining('nada foi cobrado'),
        tentarDeNovo: true,
      });
      expect(r.motivo).not.toContain('503'); // o texto técnico fica para a DMS
      expect(inbound.atualizarCardapio).not.toHaveBeenCalled();
      expect(todasEscritas(prisma)).toBe('[]');

      // O totem pergunta a cada 3 s: a DMS recebe um aviso, não um por pergunta.
      await service.conferirVendaTotem(CTX, pedido());
      await service.conferirVendaTotem(CTX, pedido());
      expect(conferencia.alertar).toHaveBeenCalledTimes(1);
      expect(conferencia.alertar.mock.calls[0][0]).toMatchObject({
        dispositivoId: CTX.deviceId,
        mensagem: expect.stringContaining('O Regem respondeu 503'),
      });
      // Outra empresa não fica calada pelo aviso desta.
      await service.conferirVendaTotem({ ...CTX, tenantId: 't-2' }, pedido());
      expect(conferencia.alertar).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(5 * 60_000);
      await service.conferirVendaTotem(CTX, pedido());
      expect(conferencia.alertar).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  // O totem espera 15 s e, sem resposta, cobra: a resposta tem de sair antes.
  it('o Regem se arrasta → responde "não cobre" a tempo, sem esperar nem o aviso à DMS', async () => {
    vi.useFakeTimers();
    try {
      const { service, regem, conferencia } = makeService();
      regem.conferirVenda.mockReturnValue(new Promise(() => undefined));
      conferencia.alertar.mockReturnValue(new Promise(() => undefined));
      const resposta = service.conferirVendaTotem(CTX, pedido());
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await resposta).toEqual({
        confere: false,
        motivo: expect.stringContaining('nada foi cobrado'),
        tentarDeNovo: true,
      });
      expect(conferencia.alertar).toHaveBeenCalledTimes(1);
      expect(conferencia.alertar.mock.calls[0][0]).toMatchObject({
        mensagem: expect.stringContaining('passou do prazo'),
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('respondeu a tempo → o relógio do prazo é desligado', async () => {
    vi.useFakeTimers();
    try {
      const { service, regem } = makeService();
      await service.conferirVendaTotem(CTX, pedido());
      expect(vi.getTimerCount()).toBe(0);
      regem.conferirVenda.mockRejectedValue(new Error('defeito'));
      await expect(service.conferirVendaTotem(CTX, pedido())).rejects.toThrow(
        'defeito',
      );
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('o cupom fiscal não sairia → não cobra cartão nem PIX, e o pedido pago no caixa segue', async () => {
    vi.useFakeTimers();
    try {
      const { service, regem, conferencia, inbound } = makeService();
      regem.conferirVenda.mockResolvedValue({
        situacao: 'nao_confere',
        codigo: 'NOTA_FISCAL_NAO_SAIRIA',
        mensagem: 'O certificado digital venceu em 20/12/2026',
      });
      const r = await service.conferirVendaTotem(CTX, pedido());
      expect(r).toEqual({
        confere: false,
        motivo: expect.stringMatching(/cupom fiscal.*caixa.*nada foi cobrado/),
        // É por aqui que o totem deixa passar o dinheiro: a nota dele sai no caixa.
        tentarDeNovo: true,
      });
      expect(r.motivo).not.toContain('certificado'); // o texto técnico fica para a DMS
      expect(inbound.atualizarCardapio).not.toHaveBeenCalled(); // não é o cardápio

      // Ele pergunta de novo em segundos: um aviso à DMS a cada 5 min, e não um por pergunta.
      await service.conferirVendaTotem(CTX, pedido());
      expect(conferencia.alertar).toHaveBeenCalledTimes(1);
      expect(conferencia.alertar.mock.calls[0][0]).toMatchObject({
        mensagem: expect.stringContaining('O certificado digital venceu'),
      });
      // …e um motivo não cala o outro.
      regem.conferirVenda.mockResolvedValue({
        situacao: 'indisponivel',
        mensagem: 'O Regem respondeu 503',
      });
      await service.conferirVendaTotem(CTX, pedido());
      expect(conferencia.alertar).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  // O totem relê o cardápio de minuto em minuto: nesse meio, o cliente pagava pelo que tinha acabado.
  describe('um item do pedido acabou e o totem ainda o mostra', () => {
    const acabou = { codigo: 'X1', nome: 'Bacon', aindaAVenda: false };
    const confere = (pausados: string[]) => ({ situacao: 'confere', pausados });

    it('o GoGeM já sabe → não cobra, sem precisar do Regem', async () => {
      for (const doRegem of [confere([]), { situacao: 'nao_se_sabe' }]) {
        const { service, regem, catalogo, inbound, conferencia } =
          makeService();
        regem.conferirVenda.mockResolvedValue(doRegem);
        catalogo.foraDaVenda.mockResolvedValue([acabou]);
        // Sem `tentarDeNovo`: é o que faz o totem buscar o cardápio e tirar o item do pedido.
        expect(await service.conferirVendaTotem(CTX, pedido())).toEqual({
          confere: false,
          motivo:
            '“Bacon” acabou agora e saiu do cardápio. Refaça o pedido, por favor — nada foi cobrado.',
        });
        expect(catalogo.foraDaVenda).toHaveBeenCalledWith(['X1']);
        expect(inbound.atualizarCardapio).not.toHaveBeenCalled();
        expect(conferencia.alertar).not.toHaveBeenCalled(); // acabar um item é do dia a dia
      }
    });

    it('só o Regem sabe → busca o cardápio antes de responder, e aí não cobra', async () => {
      const { service, regem, catalogo, inbound } = makeService();
      regem.conferirVenda.mockResolvedValue(confere(['X1']));
      inbound.atualizarCardapio.mockImplementation(() => {
        catalogo.foraDaVenda.mockResolvedValue([
          acabou,
          { codigo: 'X2', nome: 'Cheddar', aindaAVenda: false },
        ]);
        return Promise.resolve({ alterados: 2 });
      });
      const r = await service.conferirVendaTotem(CTX, pedido());
      expect(inbound.atualizarCardapio).toHaveBeenCalledWith(CTX.tenantId);
      expect(r.confere).toBe(false);
      expect(r.motivo).toContain(
        '“Bacon”, “Cheddar” acabaram agora e saíram do cardápio',
      );
    });

    it('o cardápio do GoGeM segue vendendo depois da busca → cobra: o totem não tiraria o item', async () => {
      const { service, regem, inbound } = makeService();
      regem.conferirVenda.mockResolvedValue(confere(['X1']));
      expect((await service.conferirVendaTotem(CTX, pedido())).confere).toBe(
        true,
      );
      expect(inbound.atualizarCardapio).toHaveBeenCalledTimes(1);
    });

    it('o mesmo código à venda noutro lugar → só barra se o Regem disser que é o deste pedido', async () => {
      const { service, regem, catalogo, inbound } = makeService();
      catalogo.foraDaVenda.mockResolvedValue([
        { ...acabou, aindaAVenda: true },
      ]);
      regem.conferirVenda.mockResolvedValue(confere([]));
      expect((await service.conferirVendaTotem(CTX, pedido())).confere).toBe(
        true,
      );
      regem.conferirVenda.mockResolvedValue(confere(['X1']));
      expect((await service.conferirVendaTotem(CTX, pedido())).confere).toBe(
        false,
      );
      // A loja que decide pelo painel do GoGeM mantém à venda o que o Regem pausou.
      inbound.disponibilidadeSegueRegem.mockResolvedValue(false);
      expect((await service.conferirVendaTotem(CTX, pedido())).confere).toBe(
        true,
      );
      expect(inbound.atualizarCardapio).not.toHaveBeenCalled();
    });

    it('não deu para ler o cardápio → segue com a venda', async () => {
      const { service, regem, catalogo, inbound } = makeService();
      regem.conferirVenda.mockResolvedValue(confere(['X1']));
      catalogo.foraDaVenda.mockRejectedValue(new Error('banco fora'));
      expect((await service.conferirVendaTotem(CTX, pedido())).confere).toBe(
        true,
      );
      catalogo.foraDaVenda.mockResolvedValue([acabou]);
      inbound.disponibilidadeSegueRegem.mockRejectedValue(new Error('banco'));
      expect((await service.conferirVendaTotem(CTX, pedido())).confere).toBe(
        true,
      );
    });
  });

  // O caso de 21/12/2026: o cliente pagou R$ 103 por uma venda que o Regem somou em R$ 157.
  it.each([
    ['TOTAL_DIFERENTE_DO_COBRADO', 'O preço de um item mudou agora'],
    ['CODIGO_NAO_ENCONTRADO', 'Um item do pedido saiu do cardápio agora'],
    ['OUTRO', 'Chame um atendente'],
  ])(
    '%s → não cobra, com um texto que o cliente entende',
    async (codigo, texto) => {
      const { service, regem, conferencia } = makeService();
      regem.conferirVenda.mockResolvedValue({
        situacao: 'nao_confere',
        codigo,
        mensagem: 'soma 15700 x cobrado 10300',
      });
      const r = await service.conferirVendaTotem(CTX, pedido());
      expect(r.confere).toBe(false);
      expect(r.tentarDeNovo).toBeUndefined(); // esperar não muda: o pedido é que tem de mudar
      expect(r.motivo).toContain(texto);
      expect(r.motivo).toContain('nada foi cobrado');
      expect(r.motivo).not.toContain('15700'); // o texto técnico fica para a DMS
      expect(conferencia.alertar.mock.calls[0][0]).toMatchObject({
        dispositivoId: CTX.deviceId,
        nivel: 'aviso',
        mensagem: expect.stringContaining('soma 15700 x cobrado 10300'),
      });
    },
  );

  describe('o preço mudou no Regem → o totem recebe o cardápio novo já', () => {
    const naoConfere = {
      situacao: 'nao_confere',
      codigo: 'TOTAL_DIFERENTE_DO_COBRADO',
      mensagem: 'x',
    };
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('a resposta só sai com o cardápio já buscado', async () => {
      const { service, regem, inbound } = makeService();
      regem.conferirVenda.mockResolvedValue(naoConfere);
      let terminar!: () => void;
      inbound.atualizarCardapio.mockReturnValue(
        new Promise<void>((ok) => {
          terminar = ok;
        }),
      );
      let respondeu = false;
      const resposta = service
        .conferirVendaTotem(CTX, pedido())
        .then((r) => ((respondeu = true), r));
      await vi.advanceTimersByTimeAsync(2_000);
      expect(inbound.atualizarCardapio).toHaveBeenCalledWith(CTX.tenantId);
      expect(respondeu).toBe(false);
      terminar();
      expect((await resposta).confere).toBe(false);
    });

    it('a busca lenta não segura o cliente, e a que falha não vira erro', async () => {
      const { service, regem, inbound } = makeService();
      regem.conferirVenda.mockResolvedValue(naoConfere);
      inbound.atualizarCardapio.mockReturnValue(new Promise(() => undefined));
      const lenta = service.conferirVendaTotem(CTX, pedido());
      await vi.advanceTimersByTimeAsync(8_000);
      expect((await lenta).confere).toBe(false);

      const outra = { ...CTX, tenantId: 't-2' };
      inbound.atualizarCardapio.mockRejectedValue(new Error('Regem fora'));
      expect((await service.conferirVendaTotem(outra, pedido())).confere).toBe(
        false,
      );
    });

    it('recusas seguidas fazem uma busca só; depois de 30 s, outra', async () => {
      const { service, regem, inbound } = makeService();
      regem.conferirVenda.mockResolvedValue(naoConfere);
      await Promise.all([
        service.conferirVendaTotem(CTX, pedido()),
        service.conferirVendaTotem(CTX, pedido()),
      ]);
      await service.conferirVendaTotem(CTX, pedido());
      expect(inbound.atualizarCardapio).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      await service.conferirVendaTotem(CTX, pedido());
      expect(inbound.atualizarCardapio).toHaveBeenCalledTimes(2);
    });
  });

  it('o corpo é validado: sem itens ou com total zero não passa', async () => {
    const erros = async (o: Partial<ConferirVendaDto>) =>
      (
        await validate(plainToInstance(ConferirVendaDto, { ...pedido(), ...o }))
      ).map((e) => e.property);
    expect(await erros({})).toEqual([]);
    expect(await erros({ itens: [] })).toEqual(['itens']);
    expect(await erros({ totalCentavos: 0 })).toEqual(['totalCentavos']);
    expect(await erros({ totalCentavos: 10.5 })).toEqual(['totalCentavos']);
  });
});

describe('VendaTotemDto — validação', () => {
  it('aceita um corpo válido', async () => {
    const instance = plainToInstance(VendaTotemDto, dto());
    expect(await validate(instance)).toHaveLength(0);
  });

  it('rejeita itens vazios', async () => {
    const instance = plainToInstance(VendaTotemDto, dto({ itens: [] }));
    const errs = await validate(instance);
    expect(errs.some((e) => e.property === 'itens')).toBe(true);
  });

  it('rejeita pagamentos vazios', async () => {
    const instance = plainToInstance(VendaTotemDto, dto({ pagamentos: [] }));
    const errs = await validate(instance);
    expect(errs.some((e) => e.property === 'pagamentos')).toBe(true);
  });

  it('rejeita idempotencyKey ausente', async () => {
    const bad = dto();
    delete (bad as { idempotencyKey?: string }).idempotencyKey;
    const errs = await validate(plainToInstance(VendaTotemDto, bad));
    expect(errs.some((e) => e.property === 'idempotencyKey')).toBe(true);
  });
});
