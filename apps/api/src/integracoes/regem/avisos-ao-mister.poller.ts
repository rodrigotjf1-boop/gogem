import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';

import { avisosAoMisterLigados } from './avisos-ao-mister.regras';
import { AvisosAoMisterService } from './avisos-ao-mister.service';

const INTERVALO_MS = 2 * 60_000;
const ATRASO_INICIAL_MS = 30_000;

/**
 * A rotina dos avisos ao Mister. A volta é curta porque o relógio recomeça a cada deploy; a hora do
 * último envio de cada aviso está no banco. Sem `AVISOS_AO_MISTER=1` ela nem começa.
 */
@Injectable()
export class AvisosAoMisterPoller implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('AvisosAoMister');
  private timer?: ReturnType<typeof setInterval>;
  private primeira?: ReturnType<typeof setTimeout>;

  constructor(private readonly avisos: AvisosAoMisterService) {}

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test' || !avisosAoMisterLigados()) return;
    this.timer = setInterval(() => void this.tick(), INTERVALO_MS);
    this.primeira = setTimeout(() => void this.tick(), ATRASO_INICIAL_MS);
    this.timer.unref?.();
    this.primeira.unref?.();
    this.logger.log('Avisos ao Mister ligados (a cada 2 min).');
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.primeira) clearTimeout(this.primeira);
  }

  private async tick(): Promise<void> {
    await this.avisos
      .volta()
      .catch((e: unknown) =>
        this.logger.warn(
          `a volta dos avisos ao Mister falhou: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
  }
}
