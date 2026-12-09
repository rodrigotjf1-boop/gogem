import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { TenantContext } from '../../tenant/tenant-context';
import { CatalogoPublicacaoService } from '../../catalogo/catalogo-publicacao.service';
import { RegemImportService } from './regem-import.service';
import { RegemAvisosService } from './regem-avisos.service';
import { RegemConfigResolver } from './regem-config.resolver';

const INTERVALO_PADRAO_MIN = 5;
const ATRASO_INICIAL_MS = 30_000;

/**
 * Sincronização periódica Regem→GoGeM (o Regem como "segundo admin"): a cada
 * intervalo, para cada tenant com a integração Regem ativa, puxa o catálogo do
 * Regem e reflete nos produtos JÁ LINKADOS (preço, nome, descrição, pausa) sem
 * ninguém abrir o admin do GoGeM. Republica só quando algo muda.
 *
 * Sem `@nestjs/schedule`: setInterval simples. Desligado em teste
 * (NODE_ENV=test) e quando `REGEM_SYNC_INTERVAL_MIN <= 0`.
 */
@Injectable()
export class RegemSyncPoller implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RegemSyncPoller.name);
  private timer?: ReturnType<typeof setInterval>;
  private rodando = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly imports: RegemImportService,
    private readonly publicacao: CatalogoPublicacaoService,
    private readonly avisos?: RegemAvisosService,
    private readonly resolver?: RegemConfigResolver,
  ) {}

  onModuleInit(): void {
    const min = Number(
      this.config.get<string>('REGEM_SYNC_INTERVAL_MIN') ??
        INTERVALO_PADRAO_MIN,
    );
    if (!Number.isFinite(min) || min <= 0 || process.env.NODE_ENV === 'test') {
      return;
    }
    const ms = min * 60_000;
    this.timer = setInterval(() => void this.tick(), ms);
    // Uma passada logo após o boot assentar (não trava o startup).
    setTimeout(() => void this.tick(), ATRASO_INICIAL_MS).unref?.();
    this.logger.log(`Sync Regem→GoGeM ligado (a cada ${min} min).`);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /**
   * Uma passada: por tenant com Regem ativo, sincroniza os linkados e republica
   * se mudou. Best-effort — a falha de um tenant não derruba os outros.
   */
  async tick(): Promise<void> {
    if (this.rodando) return; // evita sobreposição de execuções
    this.rodando = true;
    try {
      // O `await` DENTRO do runAsSystem mantém o contexto de sistema (ALS) vivo
      // durante a query + middleware do Prisma. Callback síncrono descartaria o
      // contexto antes do Prisma rodar → ForbiddenException (e, como o tick é
      // fire-and-forget, derrubava o processo). Ver DeviceTokenGuard.
      const integracoes = await TenantContext.runAsSystem(async () => {
        const rows = await this.prisma.integracao.findMany({
          where: { tipo: 'regem', ativo: true },
          select: { tenantId: true },
        });
        return rows;
      });
      for (const { tenantId } of integracoes) {
        await TenantContext.run({ tenantId }, async () => {
          try {
            const { alterados } = await this.imports.sincronizarLinkados();
            const conflitos = await this.prisma.catalogoConflito.count({
              where: { status: 'aberto' },
            });
            if (alterados > 0) {
              await this.publicacao.publicar(null);
              this.logger.log(
                `Regem→GoGeM: ${alterados} produto(s) e opção(ões) sincronizado(s) (tenant ${tenantId}).`,
              );
            }
            // F4 — telemetria do espelho: registra o ciclo (só quando há
            // atividade) para o Console da Distribuição. dispositivoId sentinela
            // (o poller é server-side, não um totem).
            if (alterados > 0 || conflitos > 0) {
              const data = {
                dispositivoId: 'espelho-regem',
                nivel: conflitos > 0 ? 'aviso' : 'info',
                mensagem: `Espelho Regem: ${alterados} sincronizado(s), ${conflitos} conflito(s) aberto(s)`,
              } satisfies Omit<
                Prisma.TelemetriaEventoUncheckedCreateInput,
                'tenantId'
              >;
              await this.prisma.telemetriaEvento.create({
                data: data as Prisma.TelemetriaEventoUncheckedCreateInput,
              });
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            this.logger.warn(`Sync Regem falhou (tenant ${tenantId}): ${msg}`);
          }
          // Avisos assinados: religa uma vez por dia o que já está LIGADO com o token atual
          // (o Regem pausa depois de falhas seguidas; um PUT novo religa). Ligar pela primeira
          // vez é só pelo "Testar conexão". Nunca derruba a passada.
          if (this.avisos && this.resolver) {
            try {
              const cfg = await this.resolver.resolve();
              await this.avisos.garantirRegistro(cfg, { soReativar: true });
            } catch {
              /* sem integração completa: nada a religar */
            }
          }
        });
      }
    } catch (err) {
      // Blindagem: o tick é fire-and-forget (setInterval/setTimeout). Uma
      // exceção aqui viraria unhandled rejection e DERRUBARIA a API inteira.
      // Nunca deixa vazar — degrada logando.
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`Poller Regem→GoGeM falhou (ignorado): ${msg}`);
    } finally {
      this.rodando = false;
    }
  }
}
