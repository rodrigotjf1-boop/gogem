import type { ConfigService } from '@nestjs/config';
import { vi, type Mock } from 'vitest';
import type { AuditoriaService } from '../src/auditoria/auditoria.service';
import type { CatalogoPublicacaoService } from '../src/catalogo/catalogo-publicacao.service';
import type { RegemConfigResolver } from '../src/integracoes/regem/regem-config.resolver';
import type { RegemInboundService } from '../src/integracoes/regem/regem-inbound.service';
import type { RegemSalesClient } from '../src/integracoes/regem/regem-sales.client';
import { CancelamentoService } from '../src/pagamentos/cancelamento.service';
import { ConferenciaRegistro } from '../src/pagamentos/conferencia-registro.service';
import { ConferenciaService } from '../src/pagamentos/conferencia.service';
import { PagamentosService } from '../src/pagamentos/pagamentos.service';
import { PointService } from '../src/pagamentos/point.service';
import { PspResolver } from '../src/pagamentos/psp/psp-resolver';
import { TenantContext } from '../src/tenant/tenant-context';
import type { VendaTotemDto } from '../src/vendas/dto/venda-totem.dto';
import { VendasService } from '../src/vendas/vendas.service';
import { bancoFalso, type Linha } from './banco-falso';
import { MercadoPagoFalso } from './mercado-pago-falso';

export const SEG = 1_000;
export const MIN = 60 * SEG;
export const HORA = 60 * MIN;

/**
 * Uma loja inteira para os testes do dinheiro: os serviços DE VERDADE (cartão, PIX, estorno, venda,
 * conferência e a rotina) sobre o banco em memória e o Mercado Pago de mentira. Só o Regem é um
 * mock — ele é outro sistema.
 */
export function lojaDeMentira() {
  const banco = bancoFalso();
  const mp = new MercadoPagoFalso();
  vi.stubGlobal('fetch', mp.fetch);
  banco.por('integracao', {
    tenantId: 't1',
    tipo: 'mercadopago',
    config: { accessToken: 'mp-t1', deviceId: 'POINT-1' },
  });
  banco.por('dispositivo', {
    id: 'totem-1',
    tenantId: 't1',
    pointDeviceId: 'POINT-1',
  });

  const regem: Record<
    | 'lancarVendaExterna'
    | 'lancarTotemDinheiro'
    | 'relatarFalha'
    | 'conferirVenda',
    Mock
  > = {
    lancarVendaExterna: vi.fn().mockResolvedValue({
      comandaId: 'cmd-1',
      senha: 5,
      senhaPrefixo: 'T',
      total: 10,
    }),
    lancarTotemDinheiro: vi.fn(),
    relatarFalha: vi.fn().mockResolvedValue(undefined),
    conferirVenda: vi.fn().mockResolvedValue({ situacao: 'nao_se_sabe' }),
  };
  const { prisma } = banco;
  const psp = new PspResolver(prisma);
  const registro = new ConferenciaRegistro(prisma);
  const point = new PointService(prisma, psp, registro);
  const pix = new PagamentosService(prisma, psp, registro);
  const cancelamento = new CancelamentoService(
    prisma,
    psp,
    {
      registrar: vi.fn().mockResolvedValue(undefined),
    } as unknown as AuditoriaService,
    {
      resolve: vi.fn().mockRejectedValue(new Error('sem integração')),
    } as unknown as RegemConfigResolver,
    registro,
  );
  const vendas = new VendasService(
    prisma,
    regem as unknown as RegemSalesClient,
    cancelamento,
    registro,
    {
      atualizarCardapio: vi.fn().mockResolvedValue({ alterados: 0 }),
      disponibilidadeSegueRegem: vi.fn().mockResolvedValue(true),
    } as unknown as RegemInboundService,
    {
      foraDaVenda: vi.fn().mockResolvedValue([]),
    } as unknown as CatalogoPublicacaoService,
  );
  /** Uma API no ar. Na troca de versão são duas ao mesmo tempo, cada uma com a sua rotina. */
  const criarRotina = () =>
    new ConferenciaService(
      prisma,
      { get: () => undefined } as unknown as ConfigService,
      registro,
      point,
      pix,
      cancelamento,
      regem as unknown as RegemSalesClient,
    );
  const rotina = criarRotina();

  /** Roda como a requisição do totem desta loja (contexto da empresa aberto). */
  const totem = <T>(fn: () => Promise<T>): Promise<T> =>
    TenantContext.run({ tenantId: 't1' }, async () => await fn());

  return {
    banco,
    mp,
    regem,
    registro,
    point,
    pix,
    cancelamento,
    vendas,
    rotina,
    criarRotina,
    totem,

    /** O tempo passa, e a rotina roda a cada `passoMs` como em produção. */
    async passar(ms: number, passoMs = 15 * SEG): Promise<void> {
      for (let t = 0; t < ms; t += passoMs) {
        vi.setSystemTime(Date.now() + Math.min(passoMs, ms - t));
        await rotina.tick();
      }
    },

    /** O totem envia a venda paga. */
    vender(orderId: string, forma = 'credito', valor = 1000) {
      return totem(() =>
        vendas.registrarVendaTotem(
          { tenantId: 't1', deviceId: 'totem-1', unidadeId: null },
          venda(orderId, forma, valor),
        ),
      );
    },

    /** O totem relata que o pagamento não passou (melhor esforço). */
    relatarFalha(orderId: string, motivo: string, forma = 'credito') {
      return totem(() =>
        vendas.registrarFalhaTotem(
          { tenantId: 't1', deviceId: 'totem-1', unidadeId: null },
          { ...venda(orderId, forma, 1000), motivo },
        ),
      );
    },

    /** O totem pede o estorno da venda que não se concluiu. */
    pedirEstorno(orderId: string, motivo = 'venda não concluída') {
      return totem(() =>
        cancelamento.estornarPorOrder(orderId, motivo, 'totem'),
      );
    },

    conferencia(orderId: string): Linha {
      const c = banco.linhas.pagamentoConferencia.find(
        (l) => l.orderId === orderId,
      );
      if (!c) throw new Error(`sem conferência para ${orderId}`);
      return c;
    },

    pedido(orderId: string): Linha | undefined {
      return banco.linhas.pedido.find((l) => l.idempotencyKey === orderId);
    },

    /** O que o balcão vê em "Cupons" no Regem: a chave e o texto de cada um. */
    aoBalcao(): Array<[string, string]> {
      return regem.relatarFalha.mock.calls.map(([b]) => [
        b.idempotencyKey,
        b.motivo,
      ]);
    },

    /** Os avisos que foram para o Console da DMS. */
    avisos(): string[] {
      return banco.linhas.telemetriaEvento.map((l) => l.mensagem as string);
    },
  };
}

export type Loja = ReturnType<typeof lojaDeMentira>;

export function venda(
  orderId: string,
  forma = 'credito',
  valor = 1000,
): VendaTotemDto {
  return {
    idempotencyKey: orderId,
    itens: [{ codigoPdv: 'X1', quantidade: 1 }],
    pagamentos: [{ forma, valor }],
    senhaLocal: 42,
  } as VendaTotemDto;
}
