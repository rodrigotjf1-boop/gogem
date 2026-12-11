import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { TenantContext } from '../../tenant/tenant-context';
import { GraphCriacaoService } from './graph-criacao.service';
import { GraphPortaService } from './graph-porta.service';

const INTERVALO_PADRAO_S = 30;
const ATRASO_INICIAL_MS = 45_000;
/** As empresas olhadas por passada (as de vídeo mais antigo primeiro). */
const EMPRESAS_POR_PASSADA = 20;
/** Só o que pode voltar: o link do Graph vence em 24 h. */
const JANELA_MS = 26 * 3_600_000;

/**
 * Os vídeos do "Criar com IA" (G3) rodam por fora no DMS Graph, de meio minuto a alguns minutos. O
 * painel consulta enquanto está aberto (a leitura da lista); esta rotina garante que o vídeo PAGO
 * chegue ao armazenamento do GoGeM mesmo com o painel fechado, antes do link do Graph vencer (24 h).
 *
 * Sem `@nestjs/schedule`: setInterval simples, como o `RegemSyncPoller`. Desligada em teste
 * (NODE_ENV=test), com o Graph desligado e com `GOGEM_GRAPH_VIDEO_INTERVALO_S <= 0`. A consulta de
 * cada vídeo pega a vez numa gravação condicional: a rotina e a lista nunca consultam o mesmo juntas.
 */
@Injectable()
export class GraphVideoPoller implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('DmsGraph');
  private timer?: ReturnType<typeof setInterval>;
  private rodando = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly porta: GraphPortaService,
    private readonly criacoes: GraphCriacaoService,
  ) {}

  onModuleInit(): void {
    const s = Number(
      process.env.GOGEM_GRAPH_VIDEO_INTERVALO_S ?? INTERVALO_PADRAO_S,
    );
    if (
      !Number.isFinite(s) ||
      s <= 0 ||
      process.env.NODE_ENV === 'test' ||
      !this.porta.config().ligado
    ) {
      return;
    }
    this.timer = setInterval(() => void this.passada(), s * 1000);
    setTimeout(() => void this.passada(), ATRASO_INICIAL_MS).unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Uma passada: as empresas com vídeo em andamento, cada uma no próprio contexto. Nunca lança. */
  async passada(): Promise<void> {
    if (this.rodando) return;
    this.rodando = true;
    try {
      const desde = new Date(Date.now() - JANELA_MS);
      const empresas = await TenantContext.runAsSystem(async () => {
        const linhas = await this.prisma.graphCriacao.findMany({
          where: {
            situacao: 'criando',
            tipo: 'video',
            etapa: { not: null },
            descartadaEm: null,
            criadaEm: { gte: desde },
          },
          orderBy: { criadaEm: 'asc' },
          distinct: ['tenantId'],
          take: EMPRESAS_POR_PASSADA,
          select: { tenantId: true },
        });
        return linhas;
      });
      for (const { tenantId } of empresas) {
        await TenantContext.run({ tenantId }, async () => {
          try {
            await this.criacoes.atualizarEmAndamento(tenantId);
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            this.logger.warn(`vídeos da empresa ${tenantId}: ${msg}`);
          }
        });
      }
    } catch (e) {
      // a passada é fire-and-forget: uma exceção aqui derrubaria a API inteira
      const msg = e instanceof Error ? e.message : String(e);
      this.logger.error(`rotina dos vídeos do DMS Graph falhou: ${msg}`);
    } finally {
      this.rodando = false;
    }
  }
}
