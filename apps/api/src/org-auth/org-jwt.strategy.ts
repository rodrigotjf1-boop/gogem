import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Payload do JWT da ORGANIZAÇÃO. `tipo: 'org'` separa do token do cliente (que
 * carrega `tenant`) — um token de cliente NUNCA passa por aqui (e vice-versa).
 */
export interface OrgJwtPayload {
  sub: string; // orgUsuarioId
  tipo: 'org';
  papel: string;
  email: string;
}

/** Usuário org resolvido do token → `req.user` nas rotas do console. */
export interface OrgAuthUser {
  orgUserId: string;
  papel: string;
  email: string;
}

/**
 * OrgJwtStrategy — estratégia passport nomeada 'org-jwt', separada da 'jwt' do
 * cliente. Reusa o mesmo `JWT_SECRET`, mas só aceita tokens com `tipo: 'org'`.
 *
 * AG0 (A22): toda rota do console exige, a cada pedido, a conta ATIVA e com o
 * segundo fator ATIVO — a sessão de quem foi desligado deixa de valer na hora, e
 * a de antes do segundo fator obrigatório também (entra de novo e cadastra).
 */
@Injectable()
export class OrgJwtStrategy extends PassportStrategy(Strategy, 'org-jwt') {
  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    const secret = config.get<string>('JWT_SECRET');
    if (!secret) {
      throw new Error('JWT_SECRET não configurado (ver .env.example).');
    }
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: secret,
    });
  }

  async validate(payload: OrgJwtPayload): Promise<OrgAuthUser> {
    if (payload?.tipo !== 'org' || !payload?.sub) {
      throw new UnauthorizedException('Token não é da organização.');
    }
    const u = await this.prisma.orgUsuario.findFirst({
      where: { id: payload.sub, ativo: true, totpAtivo: true },
      select: { id: true, papel: true, email: true },
    });
    if (!u) {
      throw new UnauthorizedException(
        'Entre de novo no console (com o app autenticador).',
      );
    }
    return { orgUserId: u.id, papel: u.papel, email: u.email };
  }
}
