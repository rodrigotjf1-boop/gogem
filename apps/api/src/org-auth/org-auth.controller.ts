import {
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Post,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { OrgLoginDto, OrgMfaConfirmarDto } from './dto/org-login.dto';
import { OrgAuthGuard } from './org-auth.guard';
import { OrgAuthService, type OrgCadastroCtx } from './org-auth.service';
import { OrgCadastroGuard } from './org-cadastro.guard';
import type { OrgAuthUser } from './org-jwt.strategy';

/**
 * Console da Distribuição — autenticação da ORGANIZAÇÃO (DMS), separada do
 * login do cliente. Base `/org`.
 *
 * AG0 (16/12/2026): a entrada tem a trava por conta (A21) e o segundo fator
 * OBRIGATÓRIO (A22): sem o app autenticador cadastrado, a senha certa devolve
 * o token do cadastro, que só `auth/mfa/iniciar` e `auth/mfa/confirmar`
 * aceitam; o código confirmado já abre a sessão.
 */
@ApiTags('org')
@Controller('org')
export class OrgAuthController {
  constructor(private readonly service: OrgAuthService) {}

  // O limite por endereço (10/min, o do login da loja) segura o volume; a trava
  // por conta segura quem troca de endereço.
  @Post('auth/login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  login(@Body() dto: OrgLoginDto, @Req() req: { ip?: string }) {
    return this.service.login(dto, req.ip);
  }

  @Post('auth/mfa/iniciar')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(OrgCadastroGuard)
  mfaIniciar(@Req() req: { orgCadastro?: OrgCadastroCtx }) {
    return this.service.mfaIniciar(req.orgCadastro as OrgCadastroCtx);
  }

  @Post('auth/mfa/confirmar')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(OrgCadastroGuard)
  mfaConfirmar(
    @Body() dto: OrgMfaConfirmarDto,
    @Req() req: { orgCadastro?: OrgCadastroCtx; ip?: string },
  ) {
    return this.service.mfaConfirmar(
      req.orgCadastro as OrgCadastroCtx,
      dto.codigo,
      req.ip,
    );
  }

  @Get('me')
  @UseGuards(OrgAuthGuard)
  async me(@Req() req: { user?: OrgAuthUser }) {
    const u = req.user as OrgAuthUser;
    const user = await this.service.porId(u.orgUserId);
    if (!user)
      throw new NotFoundException('Usuário da organização não encontrado.');
    return user;
  }
}
