import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';

import { CurrentUser } from '../../auth/current-user.decorator';
import { JwtAuthGuard } from '../../auth/jwt-auth.guard';
import type { AuthenticatedUser } from '../../auth/jwt.strategy';
import { Roles } from '../../auth/roles.decorator';
import { RolesGuard } from '../../auth/roles.guard';
import {
  CnpjDaEmpresaDto,
  LigarGraphDto,
  VoltaDoGraphDto,
} from './dto/graph.dto';
import { GraphCliqueService } from './graph-clique.service';

/**
 * O cartão "DMS Graph" em Integrações (G1 do plano "Criar com IA" do carrossel). A ligação é da
 * EMPRESA inteira; ver a situação é do gerente para cima, e ligar, desligar, pedir permissão e
 * informar o CNPJ são só do presidente (D6 — aqui, no servidor). Tudo pelo tenant da sessão.
 */
@ApiTags('integracoes')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('gerente')
@Controller('integracoes/graph')
export class GraphController {
  constructor(private readonly clique: GraphCliqueService) {}

  /** A situação do cartão: ligada ou não, as permissões e as franquias do mês. Nunca o segredo. */
  @Get()
  situacao(@CurrentUser() user: AuthenticatedUser) {
    return this.clique.situacao(user);
  }

  /** O CNPJ da empresa, informado uma vez na janela de ligar. */
  @Post('cnpj')
  @HttpCode(200)
  @Roles('presidente')
  informarCnpj(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CnpjDaEmpresaDto,
  ) {
    return this.clique.informarCnpj(user, dto.cnpj);
  }

  /** Abre o pedido no Graph e devolve a página de lá ("Ligar", "Ligar de novo" e "Pedir mais"). */
  @Post('ligar')
  @HttpCode(200)
  @Roles('presidente')
  ligar(@CurrentUser() user: AuthenticatedUser, @Body() dto: LigarGraphDto) {
    return this.clique.iniciar(user, dto.pedir);
  }

  /** A volta do Graph: troca o código pela ligação (ou diz por que não ligou). */
  @Post('volta')
  @HttpCode(200)
  @Roles('presidente')
  volta(@CurrentUser() user: AuthenticatedUser, @Body() dto: VoltaDoGraphDto) {
    return this.clique.concluir(user, dto);
  }

  /** Desliga a empresa do Graph (aqui na hora; o Graph é avisado). */
  @Post('desligar')
  @HttpCode(200)
  @Roles('presidente')
  desligar(@CurrentUser() user: AuthenticatedUser) {
    return this.clique.desligar(user);
  }
}
