import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Usuario } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import {
  devolverTentativa,
  gastarTempoDeSenha,
  REGUA_DA_ENTRADA,
  reservarTentativa,
  zerarTentativas,
  type VezDaSenha,
} from '../common/trava-da-senha';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant-context';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { JwtPayload } from './jwt.strategy';

const BCRYPT_ROUNDS = 10;

/** Usuário sem o hash da senha (o que sai na resposta / vai pro token). */
export type UsuarioPublico = Omit<Usuario, 'senhaHash'>;

export interface AuthResult {
  access_token: string;
  user: UsuarioPublico;
}

/**
 * AuthService — cadastro, login e emissão de JWT (espelha o Regem).
 *
 * register/login rodam sob `TenantContext.runAsSystem`: são operações de
 * bootstrap que precedem o contexto de tenant (register cria o 1º tenant;
 * login busca o usuário por e-mail globalmente). Por isso o `tenantId` é
 * sempre fornecido à mão nos dados/where — o escape hatch não relaxa o
 * isolamento, apenas dispensa a exigência de contexto.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async register(dto: RegisterDto): Promise<AuthResult> {
    const senhaHash = await bcrypt.hash(dto.senha, BCRYPT_ROUNDS);

    const usuario = await TenantContext.runAsSystem(async () => {
      const tenant = await this.prisma.tenant.create({
        data: { nome: dto.empresa },
      });
      // tenantId explícito: create de modelo escopado dentro do escape hatch.
      return this.prisma.usuario.create({
        data: {
          tenantId: tenant.id,
          nome: dto.nome,
          email: dto.email,
          senhaHash,
          papel: 'presidente',
        },
      });
    });

    return this.emitir(usuario);
  }

  async login(dto: LoginDto): Promise<AuthResult> {
    // O e-mail é único POR TENANT (não global) → o MESMO e-mail pode existir em
    // várias lojas. Buscamos TODOS os registros e casamos pela senha, pra logar
    // na conta certa (findFirst pegaria um arbitrário e falharia com a senha do
    // outro tenant). Busca global: login ainda não tem tenant no contexto — o
    // `await` DENTRO do runAsSystem mantém o AsyncLocalStorage vivo durante a
    // query (callback síncrono descartaria o contexto e o middleware derruba).
    const usuarios = await TenantContext.runAsSystem(async () => {
      return this.prisma.usuario.findMany({ where: { email: dto.email } });
    });

    // A TRAVA DA CONTA (AG0, A21): 10 senhas erradas seguidas travam a conta
    // por 15 minutos, contadas na CONTA e não no endereço de quem chama. A vez
    // de cada conta do e-mail é reservada ANTES de conferir; travada, a senha
    // nem é conferida nela. A chave é o id de cada conta — nunca o e-mail:
    // qualquer um cadastra uma loja com o e-mail de outra pessoa, e o acerto na
    // conta dele zeraria a contagem da conta da vítima.
    const vezes = new Map<string, VezDaSenha>();
    for (const u of usuarios) {
      vezes.set(
        u.id,
        await reservarTentativa(this.prisma, 'entrada', u.id, REGUA_DA_ENTRADA),
      );
    }

    let autenticado: Usuario | null = null;
    let conferidas = 0;
    for (const u of usuarios) {
      if (!vezes.get(u.id)?.reservou) continue;
      conferidas++;
      if (await bcrypt.compare(dto.senha, u.senhaHash)) {
        autenticado = u;
        break;
      }
    }
    // A conta travada (e o e-mail sem conta) responde no tempo de uma errada:
    // sem isso, a resposta mais rápida diria que a conta existe ou travou.
    const semConferir =
      usuarios.length === 0 ? 1 : usuarios.length - conferidas;
    if (!autenticado) {
      for (let i = 0; i < semConferir; i++) await gastarTempoDeSenha(dto.senha);
      // Mensagem genérica: não revela se o e-mail existe nem se travou.
      throw new UnauthorizedException('Credenciais inválidas.');
    }

    // O acerto zera a conta. As outras contas do mesmo e-mail tiveram a vez
    // reservada, mas esta tentativa é a senha CERTA de outra conta da mesma
    // pessoa: a vez delas volta (quem a repete só repete a senha que já sabe).
    await zerarTentativas(this.prisma, 'entrada', autenticado.id);
    for (const [id, vez] of vezes) {
      if (id !== autenticado.id) {
        await devolverTentativa(this.prisma, 'entrada', id, vez);
      }
    }

    return this.emitir(autenticado);
  }

  /** Assina o JWT e devolve o usuário sem o hash. */
  private emitir(usuario: Usuario): AuthResult {
    const payload: JwtPayload = {
      sub: usuario.id,
      tenant: usuario.tenantId,
      papel: usuario.papel,
      email: usuario.email,
    };
    // Remove o hash antes de expor o usuário.
    const user = { ...usuario } as Partial<Pick<Usuario, 'senhaHash'>> &
      UsuarioPublico;
    delete user.senhaHash;
    return { access_token: this.jwt.sign(payload), user };
  }
}
