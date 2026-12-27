import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { DispositivoService } from './dispositivo.service';
import { CreateDispositivoDto } from './dto/create-dispositivo.dto';
import { RenomearDispositivoDto } from './dto/renomear-dispositivo.dto';
import { SenhaDoPainelDto } from './dto/senha-do-painel.dto';
import { SenhaDoPainelService } from './senha-do-painel.service';

/**
 * Admin de dispositivos (totens) — issue #12.1. Todas as rotas exigem gerente
 * ou acima (RBAC no servidor, CLAUDE.md). O contexto de tenant vem do JWT via
 * TenantContextInterceptor; o middleware isola as queries pelo `tenantId`.
 */
@ApiTags('dispositivos')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('gerente')
@Controller('dispositivos')
export class DispositivoController {
  constructor(
    private readonly dispositivos: DispositivoService,
    private readonly senhaDoPainel: SenhaDoPainelService,
  ) {}

  @Post()
  @ApiOkResponse({
    description:
      'Cria o dispositivo (não pareado) e emite um código de pareamento de 6 dígitos (uso único, 15 min).',
  })
  create(@Body() dto: CreateDispositivoDto) {
    return this.dispositivos.create(dto);
  }

  @Get()
  @ApiOkResponse({ description: 'Dispositivos do tenant (sem o token).' })
  list() {
    return this.dispositivos.list();
  }

  @Get('senha-do-painel')
  @ApiOkResponse({
    description:
      'Se a loja já definiu a senha do painel do totem, e desde quando. Nunca a senha nem o resumo dela.',
  })
  situacaoDaSenha() {
    return this.senhaDoPainel.situacao();
  }

  @Put('senha-do-painel')
  @ApiOkResponse({
    description:
      'Define a senha do painel do totem para a loja inteira. Os totens ligados a recebem na sincronização (até 1 minuto).',
  })
  definirSenha(@Body() dto: SenhaDoPainelDto) {
    return this.senhaDoPainel.definir(dto.senha);
  }

  @Patch(':id')
  @ApiOkResponse({
    description:
      'Renomeia o totem (só o nome do painel; o pareamento e a maquininha ficam).',
  })
  renomear(@Param('id') id: string, @Body() dto: RenomearDispositivoDto) {
    return this.dispositivos.renomear(id, dto.nome);
  }

  @Post(':id/revogar')
  @ApiOkResponse({ description: 'Revoga o dispositivo (ativo = false).' })
  revogar(@Param('id') id: string) {
    return this.dispositivos.revogar(id);
  }

  @Post(':id/reparear')
  @ApiOkResponse({
    description: 'Gera um novo código de pareamento e limpa o token anterior.',
  })
  reparear(@Param('id') id: string) {
    return this.dispositivos.reparear(id);
  }

  // G1 — endereço do servidor da loja para ESTE totem. Vazio/nulo devolve o aparelho
  // para a nuvem. Vale a partir do próximo pareamento (o totem guarda o que recebeu).
  @Post(':id/servidor')
  @ApiOkResponse({
    description:
      'Define (ou limpa, com apiBase vazio/nulo) o endereço do servidor da loja deste totem.',
  })
  definirServidor(
    @Param('id') id: string,
    @Body() dto: { apiBase?: string | null; caPem?: string | null },
  ) {
    return this.dispositivos.definirServidor(
      id,
      dto?.apiBase ?? null,
      dto?.caPem ?? null,
    );
  }

  @Post(':id/maquininha')
  @ApiOkResponse({
    description:
      'Vincula (ou desvincula, com pointDeviceId vazio/nulo) a maquininha Point deste totem.',
  })
  vincularMaquininha(
    @Param('id') id: string,
    @Body() dto: { pointDeviceId?: string | null },
  ) {
    return this.dispositivos.vincularMaquininha(id, dto.pointDeviceId ?? null);
  }
}
