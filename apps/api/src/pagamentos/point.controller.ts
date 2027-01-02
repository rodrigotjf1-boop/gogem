import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { DeviceCtx } from '../auth/device-ctx.decorator';
import { DeviceTokenGuard } from '../auth/device-token.guard';
import type { DeviceUser } from '../auth/device-token.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { CancelarPointDto } from './dto/cancelar-point.dto';
import { CriarPointDto } from './dto/criar-point.dto';
import { CriarTesteDto, ModoPdvDto } from './dto/teste-point.dto';
import { LIMITE_DA_CONSULTA } from './limite-da-consulta';
import { PointTesteService } from './point-teste.service';
import { PointService } from './point.service';

/**
 * Cartão na maquininha Point Smart (modo PDV). O totem cria a intent (a
 * maquininha acende) e faz polling do status; o MP confirma por webhook. Tenant
 * pelo X-Device-Token; webhook público (casa por intentId).
 */
@ApiTags('pagamentos')
@Controller('pagamentos/point')
export class PointController {
  constructor(
    private readonly service: PointService,
    private readonly teste: PointTesteService,
  ) {}

  // Admin (JWT): lista as maquininhas Point da conta p/ escolher o device_id.
  // ANTES de `:id` para não ser capturado pela rota de status.
  @Get('devices')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('gerente')
  listarDevices() {
    return this.service.listarDevices();
  }

  // Admin (JWT): F10 — journal append-only das transações Point (reconciliação).
  // ANTES de `:id` para não ser capturado pela rota de status.
  @Get('journal')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('gerente')
  journal(@Query('orderId') orderId?: string) {
    return this.service.journal(orderId);
  }

  // ── Admin (JWT, gerente+): cobrança de TESTE pela Orders API ────────────────
  // (Auto atendimentos › Testar maquininha). Não cria pedido nem vai ao Regem.
  // ANTES de `:id` para não serem capturadas pelas rotas do totem.
  @Get('teste/terminais')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('gerente')
  terminaisDoTeste() {
    return this.teste.terminais();
  }

  @Post('teste/terminais/modo-pdv')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('gerente')
  @HttpCode(200)
  modoPdv(@Body() dto: ModoPdvDto) {
    return this.teste.modoPdv(dto.terminalId);
  }

  @Post('teste')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('gerente')
  criarTeste(@Body() dto: CriarTesteDto) {
    return this.teste.criar(dto);
  }

  @Get('teste/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('gerente')
  consultarTeste(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.teste.consultar(id);
  }

  @Post('teste/:id/cancelar')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('gerente')
  @HttpCode(200)
  cancelarTeste(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.teste.cancelar(id);
  }

  @Post('teste/:id/estornar')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('gerente')
  @HttpCode(200)
  estornarTeste(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.teste.estornar(id);
  }

  @Post()
  @UseGuards(DeviceTokenGuard)
  criar(@DeviceCtx() dev: DeviceUser | undefined, @Body() dto: CriarPointDto) {
    return this.service.criar(dto, dev?.deviceId);
  }

  @Get(':id')
  @Throttle(LIMITE_DA_CONSULTA)
  @UseGuards(DeviceTokenGuard)
  status(@Param('id') id: string) {
    return this.service.status(id);
  }

  @Post(':id/cancelar')
  @UseGuards(DeviceTokenGuard)
  @HttpCode(200)
  cancelar(@Param('id') id: string, @Body() dto: CancelarPointDto = {}) {
    return this.service.cancelar(id, {
      aceitaAprovado: dto?.aceitaAprovado === true,
      esperaMaquininha: dto?.esperaMaquininha === true,
    });
  }

  // Público (o MP chama): assinatura conferida antes de consultar o MP (401).
  @Post('webhook')
  @HttpCode(200)
  webhook(
    @Body() body: unknown,
    @Query() query: Record<string, unknown>,
    @Headers('x-signature') xSignature?: string,
    @Headers('x-request-id') xRequestId?: string,
  ) {
    return this.service.webhook(body, query, { xSignature, xRequestId });
  }
}
