import { Module } from '@nestjs/common';
import { RegemModule } from '../integracoes/regem/regem.module';
import { CancelamentoService } from './cancelamento.service';
import { ConferenciaRegistro } from './conferencia-registro.service';
import { ConferenciaService } from './conferencia.service';
import { PagamentosController } from './pagamentos.controller';
import { PagamentosService } from './pagamentos.service';
import { PointTesteService } from './point-teste.service';
import { PointController } from './point.controller';
import { PointService } from './point.service';
import { PspResolver } from './psp/psp-resolver';

/**
 * PagamentosModule — PIX via PSP (F8). O gateway é escolhido POR LOJA pelo
 * `PspResolver` (lê a integração `mercadopago` do tenant, configurada no admin).
 * Sem config, cai no fallback de ambiente (`GOGEM_PSP`/`MERCADOPAGO_ACCESS_TOKEN`)
 * e, na ausência de tudo, no sandbox (QR de teste que aprova sozinho).
 *
 * `ConferenciaRegistro` guarda o destino de cada cobrança; `ConferenciaService` é a rotina que
 * confere no Mercado Pago, devolve o que foi pago sem pedido e confirma os estornos.
 */
@Module({
  // RegemModule: a regra do cancelamento pelo painel e o aviso ao balcão (Cupons) da conferência.
  imports: [RegemModule],
  controllers: [PagamentosController, PointController],
  providers: [
    PagamentosService,
    PointService,
    PointTesteService,
    PspResolver,
    CancelamentoService,
    ConferenciaRegistro,
    ConferenciaService,
  ],
  exports: [CancelamentoService, ConferenciaRegistro],
})
export class PagamentosModule {}
