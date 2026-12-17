import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, type OrgUsuario } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import {
  devolverTentativa,
  gastarTempoDeSenha,
  recusaDoConsoleTravado,
  REGUA_DO_CONSOLE,
  reservarTentativa,
  zerarTentativas,
  type VezDaSenha,
} from '../common/trava-da-senha';
import { PrismaService } from '../prisma/prisma.service';
import { OrgLoginDto } from './dto/org-login.dto';
import { OrgJwtPayload } from './org-jwt.strategy';
import { gerarSegredoBase32, otpauthUri, verificarTotp } from './totp';

/** OrgUsuario sem o hash e sem a chave do app autenticador (o que sai na resposta). */
export type OrgUsuarioPublico = Omit<OrgUsuario, 'senhaHash' | 'totpSecret'>;

export interface OrgAuthResult {
  access_token: string;
  user: OrgUsuarioPublico;
}

/**
 * O que a entrada devolve: a sessão; o pedido do código do app (quem já o cadastrou); ou o token
 * do CADASTRO do app (quem ainda não tem — o segundo fator é obrigatório, AG0 A22).
 */
export type OrgEntrada =
  | OrgAuthResult
  | { mfaRequerido: true }
  | { cadastrarSegundoFator: true; tokenDoCadastro: string };

/**
 * O token do CADASTRO do segundo fator (AG0, A22): a senha certa de quem ainda não tem o app
 * autenticador abre só isto — `auth/mfa/iniciar` e `auth/mfa/confirmar` —, por 5 minutos (o
 * prazo do Regem e do RegemCast). Nenhuma outra rota o aceita: o `OrgJwtStrategy` exige
 * `tipo: 'org'`, e o login da loja exige o `tenant`.
 */
export const TIPO_DO_CADASTRO_2FA = 'org_cadastro_2fa';
export const MINUTOS_DO_CADASTRO_2FA = 5;

/** Quem o token do cadastro deixa passar (o `OrgCadastroGuard` põe em `req.orgCadastro`). */
export interface OrgCadastroCtx {
  orgUserId: string;
  email: string;
}

/**
 * OrgAuthService — login do Console da Distribuição (usuário da organização).
 * `OrgUsuario` é cross-tenant (fora do TENANT_SCOPED_MODELS), então as queries
 * rodam sem contexto de tenant — sem `runAsSystem`. NÃO há cadastro público: o
 * 1º admin da org entra por seed (scripts/seed-org-admin).
 *
 * AG0 (16/12/2026): a trava por conta (A21 — 5 erradas, a senha ou o código do
 * app, travam 15 minutos) e o segundo fator OBRIGATÓRIO (A22): sem o app
 * cadastrado, a senha certa abre só o cadastro dele; com ele, o código sempre.
 */
@Injectable()
export class OrgAuthService {
  private readonly logger = new Logger('OrgAuth');

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async login(dto: OrgLoginDto, ip?: string): Promise<OrgEntrada> {
    const user = await this.prisma.orgUsuario.findUnique({
      where: { email: dto.email },
    });
    // A vez é reservada antes de conferir (AG0, A21). Travada, desligada ou
    // inexistente: a mesma recusa da senha errada, no mesmo tempo de uma
    // conferência — a resposta não diz se a conta existe nem se travou.
    let vez: VezDaSenha | null = null;
    let senhaOk = false;
    if (user?.ativo) {
      vez = await reservarTentativa(
        this.prisma,
        'console',
        user.id,
        REGUA_DO_CONSOLE,
      );
      if (vez.reservou)
        senhaOk = await bcrypt.compare(dto.senha, user.senhaHash);
    }
    if (!vez?.reservou) await gastarTempoDeSenha(dto.senha);
    if (!user || !vez?.reservou || !senhaOk) {
      // A senha errada de uma conta que existe vai à trilha; e-mail inventado, não.
      if (user) {
        const detalhe = vez?.reservou
          ? { motivo: 'senha', erradas: vez.erros, travou: vez.travou }
          : vez
            ? { motivo: 'travada', ate: vez.travadaAte?.toISOString() ?? null }
            : { motivo: 'conta_desligada' };
        await this.auditar(user.id, 'login_falhou', detalhe, ip);
      }
      throw new UnauthorizedException('Credenciais inválidas.');
    }

    // O segundo fator é OBRIGATÓRIO (A22). Sem ele, a senha certa devolve só o
    // token do cadastro. A senha certa não conta como errada (a vez volta), mas
    // também não zera a conta — o código errado que vem depois continua contado.
    if (!user.totpAtivo) {
      await devolverTentativa(this.prisma, 'console', user.id, vez);
      return {
        cadastrarSegundoFator: true,
        tokenDoCadastro: this.tokenDoCadastro(user.id),
      };
    }
    const codigo = (dto.codigo ?? '').trim();
    if (!codigo) {
      await devolverTentativa(this.prisma, 'console', user.id, vez);
      return { mfaRequerido: true };
    }
    if (!verificarTotp(user.totpSecret ?? '', codigo)) {
      await this.auditar(
        user.id,
        'login_falhou',
        { motivo: 'codigo', erradas: vez.erros, travou: vez.travou },
        ip,
      );
      // Quem chegou ao código provou a senha neste pedido: pode saber que esta errada travou.
      if (vez.travou) throw recusaDoConsoleTravado(null);
      throw new UnauthorizedException('Código de verificação inválido.');
    }
    await zerarTentativas(this.prisma, 'console', user.id);
    await this.auditar(user.id, 'login', {}, ip);
    return this.emitir(user);
  }

  /**
   * Quem pode usar o token do cadastro: a conta ativa que AINDA não tem o
   * segundo fator ativo (cadastrado, o token não vale mais).
   */
  async paraCadastrarSegundoFator(id: string): Promise<OrgCadastroCtx | null> {
    const u = await this.prisma.orgUsuario.findFirst({
      where: { id, ativo: true, totpAtivo: false },
      select: { id: true, email: true },
    });
    return u ? { orgUserId: u.id, email: u.email } : null;
  }

  /**
   * Começa o cadastro do app autenticador: uma chave nova (inativa até o código
   * confirmar), o `otpauth://` e a chave para digitar. Só troca a chave de quem
   * AINDA não tem o segundo fator ativo: a ativação noutra aba no meio nunca é
   * desfeita por aqui.
   */
  async mfaIniciar(
    cad: OrgCadastroCtx,
  ): Promise<{ ja: true } | { ja: false; secret: string; uri: string }> {
    const secret = gerarSegredoBase32();
    const r = await this.prisma.orgUsuario.updateMany({
      where: { id: cad.orgUserId, ativo: true, totpAtivo: false },
      data: { totpSecret: secret },
    });
    if (r.count !== 1) return { ja: true };
    return { ja: false, secret, uri: otpauthUri(secret, cad.email) };
  }

  /**
   * Confirma o código do app e ATIVA o segundo fator. O código conta na trava
   * do console (5 erradas, a senha ou o código, travam 15 minutos). Ativa só a
   * chave que acabou de conferir (outra aba trocou a chave no meio → 409, nada
   * ativado), com a trilha na mesma transação, e já abre a sessão do console:
   * senha → cadastrar → código → entrou.
   */
  async mfaConfirmar(
    cad: OrgCadastroCtx,
    codigo: string,
    ip?: string,
  ): Promise<{ ok: true } & OrgAuthResult> {
    const u = await this.prisma.orgUsuario.findFirst({
      where: { id: cad.orgUserId, ativo: true },
    });
    if (!u) throw new UnauthorizedException();
    const secret = u.totpSecret;
    if (!secret) {
      throw new BadRequestException(
        'Comece o cadastro do app autenticador primeiro.',
      );
    }
    const vez = await reservarTentativa(
      this.prisma,
      'console',
      u.id,
      REGUA_DO_CONSOLE,
    );
    if (!vez.reservou) throw recusaDoConsoleTravado(vez.travadaAte);
    if (!verificarTotp(secret, codigo)) {
      await this.auditar(
        u.id,
        'mfa_codigo_errado',
        { erradas: vez.erros, travou: vez.travou },
        ip,
      );
      if (vez.travou) throw recusaDoConsoleTravado(null);
      throw new BadRequestException(
        'Código inválido — confira o app e tente de novo.',
      );
    }
    let ativado: OrgUsuario;
    try {
      ativado = await this.prisma.$transaction(async (tx) => {
        const r = await tx.orgUsuario.updateMany({
          where: { id: u.id, ativo: true, totpSecret: secret },
          data: { totpAtivo: true },
        });
        if (r.count !== 1) {
          throw new ConflictException(
            'A chave do app mudou enquanto você confirmava: entre de novo com a senha e cadastre a chave nova.',
          );
        }
        if (!u.totpAtivo) {
          await tx.orgAuditoria.create({
            data: { orgUsuarioId: u.id, acao: 'mfa_ativado', ip: ip ?? null },
          });
        }
        await tx.orgAuditoria.create({
          data: {
            orgUsuarioId: u.id,
            acao: 'login',
            detalhe: { segundoFatorCadastrado: true },
            ip: ip ?? null,
          },
        });
        return tx.orgUsuario.findUniqueOrThrow({ where: { id: u.id } });
      });
    } catch (e) {
      // O código estava certo: a vez não conta como errada (a chave é que mudou).
      if (e instanceof ConflictException) {
        await devolverTentativa(this.prisma, 'console', u.id, vez);
      }
      throw e;
    }
    await zerarTentativas(this.prisma, 'console', u.id);
    return { ok: true, ...this.emitir(ativado) };
  }

  async porId(id: string): Promise<OrgUsuarioPublico | null> {
    const user = await this.prisma.orgUsuario.findUnique({ where: { id } });
    return user ? this.publico(user) : null;
  }

  private emitir(user: OrgUsuario): OrgAuthResult {
    const payload: OrgJwtPayload = {
      sub: user.id,
      tipo: 'org',
      papel: user.papel,
      email: user.email,
    };
    return { access_token: this.jwt.sign(payload), user: this.publico(user) };
  }

  private tokenDoCadastro(id: string): string {
    return this.jwt.sign(
      { sub: id, tipo: TIPO_DO_CADASTRO_2FA },
      { expiresIn: `${MINUTOS_DO_CADASTRO_2FA}m` },
    );
  }

  /**
   * A trilha do console. Nunca derruba a entrada: uma falha ao gravar a senha
   * errada não pode virar 500 (que diria que a conta existe) — vai ao log.
   */
  private async auditar(
    orgUsuarioId: string,
    acao: string,
    detalhe: Record<string, unknown>,
    ip?: string,
  ): Promise<void> {
    try {
      await this.prisma.orgAuditoria.create({
        data: {
          orgUsuarioId,
          acao,
          detalhe: detalhe as Prisma.InputJsonValue,
          ip: ip ?? null,
        },
      });
    } catch (e) {
      this.logger.warn(
        `trilha do console não gravou (${acao}): ${(e as Error)?.message ?? e}`,
      );
    }
  }

  private publico(user: OrgUsuario): OrgUsuarioPublico {
    const copia = { ...user } as Partial<
      Pick<OrgUsuario, 'senhaHash' | 'totpSecret'>
    > &
      OrgUsuarioPublico;
    delete copia.senhaHash;
    delete copia.totpSecret;
    return copia;
  }
}
