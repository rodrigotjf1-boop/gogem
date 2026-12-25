import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type AtualizacaoTotem } from '@prisma/client';
import type {
  AtualizacaoNoSinalDto,
  HeartbeatDto,
} from '../dispositivo/dto/heartbeat.dto';
import { PrismaService } from '../prisma/prisma.service';
import { TenantContext } from '../tenant/tenant-context';
import { KioskReleaseService } from './kiosk-release.service';

const MINUTO = 60_000;
const DIA = 24 * 60 * MINUTO;

/** Quem recebeu a vez e não começou (alguém voltou a usar o totem) a devolve. */
const SEM_COMECAR = 5 * MINUTO;
/** Trocar de versão leva 1 ou 2 minutos: passou disto, o totem não voltou. */
const NAO_VOLTOU = 15 * MINUTO;
/** O caminho do sinal pode demorar: só uma diferença maior que isto diz que o app reiniciou. */
const ATRASO_DO_SINAL = 10_000;
const LIGADO_PARA_PROVAR_SEG = 10 * 60;
/** O totem que ninguém usa não segura os outros para sempre. */
const PROVA_SEM_VENDA = 3 * DIA;
/** O primeiro totem que sumiu (guardado, sem uso) deixa de segurar os outros. */
const SEM_SINAL = 7 * DIA;
const MAX_TENTATIVAS = 5;

/** Resposta a "posso sair do ar para atualizar agora?". */
export interface VezDeAtualizar {
  vez: boolean;
  /** Por que esperar: aparece no painel do totem e no console. */
  motivo: string | null;
}

/** Um totem na tela de versões do Console da Distribuição. */
export interface TotemNaVersao {
  id: string;
  nome: string;
  loja: string;
  ultimoSinal: Date | null;
  /** "0.6.14+45". */
  appVersao: string | null;
  /** Como recebe a versão: silencioso | confirmacao | sem_permissao | play. `null` = app antigo. */
  modo: string | null;
  situacao: string | null;
  detalhe: string | null;
}

/** "0.6.14+45" → 45. */
function buildDe(appVersao?: string): number | null {
  const n = /\+(\d+)$/.exec(appVersao ?? '')?.[1];
  return n ? Number(n) : null;
}

/**
 * A troca de versão do totem que se atualiza sozinho (dono do aparelho). O totem fica 1 ou 2 minutos
 * fora do ar, e uma versão com defeito pararia a loja inteira. Por isso, na mesma loja:
 *
 * - um totem por vez (o índice `atualizacoes_totem_uma_por_vez` decide quem pediu primeiro);
 * - os outros só depois de o primeiro vender com a versão nova. A obrigatória dispensa a prova.
 *
 * Tudo chega pelo sinal de vida, que já vem de minuto em minuto, também do totem ligado ao servidor
 * da loja. O outro lado é o `AtualizacaoNotifier` (`apps/kiosk/lib/data/update/atualizacao.dart`).
 */
@Injectable()
export class AtualizacaoTotemService {
  private readonly logger = new Logger(AtualizacaoTotemService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly releases: KioskReleaseService,
  ) {}

  /** Nunca lança: sem a resposta do sinal de vida, o totem apareceria desligado. */
  async aoSinal(
    deviceId: string,
    sinal: HeartbeatDto,
  ): Promise<VezDeAtualizar> {
    const a = sinal.atualizacao;
    const build = buildDe(sinal.appVersao);
    if (!a || build === null) return { vez: false, motivo: null };
    const agora = new Date();
    try {
      await this.anotar(deviceId, build, sinal, a, agora);
      if (!a.pedeVez) return { vez: false, motivo: null };
      const motivo = await this.pedir(deviceId, build, sinal, a, agora);
      return { vez: motivo === null, motivo };
    } catch (e) {
      this.logger.error(
        `A vez de atualizar do totem ${deviceId} falhou: ${(e as Error).message}`,
      );
      return { vez: false, motivo: 'o servidor não conseguiu conferir a vez' };
    }
  }

  /** O que o sinal conta: a versão aberta, se ela já funcionou e o fim da última tentativa. */
  private async anotar(
    deviceId: string,
    build: number,
    sinal: HeartbeatDto,
    a: AtualizacaoNoSinalDto,
    agora: Date,
  ): Promise<void> {
    const linhas = await this.prisma.atualizacaoTotem.findMany({
      where: { dispositivoId: deviceId },
      orderBy: { versionCode: 'desc' },
      take: 10,
    });

    const aberta = linhas.find((l) => l.versionCode === build);
    if (!aberta) {
      await this.criar({
        dispositivoId: deviceId,
        versionCode: build,
        situacao: 'instalada',
        instaladaEm: agora,
      });
    } else if (aberta.situacao !== 'instalada') {
      await this.mudar(aberta, {
        situacao: 'instalada',
        instaladaEm: agora,
        detalhe: null,
      });
    } else if (!aberta.aprovadaEm && funcionou(aberta, sinal, a, agora)) {
      await this.mudar(aberta, { aprovadaEm: agora });
    }

    for (const l of linhas) {
      if (l.situacao !== 'instalando' || l.versionCode === build) continue;
      const fim = desfecho(l, build, a, agora);
      if (fim) await this.mudar(l, fim);
    }
  }

  /** `null` = a vez é dele. Senão, por que esperar. */
  private async pedir(
    deviceId: string,
    build: number,
    sinal: HeartbeatDto,
    a: AtualizacaoNoSinalDto,
    agora: Date,
  ): Promise<string | null> {
    const versao = await this.releases.latest();
    if (
      !versao ||
      versao.versionCode !== a.versionCode ||
      versao.versionCode <= build
    ) {
      return 'a versão publicada mudou';
    }
    const { versionCode } = versao;
    const [totens, linhas] = await Promise.all([
      this.prisma.dispositivo.findMany({
        where: { ativo: true, pareado: true },
        select: {
          id: true,
          nome: true,
          ultimoHeartbeat: true,
          ultimoStatus: true,
        },
      }),
      this.prisma.atualizacaoTotem.findMany({ where: { versionCode } }),
    ]);

    const minha = linhas.find((l) => l.dispositivoId === deviceId);
    if (minha?.situacao === 'instalando') return null;
    if (minha && minha.tentativas >= MAX_TENTATIVAS) {
      return `não entrou em ${MAX_TENTATIVAS} tentativas`;
    }

    const outros = totens.filter((t) => t.id !== deviceId);
    const linhaDe = new Map(linhas.map((l) => [l.dispositivoId, l]));
    for (const t of outros) {
      const l = linhaDe.get(t.id);
      if (l?.situacao !== 'instalando') continue;
      return passou(l.autorizadaEm, NAO_VOLTOU, agora)
        ? `o ${t.nome} não voltou da atualização`
        : `o ${t.nome} está atualizando`;
    }

    if (!versao.obrigatorio && !linhas.some((l) => l.aprovadaEm)) {
      const primeiro = outros.find(
        (t) =>
          linhaDe.get(t.id)?.situacao === 'instalada' &&
          !passou(t.ultimoHeartbeat, SEM_SINAL, agora),
      );
      if (primeiro) {
        return `esperando o ${primeiro.nome} fazer a primeira venda na versão nova`;
      }
      // Sem impressora ele não vende, e a versão nunca seria provada. Se nenhum imprime, vai: a
      // versão nova pode ser justamente a correção.
      if (
        sinal.impressoraOk === false &&
        outros.some(
          (t) =>
            (t.ultimoStatus as { impressoraOk?: boolean } | null)
              ?.impressoraOk === true &&
            !passou(t.ultimoHeartbeat, NAO_VOLTOU, agora),
        )
      ) {
        return 'a impressora deste totem não está pronta: outro vai primeiro';
      }
    }

    // O totem desativado no meio da troca não segura a vez dos outros.
    const ativos = new Set(totens.map((t) => t.id));
    for (const l of linhas) {
      if (l.situacao === 'instalando' && !ativos.has(l.dispositivoId)) {
        await this.mudar(l, {
          situacao: 'falhou',
          detalhe: 'o totem foi desativado',
        });
      }
    }

    const reservou = minha
      ? await this.mudar(minha, {
          situacao: 'instalando',
          autorizadaEm: agora,
          detalhe: null,
        })
      : await this.criar({
          dispositivoId: deviceId,
          versionCode,
          situacao: 'instalando',
          autorizadaEm: agora,
        });
    return reservou ? null : 'outro totem está atualizando';
  }

  /** `false` = o índice recusou: alguém gravou primeiro. */
  private async criar(
    dados: Omit<Prisma.AtualizacaoTotemUncheckedCreateInput, 'tenantId'>,
  ): Promise<boolean> {
    return gravou(
      // O tenantId entra pelo middleware (contexto do totem).
      this.prisma.atualizacaoTotem.create({
        data: dados as Prisma.AtualizacaoTotemUncheckedCreateInput,
      }),
    );
  }

  /** Só muda a linha que ainda está como foi lida: dois sinais do mesmo totem podem se cruzar. */
  private async mudar(
    linha: AtualizacaoTotem,
    data: Prisma.AtualizacaoTotemUncheckedUpdateManyInput,
  ): Promise<boolean> {
    return gravou(
      this.prisma.atualizacaoTotem.updateMany({
        where: { id: linha.id, situacao: linha.situacao },
        data,
      }),
    );
  }

  /** Os totens de todas as lojas e a versão de cada um (Console da Distribuição). */
  async totens(): Promise<TotemNaVersao[]> {
    return TenantContext.runAsSystem(async () => {
      const totens = await this.prisma.dispositivo.findMany({
        where: { ativo: true, pareado: true },
        select: {
          id: true,
          nome: true,
          ultimoHeartbeat: true,
          ultimoStatus: true,
          tenant: { select: { nome: true } },
        },
        orderBy: [{ tenant: { nome: 'asc' } }, { nome: 'asc' }],
      });
      return totens.map((t) => {
        const s = (t.ultimoStatus ?? {}) as HeartbeatDto;
        return {
          id: t.id,
          nome: t.nome,
          loja: t.tenant.nome,
          ultimoSinal: t.ultimoHeartbeat,
          appVersao: s.appVersao ?? null,
          modo: s.atualizacao?.modo ?? null,
          situacao: s.atualizacao?.situacao ?? null,
          detalhe: s.atualizacao?.detalhe ?? null,
        };
      });
    });
  }
}

function passou(desde: Date | null, prazo: number, agora: Date): boolean {
  return !desde || agora.getTime() - desde.getTime() > prazo;
}

/** A versão aberta serve para vender? Só com isto os outros totens da loja a recebem. */
function funcionou(
  aberta: AtualizacaoTotem,
  sinal: HeartbeatDto,
  a: AtualizacaoNoSinalDto,
  agora: Date,
): boolean {
  return (
    a.ligadoHaSeg >= LIGADO_PARA_PROVAR_SEG &&
    sinal.impressoraOk !== false &&
    (a.vendeu === true || passou(aberta.instaladaEm, PROVA_SEM_VENDA, agora))
  );
}

/** Como acabou a tentativa do totem que estava com a vez. `null` = ainda não acabou. */
function desfecho(
  l: AtualizacaoTotem,
  build: number,
  a: AtualizacaoNoSinalDto,
  agora: Date,
): Prisma.AtualizacaoTotemUncheckedUpdateManyInput | null {
  // Uma versão ainda mais nova entrou por cima desta.
  if (l.versionCode < build) return { situacao: 'instalada', detalhe: null };
  if (a.situacao === 'falhou') {
    return {
      situacao: 'falhou',
      detalhe: a.detalhe ?? null,
      tentativas: { increment: 1 },
    };
  }
  if (a.situacao === 'instalando') return null;
  const haMs = agora.getTime() - (l.autorizadaEm?.getTime() ?? 0);
  if (a.ligadoHaSeg * 1000 < haMs - ATRASO_DO_SINAL) {
    return {
      situacao: 'falhou',
      detalhe: 'o totem reiniciou e continua na versão anterior',
      tentativas: { increment: 1 },
    };
  }
  return haMs > SEM_COMECAR ? { situacao: 'esperando' } : null;
}

async function gravou(gravacao: Promise<unknown>): Promise<boolean> {
  try {
    const r = await gravacao;
    return (r as { count?: number }).count !== 0;
  } catch (e) {
    if (
      e instanceof Prisma.PrismaClientKnownRequestError &&
      e.code === 'P2002'
    ) {
      return false;
    }
    throw e;
  }
}
