import { Logger } from '@nestjs/common';

import { PERMISSAO_DO_MISTER } from './avisos-ao-mister.regras';
import { lerConfigDoClique, PERMISSOES_DO_TOTEM } from './regem-clique.regras';

const logger = new Logger('DmsIdDoGogem');

/**
 * O TOKEN DO DMS ID do GoGeM para o Regem (Hub DMS, F6, plano "Clique GoGeM → Regem"): o
 * aplicativo do GoGeM no DMS ID pede o token por `client_credentials`, com o recurso do Regem e
 * as permissões do totem, e o guarda. Pedidos ao mesmo tempo viram UM pedido ao DMS ID. O segredo
 * do aplicativo fica só na configuração do servidor; nunca em log nem erro.
 *
 * O token se renova na METADE da vida, por trás: quem chama usa o guardado e não espera. Antes ele
 * só era trocado no último minuto, dentro da compra de um cliente, e o DMS ID fora do ar naquele
 * minuto parava os totens com uma credencial que ainda valia.
 */
export class ErroDoDmsId extends Error {
  constructor(
    readonly status: number,
    motivo: string,
  ) {
    super(`O DMS ID não deu o token (${status || 'sem resposta'}): ${motivo}`);
    this.name = 'ErroDoDmsId';
  }
}

type Guardado = {
  chave: string;
  token: string;
  venceEm: number;
  /** Quanto o token vale ao todo: a folga pedida por quem chama nunca passa de um quarto disso. */
  vidaMs: number;
  renovarEm: number;
  /** O Regem recusou este token: tenta outro, mas ele não se joga fora (o 401 pode ser de lá). */
  recusado: boolean;
};

/** O caminho até o Regem: menos que isto e o token venceria na estrada. */
const MARGEM_MS = 5_000;
/** O totem espera 15 s pela conferência inteira; o token é só o começo dela. */
const PRAZO_MS = 5_000;
/** O DMS ID fora do ar não vira um pedido a mais em cada chamada. */
const RENOVAR_DE_NOVO_MS = 60_000;

export class ClienteDmsId {
  private guardado: Guardado | null = null;
  private emCurso: { chave: string; pedido: Promise<string> } | null = null;

  constructor(
    private readonly o: {
      emissor: string;
      aplicativo: string;
      segredo: string;
      recurso: string;
      /** O que o token pode no Regem. Sem dizer, as permissões do totem. */
      permissoes?: readonly string[];
      buscar?: typeof fetch;
      relogio?: () => number;
    },
  ) {}

  private get chave(): string {
    return `${this.o.emissor}\n${this.o.aplicativo}\n${this.o.recurso}`;
  }

  private agora(): number {
    return this.o.relogio ? this.o.relogio() : Date.now();
  }

  /**
   * O token para uma chamada. `precisaValerMs`: quanto ele ainda tem de valer — a conferência feita
   * antes de cobrar pede que ele dure até a venda, minutos depois.
   */
  async token(precisaValerMs = 0): Promise<string> {
    const g = this.guardado?.chave === this.chave ? this.guardado : null;
    if (g && !g.recusado && this.serve(g, precisaValerMs)) {
      if (this.agora() >= g.renovarEm) {
        g.renovarEm = this.agora() + RENOVAR_DE_NOVO_MS;
        this.pedirUmaVez().catch((err: unknown) =>
          logger.warn(
            `Token do DMS ID não renovado (o guardado ainda vale): ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }
      return g.token;
    }
    try {
      return await this.pedirUmaVez();
    } catch (err) {
      if (!g || !this.serve(g, precisaValerMs)) throw err;
      g.recusado = false; // sem outro para pôr no lugar, é com este que se tenta
      return g.token;
    }
  }

  /** O Regem recusou o token guardado: o próximo pedido tenta outro. */
  esquecer(): void {
    if (this.guardado) this.guardado.recusado = true;
  }

  private serve(g: Guardado, precisaValerMs: number): boolean {
    const folga = Math.max(MARGEM_MS, Math.min(precisaValerMs, g.vidaMs / 4));
    return g.venceEm - this.agora() > folga;
  }

  private pedirUmaVez(): Promise<string> {
    if (this.emCurso?.chave === this.chave) return this.emCurso.pedido;
    const pedido = this.pedir().finally(() => {
      this.emCurso = null;
    });
    this.emCurso = { chave: this.chave, pedido };
    return pedido;
  }

  private async pedir(): Promise<string> {
    const buscar = this.o.buscar ?? fetch;
    // RFC 6749 §2.3.1: o id e o segredo vão codificados antes do Basic.
    const credencial = Buffer.from(
      `${encodeURIComponent(this.o.aplicativo)}:${encodeURIComponent(this.o.segredo)}`,
    ).toString('base64');
    let r: Response;
    try {
      r = await buscar(`${this.o.emissor}/token`, {
        method: 'POST',
        headers: {
          authorization: `Basic ${credencial}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          resource: this.o.recurso,
          scope: (this.o.permissoes ?? PERMISSOES_DO_TOTEM).join(' '),
        }).toString(),
        signal: AbortSignal.timeout(PRAZO_MS),
      });
    } catch {
      throw new ErroDoDmsId(0, 'sem resposta');
    }
    const corpo = (await r.json().catch(() => ({}))) as {
      access_token?: unknown;
      expires_in?: unknown;
      error?: unknown;
    };
    if (!r.ok || typeof corpo.access_token !== 'string') {
      throw new ErroDoDmsId(
        r.status,
        typeof corpo.error === 'string' ? corpo.error.slice(0, 60) : 'recusado',
      );
    }
    const segundos =
      typeof corpo.expires_in === 'number' && corpo.expires_in > 0
        ? corpo.expires_in
        : 300;
    const agora = this.agora();
    const vidaMs = segundos * 1000;
    this.guardado = {
      chave: this.chave,
      token: corpo.access_token,
      venceEm: agora + vidaMs,
      vidaMs,
      renovarEm: agora + vidaMs / 2,
      recusado: false,
    };
    return corpo.access_token;
  }
}

type Montado = { chave: string; cliente: ClienteDmsId | null };
let lido: Montado | null = null;
let lidoDoMister: Montado | null = null;

/**
 * O cliente do DMS ID desta API, montado da configuração do clique (relido só quando o ambiente
 * muda). `null` = o "Conectar pelo Regem" está desligado ou torto (o motivo vai ao log uma vez).
 */
export function clienteDmsIdDoGogem(
  env: Record<string, string | undefined> = process.env,
): ClienteDmsId | null {
  lido = montar(env, lido);
  return lido.cliente;
}

/**
 * O token dos avisos ao Mister, à parte: ele só leva a permissão deles. Num token só, o DMS ID que
 * ainda não conhece essa permissão recusaria também o da venda do totem.
 */
export function clienteDmsIdDoMister(
  env: Record<string, string | undefined> = process.env,
): ClienteDmsId | null {
  lidoDoMister = montar(env, lidoDoMister, [PERMISSAO_DO_MISTER]);
  return lidoDoMister.cliente;
}

function montar(
  env: Record<string, string | undefined>,
  antes: Montado | null,
  permissoes?: readonly string[],
): Montado {
  const chave = [
    env.GOGEM_REGEM_CLIQUE,
    env.GOGEM_REGEM_API_URL,
    env.GOGEM_REGEM_APP_URL,
    env.GOGEM_PAINEL_URL,
    env.DMS_ID_EMISSOR,
    env.DMS_ID_APLICATIVO,
    env.DMS_ID_SEGREDO,
  ].join('\n');
  if (antes?.chave === chave) return antes;
  const c = lerConfigDoClique(env);
  if (!c.ligado && c.motivo) {
    logger.error(`"Conectar pelo Regem" desligado: ${c.motivo}`);
  }
  return {
    chave,
    cliente: c.ligado
      ? new ClienteDmsId({
          emissor: c.emissorDmsId,
          aplicativo: c.aplicativo,
          segredo: c.segredo,
          recurso: c.recurso,
          permissoes,
        })
      : null,
  };
}

/** Só para os testes: esquece o cliente montado (o próximo relê o ambiente). */
export function esquecerClienteDmsId(): void {
  lido = null;
  lidoDoMister = null;
}
