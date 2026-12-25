import { Body, Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { DeviceCtx } from '../auth/device-ctx.decorator';
import {
  DEVICE_TOKEN_HEADER,
  DeviceTokenGuard,
} from '../auth/device-token.guard';
import type { DeviceUser } from '../auth/device-token.guard';
import {
  ConferirVendaDto,
  VendaFalhaTotemDto,
  VendaTotemDto,
} from './dto/venda-totem.dto';
import { VendasService } from './vendas.service';

/**
 * Venda de totem (issue #12.2). O totem fala SÓ com o GoGeM e se autentica por
 * `X-Device-Token` (DeviceTokenGuard, reusado do #14): o guard resolve o tenant
 * do dispositivo e o TenantContextInterceptor abre o contexto multi-tenant. O
 * GoGeM repassa a venda ao Regem guardando o token do Regem no servidor.
 */
@ApiTags('vendas')
@ApiSecurity(DEVICE_TOKEN_HEADER)
@UseGuards(DeviceTokenGuard)
@Controller('vendas')
export class VendasController {
  constructor(private readonly vendas: VendasService) {}

  @Post()
  @ApiOkResponse({
    description:
      'Registra a venda do totem e a lança no Regem (idempotente por idempotencyKey).',
  })
  registrar(@DeviceCtx() ctx: DeviceUser, @Body() dto: VendaTotemDto) {
    return this.vendas.registrarVendaTotem(
      {
        tenantId: ctx.tenantId,
        deviceId: ctx.deviceId,
        unidadeId: ctx.unidadeId,
      },
      dto,
    );
  }

  @Post('conferir')
  @HttpCode(200)
  @ApiOkResponse({
    description:
      'Antes de cobrar: a venda passaria no Regem? `confere: false` traz o `motivo` para o cliente; com `tentarDeNovo`, o impedimento é passageiro (Regem fora do ar). Sem como conferir, `confere: true`. Não registra venda.',
  })
  conferir(@DeviceCtx() ctx: DeviceUser, @Body() dto: ConferirVendaDto) {
    return this.vendas.conferirVendaTotem(
      {
        tenantId: ctx.tenantId,
        deviceId: ctx.deviceId,
        unidadeId: ctx.unidadeId,
      },
      dto,
    );
  }

  @Post('falha')
  @ApiOkResponse({
    description:
      'Reporta ao Regem um pagamento que NÃO passou (cupom "não passou" + motivo). Best-effort; não baixa estoque nem entra no caixa.',
  })
  reportarFalha(@DeviceCtx() ctx: DeviceUser, @Body() dto: VendaFalhaTotemDto) {
    return this.vendas.registrarFalhaTotem(
      {
        tenantId: ctx.tenantId,
        deviceId: ctx.deviceId,
        unidadeId: ctx.unidadeId,
      },
      dto,
    );
  }
}
