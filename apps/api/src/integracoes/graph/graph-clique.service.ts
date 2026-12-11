import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AuditoriaService } from '../../auditoria/auditoria.service';
import { cifrar, decifrar } from '../../common/cifra';
import { chaveDosSegredos, contextoDoSegredo } from '../../integracao/segredos';
import { PrismaService } from '../../prisma/prisma.service';
import { gerarPedido, hashDoEstado } from '../regem/regem-clique.regras';
import {
  CAMPO_DA_LIGACAO,
  donoDaLigacao,
  GraphPortaService,
} from './graph-porta.service';
import {
  cnpjValido,
  codigoValido,
  escopoDoPedido,
  estadoValido,
  fraseDaVolta,
  numeroValido,
  permissoesDaTroca,
  RECURSOS_DO_GRAPH,
  segredoValido,
  urlDaPagina,
  type Capacidades,
  type ConfigDoGraph,
  type MotivoDaVolta,
  type RecursoDoGraph,
} from './graph.regras';

type Ligado = Extract<ConfigDoGraph, { ligado: true }>;

export interface QuemLiga {
  userId: string;
  tenantId: string;
  email: string;
  papel: string;
}

/** O que o cartão "DMS Graph" de Integrações mostra (protótipo, aba Integrações). Nunca o segredo. */
export interface SituacaoDoGraph {
  /** O cartão aparece: a distribuição ligou o Graph neste servidor (configuração e chave dos segredos). */
  disponivel: boolean;
  /** Só o presidente liga, desliga e pede permissão (D6). */
  podeLigar: boolean;
  /** Sem CNPJ válido, a janela pede ao presidente antes de ligar. */
  empresaTemCnpj: boolean;
  recursos: readonly RecursoDoGraph[];
  ligacao: null | {
    contaNome: string | null;
    desde: string;
    por: string | null;
    permissoes: string[];
    ultimoUso: string | null;
  };
  /** A ligação foi desfeita do lado do Graph: quando. O cartão avisa e oferece ligar de novo. */
  desligadaPeloGraphEm: string | null;
  /** O que o Graph diz agora (as permissões e as franquias do mês). Null = sem ligação. */
  capacidades:
    null | ({ lida: true } & Capacidades) | { lida: false; mensagem: string };
}

export type VoltaDoGraph =
  | { ligada: true; contaNome: string | null; permissoes: string[] }
  | { ligada: false; mensagem: string; continuaLigada: boolean | null };

const VALIDADE_DO_PEDIDO_S = 600;
const CAMPO_DO_VERIFICADOR = 'clique:verificador';
const SO_O_PRESIDENTE =
  'Só o presidente da empresa liga, desliga e pede permissão ao DMS Graph.';
const NAO_DISPONIVEL =
  'O DMS Graph ainda não está disponível neste servidor. Avise o suporte do GoGeM.';

/** O nome do problema do Padrão (`type` do `problem+json`), ou ''. */
function problemaDoCorpo(corpo: unknown): string {
  const t = (corpo as { type?: unknown } | null)?.type;
  return typeof t === 'string' ? (t.split('/').pop() ?? '').slice(0, 60) : '';
}

/**
 * O CLIQUE GOGEM → DMS GRAPH (G1 do plano "Criar com IA" do carrossel; migration
 * `20261210000000_graph_ligacao`). O GoGeM empurra o pedido ao Graph
 * (`POST /v1/dms-id/autorizacao/pedido`, com o token do DMS ID, o CNPJ e o id da empresa), o
 * presidente autoriza na página do Graph e, na volta, o GoGeM troca o código pelo segredo da
 * ligação (`/token`), guardado CIFRADO. Desligar avisa o Graph (`DELETE /v1/dms-id/ligacao`). A
 * ligação é da EMPRESA (vale para todas as lojas); só o presidente liga e desliga (D6). Respostas
 * nunca são 401 (o painel trataria como sessão caída).
 */
@Injectable()
export class GraphCliqueService {
  private readonly logger = new Logger('LigarDmsGraph');

  constructor(
    private readonly prisma: PrismaService,
    private readonly porta: GraphPortaService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** A configuração pronta e a chave dos segredos, ou 503 com o motivo no log. */
  private exigir(): { cfg: Ligado; chave: Buffer } {
    const cfg = this.porta.config();
    const chave = chaveDosSegredos();
    if (!cfg.ligado || !chave) {
      if (!cfg.ligado && cfg.motivo) {
        this.logger.error(`DMS Graph desligado: ${cfg.motivo}`);
      }
      throw new ServiceUnavailableException(NAO_DISPONIVEL);
    }
    return { cfg, chave };
  }

  private exigirPresidente(quem: QuemLiga): void {
    if (quem.papel !== 'presidente')
      throw new ForbiddenException(SO_O_PRESIDENTE);
  }

  /**
   * Uma chamada às rotas do clique do Graph com o token do DMS ID. Só à origem da configuração e
   * sem seguir redirecionamento: o token não vai a outro endereço. No 401, outro token, uma vez.
   */
  private async chamar(
    cfg: Ligado,
    caminho: string,
    corpo: Record<string, string> | null,
    metodo: 'POST' | 'DELETE' = 'POST',
    cabecalhos: Record<string, string> = {},
  ): Promise<{ status: number; corpo: Record<string, unknown> | null }> {
    for (let vez = 0; ; vez++) {
      let token: string;
      try {
        token = await this.porta.token(cfg);
      } catch (e) {
        this.logger.error(
          `O DMS ID não deu o token para o DMS Graph: ${e instanceof Error ? e.message : String(e)}`,
        );
        throw new ServiceUnavailableException(
          'O GoGeM ainda não está liberado para pedir ao DMS Graph. Avise o suporte do GoGeM.',
        );
      }
      let r: Response;
      try {
        r = await this.porta.buscar(new URL(caminho, cfg.origem).href, {
          method: metodo,
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            ...(corpo ? { 'content-type': 'application/json' } : {}),
            ...cabecalhos,
          },
          body: corpo ? JSON.stringify(corpo) : undefined,
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new ServiceUnavailableException(
          'O DMS Graph não respondeu agora. Tente de novo em instantes.',
        );
      }
      if (r.status === 401 && vez === 0 && !cabecalhos['dms-ligacao']) {
        this.porta.esquecerToken(cfg);
        continue;
      }
      const lido = (await r.json().catch(() => null)) as Record<
        string,
        unknown
      > | null;
      return { status: r.status, corpo: lido };
    }
  }

  // ───────────────────────────── a situação ─────────────────────────────

  async situacao(quem: QuemLiga): Promise<SituacaoDoGraph> {
    const cfg = this.porta.config();
    const base: SituacaoDoGraph = {
      disponivel: cfg.ligado && chaveDosSegredos() !== null,
      podeLigar: quem.papel === 'presidente',
      empresaTemCnpj: false,
      recursos: RECURSOS_DO_GRAPH,
      ligacao: null,
      desligadaPeloGraphEm: null,
      capacidades: null,
    };
    if (!cfg.ligado || !base.disponivel) return base;
    const [tenant, viva] = await Promise.all([
      this.prisma.tenant.findUnique({
        where: { id: quem.tenantId },
        select: { cnpj: true },
      }),
      this.porta.ligacaoViva(quem.tenantId),
    ]);
    const comCnpj = { ...base, empresaTemCnpj: cnpjValido(tenant?.cnpj) };
    if (!viva) {
      return {
        ...comCnpj,
        desligadaPeloGraphEm: await this.desligadaPeloGraphEm(quem.tenantId),
      };
    }
    const lida = await this.porta.capacidades(cfg, quem.tenantId, viva);
    if (!lida.ok && lida.motivo === 'ligacao-desfeita') {
      return { ...comCnpj, desligadaPeloGraphEm: new Date().toISOString() };
    }
    const iso = (d: Date | null) => (d ? d.toISOString() : null);
    return {
      ...comCnpj,
      ligacao: {
        contaNome: viva.contaNome,
        desde: viva.criadaEm.toISOString(),
        por: viva.criadaPorNome,
        permissoes: permissoesDaTroca(viva.permissoes),
        ultimoUso: iso(viva.ultimoUsoEm),
      },
      capacidades: lida.ok
        ? { lida: true, ...lida.capacidades }
        : {
            lida: false,
            mensagem:
              lida.motivo === 'indisponivel'
                ? 'O DMS Graph não respondeu agora: as franquias aparecem quando ele voltar.'
                : 'Não deu para ler as franquias no DMS Graph agora.',
          },
    };
  }

  /** A última ligação desta empresa, se foi o Graph que a desfez: quando. */
  private async desligadaPeloGraphEm(tenantId: string): Promise<string | null> {
    const ultima = await this.prisma.graphLigacao.findFirst({
      where: { tenantId, revogadaEm: { not: null } },
      orderBy: { revogadaEm: 'desc' },
      select: { revogadaEm: true, revogadaOrigem: true },
    });
    return ultima?.revogadaOrigem === 'graph' && ultima.revogadaEm
      ? ultima.revogadaEm.toISOString()
      : null;
  }

  // ───────────────────────────── o CNPJ ─────────────────────────────

  /**
   * O presidente informa o CNPJ da empresa UMA vez, na janela de ligar: a conta da empresa no
   * Graph nasce e é achada por ele. Já informado (outro) = 409; o mesmo = nada muda.
   */
  async informarCnpj(
    quem: QuemLiga,
    bruto: unknown,
  ): Promise<{ empresaTemCnpj: true }> {
    this.exigirPresidente(quem);
    const cnpj = String(bruto ?? '').replace(/\D/g, '');
    if (!cnpjValido(cnpj)) {
      throw new BadRequestException(
        'Confira o CNPJ: os 14 números, com os dois dígitos do fim certos.',
      );
    }
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: quem.tenantId },
      select: { cnpj: true },
    });
    if (cnpjValido(tenant?.cnpj)) {
      if (tenant?.cnpj === cnpj) return { empresaTemCnpj: true };
      throw new ConflictException(
        'O CNPJ desta empresa já está informado. Para trocar, fale com o suporte do GoGeM.',
      );
    }
    await this.prisma.tenant.update({
      where: { id: quem.tenantId },
      data: { cnpj },
    });
    await this.auditoria.registrar({
      acao: 'empresa.cnpj.informar',
      recurso: 'tenant',
      recursoId: quem.tenantId,
      detalhe: { origem: 'ligar o DMS Graph' },
    });
    return { empresaTemCnpj: true };
  }

  // ───────────────────────────── ligar ─────────────────────────────

  /**
   * Empurra o pedido ao Graph e devolve a página de lá. Toda recusa vem ANTES de gravar. `pedir` =
   * as opcionais do "Pedir mais": vai o conjunto inteiro (o que a ligação tem e o novo), porque o
   * Graph troca as permissões pelo que veio.
   */
  async iniciar(quem: QuemLiga, pedir: unknown): Promise<{ url: string }> {
    this.exigirPresidente(quem);
    const { cfg, chave } = this.exigir();
    const viva = await this.porta.ligacaoViva(quem.tenantId);
    const conjunto = escopoDoPedido(
      viva ? permissoesDaTroca(viva.permissoes) : null,
      pedir,
    );
    if ('erro' in conjunto) throw new BadRequestException(conjunto.erro);
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: quem.tenantId },
      select: { nome: true, cnpj: true },
    });
    if (!tenant || !cnpjValido(tenant.cnpj)) {
      throw new BadRequestException(
        'Informe o CNPJ da empresa antes de ligar: a conta da empresa no DMS Graph nasce e é achada por ele.',
      );
    }
    const email = String(quem.email ?? '')
      .trim()
      .toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) {
      throw new BadRequestException(
        'O seu usuário precisa de um e-mail válido para ligar: o DMS Graph mostra ao dono quem pediu.',
      );
    }

    const p = gerarPedido();
    const r = await this.chamar(cfg, '/v1/dms-id/autorizacao/pedido', {
      response_type: 'code',
      client_id: cfg.aplicativo,
      redirect_uri: cfg.volta,
      scope: conjunto.escopo.join(' '),
      state: p.estado,
      code_challenge: p.desafio,
      code_challenge_method: 'S256',
      conta_nome: tenant.nome.trim().slice(0, 120) || 'Empresa',
      conta_cnpj: String(tenant.cnpj),
      conta_email: email,
      // A ligação é por EMPRESA: é por este id que a mesma empresa não fica ligada a duas contas lá.
      conta_empresa_id: quem.tenantId,
    });
    const numero = r.corpo?.request_uri;
    if (r.status < 200 || r.status >= 300 || !numeroValido(numero)) {
      const problema = problemaDoCorpo(r.corpo);
      this.logger.error(
        `o DMS Graph recusou o pedido de ligação (${r.status} ${problema}): ${String(r.corpo?.detail ?? '').slice(0, 200)}`,
      );
      throw new ServiceUnavailableException(
        problema === 'integracao-parada'
          ? 'O DMS Graph pausou novas ligações por enquanto. Tente de novo mais tarde.'
          : problema === 'escopo-insuficiente'
            ? 'A DMS ainda não liberou esse recurso para o GoGeM. Avise o suporte do GoGeM; o que já está ligado continua funcionando.'
            : 'O DMS Graph não aceitou o pedido agora. Tente de novo em alguns minutos; se continuar, avise o suporte do GoGeM.',
      );
    }
    const vale = Math.min(
      Number(r.corpo?.expires_in) || VALIDADE_DO_PEDIDO_S,
      VALIDADE_DO_PEDIDO_S,
    );
    await this.prisma.graphCliquePedido.create({
      data: {
        tenantId: quem.tenantId,
        usuarioId: quem.userId,
        estadoHash: p.estadoHash,
        verificadorCifrado: cifrar(
          p.verificador,
          chave,
          contextoDoSegredo(donoDaLigacao(quem.tenantId), CAMPO_DO_VERIFICADOR),
        ),
        permissoes: conjunto.escopo,
        venceEm: new Date(Date.now() + vale * 1000),
      },
    });
    // Os pedidos velhos saem aqui (não há rotina para eles); nunca derruba o pedido novo.
    await this.prisma.graphCliquePedido
      .deleteMany({
        where: { venceEm: { lt: new Date(Date.now() - 24 * 60 * 60_000) } },
      })
      .catch((e: unknown) =>
        this.logger.warn(
          `limpar pedidos de ligação vencidos falhou: ${e instanceof Error ? e.message : String(e)}`,
        ),
      );
    return {
      url: urlDaPagina(
        r.corpo?.authorization_endpoint,
        cfg.origem,
        cfg.aplicativo,
        numero,
      ),
    };
  }

  // ───────────────────────────── a volta ─────────────────────────────

  /**
   * A volta do Graph. O pedido é GASTO primeiro (uma volta só leva); só vale para quem começou e só
   * com o `iss` do Graph. Troca o código pela ligação e guarda — a viva de antes sai junto (o Graph
   * girou o segredo). A volta que não ligou diz se a empresa CONTINUA ligada (o "Pedir mais" recusado
   * deixa a de antes).
   */
  async concluir(
    quem: QuemLiga,
    q: { code?: unknown; state?: unknown; iss?: unknown; error?: unknown },
  ): Promise<VoltaDoGraph> {
    this.exigirPresidente(quem);
    const continuaLigada = () =>
      this.porta.ligacaoViva(quem.tenantId).then(
        (l) => !!l,
        () => null,
      );
    const naoLigou = async (motivo: MotivoDaVolta): Promise<VoltaDoGraph> => ({
      ligada: false,
      mensagem: fraseDaVolta(motivo),
      continuaLigada: await continuaLigada(),
    });
    const cfg = this.porta.config();
    const chave = chaveDosSegredos();
    if (!cfg.ligado || !chave) return naoLigou('desligado');
    if (!estadoValido(q.state)) return naoLigou('outra_sessao');

    const estadoHash = hashDoEstado(q.state);
    const gasto = await this.prisma.graphCliquePedido.updateMany({
      where: {
        estadoHash,
        tenantId: quem.tenantId,
        usuarioId: quem.userId,
        usadoEm: null,
      },
      data: { usadoEm: new Date() },
    });
    const pedido =
      gasto.count === 1
        ? await this.prisma.graphCliquePedido.findUnique({
            where: { estadoHash },
          })
        : null;
    if (!pedido) return naoLigou('outra_sessao');
    const fim = (resultado: string) =>
      this.prisma.graphCliquePedido
        .update({ where: { id: pedido.id }, data: { resultado } })
        .catch(() => undefined);

    if (typeof q.error === 'string' && q.error) {
      if (q.error !== 'access_denied') {
        await fim('vencido');
        return naoLigou('vencido');
      }
      await fim('recusado');
      const aindaLigada = await continuaLigada();
      return {
        ligada: false,
        mensagem: fraseDaVolta(
          aindaLigada ? 'nao_autorizou_mais' : 'access_denied',
        ),
        continuaLigada: aindaLigada,
      };
    }
    if (pedido.venceEm.getTime() < Date.now()) {
      await fim('vencido');
      return naoLigou('vencido');
    }
    if (q.iss !== cfg.origem) {
      await fim('erro');
      this.logger.warn(
        `a volta trouxe o iss "${String(q.iss).slice(0, 80)}", não o do DMS Graph`,
      );
      return naoLigou('emissor');
    }
    const verificador = decifrar(
      pedido.verificadorCifrado,
      chave,
      contextoDoSegredo(donoDaLigacao(quem.tenantId), CAMPO_DO_VERIFICADOR),
    );
    if (!codigoValido(q.code) || !verificador) {
      await fim('erro');
      if (!verificador) {
        this.logger.error(
          'o verificador do pedido de ligação não abre com a chave atual',
        );
      }
      return naoLigou('erro');
    }

    let r: { status: number; corpo: Record<string, unknown> | null };
    try {
      r = await this.chamar(cfg, '/v1/dms-id/autorizacao/token', {
        grant_type: 'authorization_code',
        client_id: cfg.aplicativo,
        code: q.code,
        redirect_uri: cfg.volta,
        code_verifier: verificador,
      });
    } catch {
      await fim('erro');
      return naoLigou('erro');
    }
    const segredo = r.corpo?.ligacao;
    if (r.status !== 200 || !segredoValido(segredo)) {
      await fim('erro');
      this.logger.error(
        `o DMS Graph recusou a troca do código (${r.status} ${problemaDoCorpo(r.corpo)})`,
      );
      return naoLigou('erro');
    }

    const permissoes = permissoesDaTroca(r.corpo?.permissoes);
    const contaNome =
      typeof r.corpo?.conta_nome === 'string'
        ? r.corpo.conta_nome.slice(0, 200)
        : null;
    const usuario = await this.prisma.usuario
      .findFirst({
        where: { id: quem.userId, tenantId: quem.tenantId },
        select: { nome: true },
      })
      .catch(() => null);
    const anterior = await this.porta.ligacaoViva(quem.tenantId);
    const agora = new Date();
    const [, nova] = await this.prisma.$transaction([
      // Ligar de novo GIRA o segredo no Graph: a anterior já não vale lá — sai aqui também.
      this.prisma.graphLigacao.updateMany({
        where: { tenantId: quem.tenantId, revogadaEm: null },
        data: {
          revogadaEm: agora,
          revogadaOrigem: 'troca',
          revogadaPorId: quem.userId,
        },
      }),
      this.prisma.graphLigacao.create({
        data: {
          tenantId: quem.tenantId,
          segredoCifrado: cifrar(
            segredo,
            chave,
            contextoDoSegredo(donoDaLigacao(quem.tenantId), CAMPO_DA_LIGACAO),
          ),
          prefixo:
            (typeof r.corpo?.prefixo === 'string'
              ? r.corpo.prefixo.slice(0, 40)
              : '') || segredo.slice(0, 18),
          contaGraph:
            typeof r.corpo?.conta_id === 'string'
              ? r.corpo.conta_id.slice(0, 100)
              : null,
          contaNome,
          permissoes: permissoes as Prisma.InputJsonValue,
          criadaPorId: quem.userId,
          criadaPorNome: usuario?.nome?.slice(0, 120) || null,
          ultimoUsoEm: anterior?.ultimoUsoEm ?? null,
        },
      }),
      this.prisma.graphCliquePedido.update({
        where: { id: pedido.id },
        data: { resultado: 'ligada' },
      }),
    ]);
    await this.auditoria.registrar({
      acao: 'integracao.graph.ligar',
      recurso: 'graph_ligacao',
      recursoId: nova.id,
      detalhe: {
        contaNome,
        permissoes,
        anterior: anterior?.prefixo ?? null,
      },
    });
    return { ligada: true, contaNome, permissoes };
  }

  // ───────────────────────────── desligar ─────────────────────────────

  /**
   * O presidente desliga a empresa do Graph. Sai aqui na hora (o "Criar com IA" para) e o GoGeM
   * avisa o Graph — falha lá não segura o desligar daqui. Repetir não dá erro. O que já está no
   * carrossel continua nos totens.
   */
  async desligar(quem: QuemLiga): Promise<{ desligada: boolean }> {
    this.exigirPresidente(quem);
    const viva = await this.porta.ligacaoViva(quem.tenantId);
    if (!viva) return { desligada: false };
    const feito = await this.prisma.graphLigacao.updateMany({
      where: { id: viva.id, tenantId: quem.tenantId, revogadaEm: null },
      data: {
        revogadaEm: new Date(),
        revogadaOrigem: 'presidente',
        revogadaPorId: quem.userId,
      },
    });
    if (feito.count !== 1) return { desligada: false };
    await this.auditoria.registrar({
      acao: 'integracao.graph.desligar',
      recurso: 'graph_ligacao',
      recursoId: viva.id,
      detalhe: { prefixo: viva.prefixo },
    });
    const cfg = this.porta.config();
    const segredo = cfg.ligado
      ? this.porta.abrirSegredo(quem.tenantId, viva.segredoCifrado)
      : null;
    if (cfg.ligado && segredo) {
      try {
        const r = await this.chamar(cfg, '/v1/dms-id/ligacao', null, 'DELETE', {
          'dms-ligacao': segredo,
        });
        if (r.status >= 300 && r.status !== 401) {
          this.logger.warn(
            `o DMS Graph não confirmou o desligar (${r.status}); aqui já está desligada`,
          );
        }
      } catch (e) {
        this.logger.warn(
          `avisar o DMS Graph do desligar falhou (${e instanceof Error ? e.message : String(e)}); aqui já está desligada`,
        );
      }
    }
    return { desligada: true };
  }
}
