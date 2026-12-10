import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';

import { decifrar } from '../../common/cifra';
import { ClienteDmsId, ClienteMcp, ErroMcp } from '../../dms/integracao-dms';
import {
  chaveDosSegredos,
  contextoDoSegredo,
  type DonoDoSegredo,
} from '../../integracao/segredos';
import { PrismaService } from '../../prisma/prisma.service';
import {
  lerCapacidades,
  lerConfigDoGraph,
  PERMISSOES_DO_GRAPH,
  type Capacidades,
  type ConfigDoGraph,
} from './graph.regras';

type Ligado = Extract<ConfigDoGraph, { ligado: true }>;

/** De quem é o segredo da ligação (o contexto da cifra): a empresa, no conector `graph`. */
export const donoDaLigacao = (tenantId: string): DonoDoSegredo => ({
  tenantId,
  unidadeId: null,
  tipo: 'graph',
});
export const CAMPO_DA_LIGACAO = 'ligacao';

export type LeituraDasCapacidades =
  | { ok: true; capacidades: Capacidades }
  | {
      ok: false;
      motivo: 'ligacao-desfeita' | 'indisponivel' | 'fora-do-formato' | 'erro';
    };

const PRAZO_DAS_CAPACIDADES_MS = 8_000;
/**
 * A versão da integração do GoGeM com o Graph, dita no cabeçalho do cliente MCP (o registro de
 * chamadas de lá mostra). Sobe quando o GoGeM passa a usar outra coisa da porta (G2, G3).
 */
const VERSAO_DO_CLIENTE = '2';

/**
 * A PORTA DO DMS GRAPH no GoGeM (G1): o cliente MCP com o token do DMS ID do aplicativo do GoGeM
 * (destino = o endereço da porta) e o segredo da ligação viva da empresa. A G2 e a G3 chamam as
 * ferramentas de imagem e vídeo por aqui. O Graph diz que a ligação foi desfeita do lado dele (o
 * `ligacao` do pacote) = a ligação sai aqui também, marcada `graph`.
 */
@Injectable()
export class GraphPortaService {
  private readonly logger = new Logger('DmsGraph');
  /** A rede (o DMS ID e a porta). O teste troca. */
  buscar: typeof fetch = (...a) => fetch(...a);
  private dmsId: { chave: string; cliente: ClienteDmsId } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  config(): ConfigDoGraph {
    return lerConfigDoGraph(process.env);
  }

  /** O cliente do DMS ID desta configuração (o token fica guardado até perto de vencer). */
  clienteDoDmsId(cfg: Ligado): ClienteDmsId {
    const chave = [
      cfg.emissor,
      cfg.aplicativo,
      createHash('sha256').update(cfg.segredo).digest('hex'),
    ].join('|');
    if (this.dmsId?.chave !== chave) {
      this.dmsId = {
        chave,
        cliente: new ClienteDmsId({
          emissor: cfg.emissor,
          aplicativo: cfg.aplicativo,
          segredo: cfg.segredo,
          buscar: (...a) => this.buscar(...a),
        }),
      };
    }
    return this.dmsId.cliente;
  }

  /** O token do DMS ID para a porta do Graph (o 401 de lá pede outro com `esquecerToken`). */
  token(cfg: Ligado): Promise<string> {
    return this.clienteDoDmsId(cfg).token(cfg.endereco, PERMISSOES_DO_GRAPH);
  }

  esquecerToken(cfg: Ligado): void {
    this.clienteDoDmsId(cfg).esquecer(cfg.endereco, PERMISSOES_DO_GRAPH);
  }

  /** A ligação viva da empresa (uma só — índice único parcial), ou null. */
  ligacaoViva(tenantId: string) {
    return this.prisma.graphLigacao.findFirst({
      where: { tenantId, revogadaEm: null },
    });
  }

  /** O segredo da ligação, aberto. Null = a chave dos segredos falta ou não abre (o motivo vai ao log). */
  abrirSegredo(tenantId: string, cifrado: string): string | null {
    const chave = chaveDosSegredos();
    const claro = chave
      ? decifrar(
          cifrado,
          chave,
          contextoDoSegredo(donoDaLigacao(tenantId), CAMPO_DA_LIGACAO),
        )
      : null;
    if (claro === null) {
      this.logger.error(
        `A ligação do DMS Graph da empresa ${tenantId} ${chave ? 'não abre com a chave atual' : 'está cifrada e a chave não está definida'}.`,
      );
    }
    return claro;
  }

  /** O cliente da porta com a ligação. Uma tentativa por padrão: quem chama decide repetir. */
  cliente(
    cfg: Ligado,
    segredo: string,
    prazoMs: number,
    tentativas = 1,
  ): ClienteMcp {
    return new ClienteMcp({
      endereco: cfg.endereco,
      recurso: cfg.endereco,
      permissoes: PERMISSOES_DO_GRAPH,
      dmsId: this.clienteDoDmsId(cfg),
      ligacao: segredo,
      cliente: { nome: 'gogem', versao: VERSAO_DO_CLIENTE },
      buscar: (...a) => this.buscar(...a),
      tentativas,
      tempoLimiteMs: prazoMs,
    });
  }

  /** O Graph desfez a ligação: sai aqui também (só se ainda for a viva que a chamada usou). */
  async marcarDesligadaPeloGraph(
    tenantId: string,
    ligacaoId: string,
  ): Promise<void> {
    await this.prisma.graphLigacao.updateMany({
      where: { id: ligacaoId, tenantId, revogadaEm: null },
      data: { revogadaEm: new Date(), revogadaOrigem: 'graph' },
    });
  }

  /**
   * O que a ligação pode agora (a ferramenta `capacidades`, que só lê e não gasta franquia): as
   * permissões e as duas franquias do mês. Nunca lança.
   */
  async capacidades(
    cfg: Ligado,
    tenantId: string,
    ligacao: { id: string; segredoCifrado: string },
  ): Promise<LeituraDasCapacidades> {
    const segredo = this.abrirSegredo(tenantId, ligacao.segredoCifrado);
    if (!segredo) return { ok: false, motivo: 'erro' };
    try {
      const dados = await this.cliente(
        cfg,
        segredo,
        PRAZO_DAS_CAPACIDADES_MS,
      ).chamar('capacidades', {}, { leitura: true });
      const capacidades = lerCapacidades(dados);
      if (!capacidades) {
        this.logger.warn('o DMS Graph respondeu capacidades fora do formato');
        return { ok: false, motivo: 'fora-do-formato' };
      }
      return { ok: true, capacidades };
    } catch (e) {
      if (e instanceof ErroMcp && e.tipo === 'ligacao') {
        await this.marcarDesligadaPeloGraph(tenantId, ligacao.id).catch(
          (falha: unknown) =>
            this.logger.warn(
              `não marquei a ligação desfeita pelo DMS Graph: ${falha instanceof Error ? falha.message.slice(0, 120) : String(falha)}`,
            ),
        );
        return { ok: false, motivo: 'ligacao-desfeita' };
      }
      this.logger.warn(
        `capacidades não respondeu: ${e instanceof ErroMcp ? `${e.tipo} ${e.status || ''} ${e.problema}`.trim() : e instanceof Error ? e.message.slice(0, 120) : 'erro'}`,
      );
      return {
        ok: false,
        motivo:
          e instanceof ErroMcp &&
          ['indisponivel', 'sem-resposta', 'limite'].includes(e.tipo)
            ? 'indisponivel'
            : 'erro',
      };
    }
  }
}
