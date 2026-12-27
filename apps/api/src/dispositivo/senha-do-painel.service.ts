import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant-context';
import {
  resumirSenha,
  senhaFacil,
  type ResumoDaSenha,
} from './senha-do-painel';

/** O que o painel web mostra: se a loja tem a senha dela e desde quando. */
export interface SituacaoDaSenha {
  definida: boolean;
  em: Date | null;
}

/**
 * A senha que abre o painel do totem, uma por loja. O gerente a define aqui; quem confere é o totem,
 * com o resumo que recebe na sincronização. O resumo vai SÓ ao totem: são 6 números, e quem o tivesse
 * na mão acharia a senha testando todas.
 */
@Injectable()
export class SenhaDoPainelService {
  private readonly logger = new Logger(SenhaDoPainelService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  async situacao(): Promise<SituacaoDaSenha> {
    const s = await this.prisma.senhaDoPainel.findFirst({
      select: { definidaEm: true },
    });
    return { definida: s !== null, em: s?.definidaEm ?? null };
  }

  async definir(senha: string): Promise<SituacaoDaSenha> {
    if (senhaFacil(senha)) {
      throw new BadRequestException(
        'Essa senha é fácil de adivinhar. Evite sequências, como 123456, e repetições, como 121212.',
      );
    }
    const dados = { ...(await resumirSenha(senha)), definidaEm: new Date() };
    // Sem empresa no contexto, o middleware do Prisma recusa antes de chegar ao banco.
    const tenantId = TenantContext.getTenantId() ?? '';
    await this.prisma.senhaDoPainel.upsert({
      where: { tenantId },
      create: { tenantId, ...dados },
      update: dados,
    });
    await this.auditoria.registrar({
      acao: 'dispositivo.senha_painel',
      recurso: 'dispositivo',
    });
    return { definida: true, em: dados.definidaEm };
  }

  /**
   * O que vai na sincronização do totem. `senha: null` = a loja não definiu a dela. Sem conseguir ler,
   * devolve `undefined`: a resposta sai sem o campo, o totem fica com a que já tinha e o cardápio não para.
   */
  async paraOTotem(): Promise<{ senha: ResumoDaSenha | null } | undefined> {
    try {
      const senha = await this.prisma.senhaDoPainel.findFirst({
        select: { sal: true, iteracoes: true, resumo: true },
      });
      return { senha };
    } catch (e) {
      this.logger.error(
        `senha do painel não foi ao totem: ${e instanceof Error ? e.message : String(e)}`,
      );
      return undefined;
    }
  }
}
