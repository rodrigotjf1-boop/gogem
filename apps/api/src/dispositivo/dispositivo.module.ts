import { Module } from '@nestjs/common';
import { KioskReleaseModule } from '../kiosk-release/kiosk-release.module';
import { DispositivoController } from './dispositivo.controller';
import { DispositivoDeviceController } from './dispositivo-device.controller';
import { DispositivoPublicoController } from './dispositivo-publico.controller';
import { DispositivoService } from './dispositivo.service';
import { SenhaDoPainelService } from './senha-do-painel.service';

/**
 * DispositivoModule — admin de totens (JWT + gerente) + pareamento público
 * (issue #12.1) + telemetria/heartbeat (device-authed) + a senha do painel do
 * totem, que a sincronização (CatalogoModule) entrega ao aparelho. O
 * PrismaService vem do PrismaModule global.
 */
@Module({
  imports: [KioskReleaseModule],
  controllers: [
    DispositivoController,
    DispositivoDeviceController,
    DispositivoPublicoController,
  ],
  providers: [DispositivoService, SenhaDoPainelService],
  exports: [DispositivoService, SenhaDoPainelService],
})
export class DispositivoModule {}
