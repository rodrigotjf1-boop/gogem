import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { DeviceCtx } from '../auth/device-ctx.decorator';
import { DeviceTokenGuard } from '../auth/device-token.guard';
import type { DeviceUser } from '../auth/device-token.guard';
import { AtualizacaoTotemService } from '../kiosk-release/atualizacao-totem.service';
import { DispositivoService } from './dispositivo.service';
import { HeartbeatDto } from './dto/heartbeat.dto';

/**
 * Telemetria do totem — device-authed (X-Device-Token). O totem manda um
 * heartbeat periódico com o estado atual (papel, fila, versão); o admin (Frota)
 * deriva online/offline pela recência. Rota separada da administrativa (que é
 * JWT+gerente) porque o autenticador aqui é o token de dispositivo.
 */
@ApiTags('dispositivos')
@UseGuards(DeviceTokenGuard)
@Controller('dispositivos')
export class DispositivoDeviceController {
  constructor(
    private readonly dispositivos: DispositivoService,
    private readonly atualizacao: AtualizacaoTotemService,
  ) {}

  @Post('heartbeat')
  @ApiOkResponse({
    description:
      'Registra o heartbeat + estado do dispositivo e diz se é a vez dele de atualizar.',
  })
  async heartbeat(@DeviceCtx() ctx: DeviceUser, @Body() dto: HeartbeatDto) {
    const r = await this.dispositivos.heartbeat(ctx.deviceId, dto);
    const atualizacao = await this.atualizacao.aoSinal(ctx.deviceId, dto);
    return { ...r, atualizacao };
  }
}
