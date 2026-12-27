import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../src/prisma/prisma.service';
import { tenantScopeMiddleware } from '../src/prisma/tenant-scope.middleware';

/**
 * Banco em memória com o pedaço do Prisma que os pagamentos do totem usam.
 *
 * Não é um mock por chamada: guarda as linhas, aplica o `where` e passa pelo middleware DE VERDADE
 * (a empresa do contexto entra em toda consulta, e sem contexto ela é recusada). A gravação
 * condicional (`updateMany` com `where`) decide numa instrução só, como no Postgres — é o que segura
 * as corridas. As consultas são preguiçosas como as do Prisma: só rodam no `await`.
 */

export type Linha = Record<string, any>;

const TABELAS: Record<
  string,
  {
    modelo: Prisma.ModelName;
    unica?: string[];
    /** Índice único parcial: linhas com a mesma chave não convivem (`undefined` = fora dele). */
    parcial?: (l: Linha) => string | undefined;
    padrao: () => Linha;
  }
> = {
  pedido: {
    modelo: 'Pedido',
    unica: ['tenantId', 'idempotencyKey'],
    padrao: () => ({
      status: 'pendente',
      erro: null,
      cpf: null,
      cliente: null,
      consumo: 'local',
      dispositivoId: null,
      itens: [],
      pagamentos: [],
      totalCentavos: 0,
      senhaLocal: null,
      regemComandaId: null,
      regemSenha: null,
      regemResposta: null,
      canceladoEm: null,
      canceladoMotivo: null,
    }),
  },
  pagamentoConferencia: {
    modelo: 'PagamentoConferencia',
    unica: ['tenantId', 'orderId'],
    padrao: () => ({
      dispositivoId: null,
      avisadoEm: null,
      desistiuEm: null,
      desistiuMotivo: null,
      aprovadoEm: null,
      alertadoEm: null,
      estornoStatus: null,
      estornoId: null,
      estornoPedidoEm: null,
      estornoTentativas: 0,
      tentativas: 0,
      desfecho: null,
      encerradoEm: null,
    }),
  },
  pointPayment: {
    modelo: 'PointPayment',
    unica: ['tenantId', 'orderId'],
    padrao: () => ({
      intentId: null,
      paymentId: null,
      bandeira: null,
      status: 'pending',
      tipo: 'credit',
    }),
  },
  pixCharge: {
    modelo: 'PixCharge',
    unica: ['tenantId', 'orderId'],
    padrao: () => ({
      pspRef: null,
      copiaECola: null,
      qrImage: null,
      expiresAt: null,
      status: 'pending',
    }),
  },
  pointJournal: { modelo: 'PointJournal', padrao: () => ({}) },
  telemetriaEvento: { modelo: 'TelemetriaEvento', padrao: () => ({}) },
  dispositivo: {
    modelo: 'Dispositivo',
    padrao: () => ({ pointDeviceId: null, apiBase: null }),
  },
  senhaDoPainel: {
    modelo: 'SenhaDoPainel',
    unica: ['tenantId'],
    padrao: () => ({}),
  },
  auditoria: { modelo: 'Auditoria', padrao: () => ({}) },
  integracao: {
    modelo: 'Integracao',
    padrao: () => ({ unidadeId: null, ativo: true, config: {} }),
  },
  kioskRelease: {
    modelo: 'KioskRelease',
    unica: ['versionCode'],
    padrao: () => ({ notas: null, obrigatorio: false, ativo: true }),
  },
  atualizacaoTotem: {
    modelo: 'AtualizacaoTotem',
    unica: ['dispositivoId', 'versionCode'],
    parcial: (l) =>
      l.situacao === 'instalando'
        ? `${l.tenantId} ${l.versionCode}`
        : undefined,
    padrao: () => ({
      tentativas: 0,
      autorizadaEm: null,
      instaladaEm: null,
      aprovadaEm: null,
      detalhe: null,
    }),
  },
};

const valor = (v: unknown) => (v instanceof Date ? v.getTime() : v);

function atende(atual: unknown, filtro: unknown): boolean {
  if (filtro === undefined) return true;
  if (filtro === null) return atual == null;
  if (typeof filtro !== 'object' || filtro instanceof Date) {
    return valor(atual) === valor(filtro);
  }
  return Object.entries(filtro as Linha).every(([op, x]) => {
    switch (op) {
      case 'not':
        // No SQL, `<> x` não traz a linha nula; `not: null` traz as preenchidas.
        return x === null ? atual != null : atual != null && !atende(atual, x);
      case 'in':
        return (x as unknown[]).some((i) => valor(i) === valor(atual));
      case 'startsWith':
        return typeof atual === 'string' && atual.startsWith(String(x));
      case 'gt':
        return atual != null && Number(valor(atual)) > Number(valor(x));
      case 'gte':
        return atual != null && Number(valor(atual)) >= Number(valor(x));
      case 'lt':
        return atual != null && Number(valor(atual)) < Number(valor(x));
      case 'lte':
        return atual != null && Number(valor(atual)) <= Number(valor(x));
      default:
        throw new Error(`banco-falso: filtro "${op}" não implementado`);
    }
  });
}

function casa(linha: Linha, where: Linha = {}): boolean {
  return Object.entries(where).every(([campo, filtro]) => {
    if (campo === 'OR') {
      return (filtro as Linha[]).some((w) => casa(linha, w));
    }
    if (campo === 'NOT') return !casa(linha, filtro as Linha);
    return atende(linha[campo], filtro);
  });
}

function mesclar(linha: Linha, data: Linha): void {
  for (const [campo, v] of Object.entries(data)) {
    if (v === undefined) continue;
    const soma =
      v && typeof v === 'object' && !(v instanceof Date) && 'increment' in v;
    linha[campo] = soma ? linha[campo] + v.increment : structuredClone(v);
  }
  linha.updatedAt = new Date();
}

function escolher(linha: Linha, select?: Linha): Linha {
  const copia = structuredClone(linha);
  if (!select) return copia;
  return Object.fromEntries(
    Object.keys(select)
      .filter((k) => select[k])
      .map((k) => [k, copia[k]]),
  );
}

const jaExiste = () =>
  new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: 'falso',
  });

export function bancoFalso() {
  const linhas: Record<string, Linha[]> = {};

  const executar = (tabela: string, acao: string, args: Linha): unknown => {
    const { unica, parcial, padrao } = TABELAS[tabela];
    const todas = linhas[tabela];
    const conferirParcial = (l: Linha, resto: Linha[]) => {
      const chave = parcial?.(l);
      if (chave && resto.some((o) => parcial?.(o) === chave)) throw jaExiste();
    };
    const mudar = (l: Linha, data: Linha) => {
      const depois = { ...l };
      mesclar(depois, data);
      conferirParcial(
        depois,
        todas.filter((o) => o !== l),
      );
      Object.assign(l, depois);
    };
    const achadas = () => {
      const r = todas.filter((l) => casa(l, args.where));
      const [campo, sentido] = Object.entries(args.orderBy ?? {})[0] ?? [];
      if (campo) {
        r.sort(
          (a, b) =>
            (Number(valor(a[campo])) - Number(valor(b[campo]))) *
            (sentido === 'desc' ? -1 : 1),
        );
      }
      return args.take ? r.slice(0, args.take) : r;
    };
    switch (acao) {
      case 'upsert':
        return achadas().length
          ? executar(tabela, 'update', { ...args, data: args.update })
          : executar(tabela, 'create', { ...args, data: args.create });
      case 'findUnique':
      case 'findFirst': {
        const l = achadas()[0];
        return l ? escolher(l, args.select) : null;
      }
      case 'findMany':
        return achadas().map((l) => escolher(l, args.select));
      case 'create': {
        const nova: Linha = {
          id: randomUUID(),
          createdAt: new Date(),
          ...padrao(),
        };
        mesclar(nova, args.data);
        if (unica && todas.some((l) => unica.every((u) => l[u] === nova[u]))) {
          throw jaExiste();
        }
        conferirParcial(nova, todas);
        todas.push(nova);
        return escolher(nova, args.select);
      }
      case 'update': {
        const l = achadas()[0];
        if (!l) throw new Error(`banco-falso: ${tabela} sem a linha do update`);
        mudar(l, args.data);
        return escolher(l, args.select);
      }
      case 'updateMany': {
        const r = achadas();
        r.forEach((l) => mudar(l, args.data));
        return { count: r.length };
      }
      default:
        throw new Error(`banco-falso: ação "${acao}" não implementada`);
    }
  };

  const prisma: Linha = {};
  for (const [tabela, { modelo }] of Object.entries(TABELAS)) {
    linhas[tabela] = [];
    prisma[tabela] = Object.fromEntries(
      [
        'findFirst',
        'findUnique',
        'findMany',
        'create',
        'update',
        'updateMany',
        'upsert',
      ].map((acao) => [
        acao,
        (args: Linha = {}) =>
          preguicosa(async () =>
            tenantScopeMiddleware(
              {
                model: modelo,
                action: acao as Prisma.PrismaAction,
                args: { ...args },
                dataPath: [],
                runInTransaction: false,
              },
              (p) =>
                Promise.resolve().then(() =>
                  executar(tabela, p.action, p.args as Linha),
                ),
            ),
          ),
      ]),
    );
  }

  return {
    prisma: prisma as unknown as PrismaService,
    /** As linhas cruas de cada tabela (todas as empresas). */
    linhas,
    /** Põe uma linha direto na tabela, por fora do filtro por empresa. */
    por(tabela: keyof typeof TABELAS, linha: Linha): Linha {
      const nova = {
        id: randomUUID(),
        createdAt: new Date(),
        ...TABELAS[tabela].padrao(),
        ...linha,
      };
      linhas[tabela].push(nova);
      return nova;
    },
  };
}

/** A promessa do Prisma só consulta o banco quando alguém espera por ela. */
function preguicosa<T>(fn: () => Promise<T>): Promise<T> {
  let p: Promise<T> | undefined;
  const ir = () => (p ??= fn());
  return {
    then: (ok?: never, erro?: never) => ir().then(ok, erro),
    catch: (erro?: never) => ir().catch(erro),
    finally: (fim?: never) => ir().finally(fim),
    [Symbol.toStringTag]: 'PrismaPromise',
  } as unknown as Promise<T>;
}
