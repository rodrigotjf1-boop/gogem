import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  OrgAuthService,
  TIPO_DO_CADASTRO_2FA,
  type OrgCadastroCtx,
} from './org-auth.service';

/**
 * As DUAS rotas do cadastro do segundo fator (`auth/mfa/iniciar` e `auth/mfa/confirmar` — AG0,
 * A22): aceitam só o token do cadastro, que a senha certa devolve a quem ainda não tem o app
 * autenticador — e só enquanto a conta estiver ativa e sem o segundo fator. Nenhuma outra rota usa
 * esta guarda, e nenhuma outra guarda aceita este token. Põe `req.orgCadastro`.
 */
@Injectable()
export class OrgCadastroGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly service: OrgAuthService,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      orgCadastro?: OrgCadastroCtx;
    }>();
    const h = req.headers['authorization'] ?? '';
    if (!h.startsWith('Bearer ')) throw new UnauthorizedException();
    let payload: { sub?: string; tipo?: string };
    try {
      payload = await this.jwt.verifyAsync(h.slice(7));
    } catch {
      throw new UnauthorizedException();
    }
    if (payload?.tipo !== TIPO_DO_CADASTRO_2FA || !payload.sub) {
      throw new UnauthorizedException();
    }
    const cad = await this.service.paraCadastrarSegundoFator(payload.sub);
    if (!cad) throw new UnauthorizedException();
    req.orgCadastro = cad;
    return true;
  }
}
