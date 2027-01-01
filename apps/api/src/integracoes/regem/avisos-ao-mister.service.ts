import { randomUUID } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { NOME_DO_TOTEM_DE_REVISAO } from '../../dispositivo/revisao-da-play';
import { problemaDaProposta } from '../../dms/integracao-dms';
import { chaveDosSegredos } from '../../integracao/segredos';
import { PrismaService } from '../../prisma/prisma.service';
import { TenantContext } from '../../tenant/tenant-context';
import {
  assinarEnvio,
  avisosAoMisterLigados,
  lerEstadoDoMister,
  lerResposta,
  passosDaVolta,
  propostaDoTotemParado,
  type ComoFalar,
  type Desfecho,
  type EstadoDoMister,
  type Passo,
  type Totem,
} from './avisos-ao-mister.regras';
import {
  lerClique,
  ligacaoDaLoja,
  podeAvisarOMister,
  type CliqueGuardado,
} from './clique-guardado';
import {
  clienteDmsIdDoMister,
  ErroDoDmsId,
  type ClienteDmsId,
} from './dms-id.cliente';
import { RegemConfigResolver } from './regem-config.resolver';

/** A espera de cada chamada: o Regem parado nunca segura a rotina. */
const PRAZO_MS = 10_000;
/** Quantas empresas por vez. */
const EM_PARALELO = 5;
/** O teto de envios de uma empresa por volta; o resto vai na próxima. */
const PASSOS_POR_VOLTA = 20;
/** A cópia da API que caiu no meio devolve a vez sozinha. */
const VEZ_MS = 5 * 60_000;
/** O token recusado duas vezes, e o DMS ID que não dá a permissão. */
const ESPERA_DO_TOKEN_MS = 5 * 60_000;
const ESPERA_DO_DMS_ID_MS = 60 * 60_000;

type Linha = {
  id: string;
  tenantId: string;
  ativo: boolean;
  clique: Prisma.JsonValue | null;
};

/** O que esta volta sabe da empresa: o clique, o que está guardado e a vez dela. */
type Volta = {
  linha: Linha;
  clique: CliqueGuardado;
  estado: EstadoDoMister;
  vez: string;
};

const motivoDe = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

/**
 * OS AVISOS AO MISTER (Padrão DMS §15.6, porta `mister.propostas.enviar` do Regem): conta ao Regem
 * que um totem parou de dar sinal, repete de hora em hora enquanto dura e encerra quando acaba. As
 * regras estão em `avisos-ao-mister.regras.ts`; aqui ficam o banco e a rede.
 *
 * O que já foi mandado fica na chave `mister` da coluna `integracoes.clique`, e só esta rotina
 * escreve nela. Cada gravação confere a VEZ: com duas cópias da API no ar, uma só manda. A falha
 * daqui não chega ao totem nem à venda: nada disto roda dentro de um pedido.
 */
@Injectable()
export class AvisosAoMisterService {
  private readonly logger = new Logger('AvisosAoMister');
  private rodando = false;

  /** Trocados nos testes. */
  relogio: () => Date = () => new Date();
  buscar: typeof fetch = (...a) => fetch(...a);
  dmsId: () => ClienteDmsId | null = () => clienteDmsIdDoMister();
  /** Desde quando esta API escuta os totens: antes disso, silêncio não é parada. */
  ouvindoDesde = new Date();

  constructor(
    private readonly prisma: PrismaService,
    private readonly resolver: RegemConfigResolver,
  ) {}

  /** Uma volta por todas as empresas. A falha de uma não para as outras. */
  async volta(): Promise<void> {
    if (!avisosAoMisterLigados() || this.rodando) return;
    const dms = this.dmsId();
    if (!dms) return;
    this.rodando = true;
    try {
      // O `await` DENTRO do runAsSystem mantém o contexto vivo durante a consulta.
      const linhas: Linha[] = await TenantContext.runAsSystem(
        async () =>
          await this.prisma.integracao.findMany({
            where: {
              tipo: 'regem',
              unidadeId: null,
              clique: { not: Prisma.DbNull },
            },
            select: { id: true, tenantId: true, ativo: true, clique: true },
          }),
      );
      for (let i = 0; i < linhas.length; i += EM_PARALELO) {
        await Promise.all(
          linhas
            .slice(i, i + EM_PARALELO)
            .map((linha) =>
              TenantContext.run({ tenantId: linha.tenantId }, () =>
                this.daEmpresa(linha, dms),
              ).catch((e: unknown) =>
                this.logger.warn(
                  `avisos ao Mister de uma empresa falharam nesta volta: ${motivoDe(e)}`,
                ),
              ),
            ),
        );
      }
    } finally {
      this.rodando = false;
    }
  }

  private async daEmpresa(linha: Linha, dms: ClienteDmsId): Promise<void> {
    const clique = lerClique(linha.clique);
    if (!clique) return;
    const estado = lerEstadoDoMister(linha.clique);
    const emUso = clique.lojas.find((l) => l.lojaId === clique.emUso);
    const podeMandar = linha.ativo && podeAvisarOMister(emUso);
    if (!podeMandar && Object.keys(estado.abertas).length === 0) return;

    const totens = await this.totens(linha.id);
    if (!this.passos({ linha, clique, estado }, totens).length) return;

    // A conta de novo, com o que está guardado AGORA: a outra cópia pode ter mandado há pouco.
    const v = await this.pegarVez(linha);
    if (!v) return;
    const paradas = new Set<string>();
    let feitos = 0;
    for (const passo of this.passos(v, totens)) {
      if (paradas.has(passo.loja)) continue;
      if (++feitos > PASSOS_POR_VOLTA) break;
      const r = await this.dar(passo, v, dms);
      if (r === 'perdi_a_vez') return;
      if (r === 'parar_a_loja') paradas.add(passo.loja);
    }
    await this.gravar(v, { soltar: true });
  }

  private passos(
    v: Pick<Volta, 'linha' | 'clique' | 'estado'>,
    totens: readonly Totem[],
  ): Passo[] {
    const agora = this.relogio();
    const falar = (lojaId: string): ComoFalar => {
      const guardado = v.estado.lojas[lojaId];
      const loja = v.clique.lojas.find((l) => l.lojaId === lojaId);
      if (!podeAvisarOMister(loja) || guardado?.parado) return 'nunca';
      const ate = guardado?.esperarAte;
      return ate && Date.parse(ate) > agora.getTime() ? 'espere' : 'sim';
    };
    return passosDaVolta({
      estado: v.estado,
      totens,
      loja: v.linha.ativo ? v.clique.emUso : null,
      falar,
      agora,
      ouvindoDesde: this.ouvindoDesde,
    });
  }

  /**
   * Os totens que contam: pareados, em uso e que vendem por ESTA integração. O totem de uma loja com
   * a própria integração do Regem é de outra loja de lá, que este clique não conhece.
   */
  private async totens(integracaoId: string): Promise<Totem[]> {
    const todos = await this.prisma.dispositivo.findMany({
      where: {
        tipo: 'totem',
        pareado: true,
        ativo: true,
        ultimoHeartbeat: { not: null },
      },
      select: { id: true, nome: true, ultimoHeartbeat: true, unidadeId: true },
    });
    const unidades = [...new Set(todos.flatMap((t) => t.unidadeId ?? []))];
    const proprias = unidades.length
      ? await this.prisma.integracao.findMany({
          where: { tipo: 'regem', unidadeId: { in: unidades } },
          select: { unidadeId: true },
        })
      : [];
    const deOutra = new Set<string>();
    for (const { unidadeId } of proprias) {
      const cfg = await this.resolver
        .resolve({ unidadeId })
        .catch((): null => null);
      if (unidadeId && cfg?.integracaoId !== integracaoId) {
        deOutra.add(unidadeId);
      }
    }
    return todos.map((t) => ({
      id: t.id,
      nome: t.nome,
      ultimoSinal: t.ultimoHeartbeat,
      conta:
        t.nome.trim() !== NOME_DO_TOTEM_DE_REVISAO &&
        !(t.unidadeId && deOutra.has(t.unidadeId)),
    }));
  }

  // ───────────────────────────── a vez e o que fica guardado ─────────────────────────────

  /** Reserva a empresa para esta volta. `null` = outra cópia da API está com ela. */
  private async pegarVez(linha: Linha): Promise<Volta | null> {
    const vez = randomUUID();
    const agora = this.relogio();
    const ate = new Date(agora.getTime() + VEZ_MS).toISOString();
    const [nova] = await this.prisma.$queryRaw<Linha[]>`
      update "integracoes"
         set "clique" = jsonb_set("clique", '{mister}',
               coalesce("clique"->'mister', '{}'::jsonb) || jsonb_build_object('vez', ${vez}::text, 'vezAte', ${ate}::text))
       where "id" = ${linha.id} and "tenantId" = ${linha.tenantId} and jsonb_typeof("clique") = 'object'
         and coalesce("clique"->'mister'->>'vezAte', '') collate "C" <= ${agora.toISOString()}::text
      returning "id", "tenantId", "ativo", "clique"`;
    const clique = nova && lerClique(nova.clique);
    if (!nova || !clique) return null;
    return { linha: nova, clique, estado: lerEstadoDoMister(nova.clique), vez };
  }

  /** Grava o que esta volta já sabe, se a vez ainda é dela. `false` = houve clique novo no meio. */
  private async gravar(v: Volta, o?: { soltar: boolean }): Promise<boolean> {
    const vezAte = new Date(this.relogio().getTime() + VEZ_MS).toISOString();
    const mister = o?.soltar ? v.estado : { ...v.estado, vez: v.vez, vezAte };
    const n = await this.prisma.$executeRaw`
      update "integracoes"
         set "clique" = jsonb_set("clique", '{mister}', ${JSON.stringify(mister)}::jsonb)
       where "id" = ${v.linha.id} and "tenantId" = ${v.linha.tenantId}
         and "clique"->'mister'->>'vez' = ${v.vez}::text`;
    return n > 0;
  }

  // ───────────────────────────── um passo ─────────────────────────────

  private async dar(
    passo: Passo,
    v: Volta,
    dms: ClienteDmsId,
  ): Promise<'segue' | 'parar_a_loja' | 'perdi_a_vez'> {
    const { abertas } = v.estado;
    if (passo.faz === 'esquecer') {
      delete abertas[passo.chave];
      return (await this.gravar(v)) ? 'segue' : 'perdi_a_vez';
    }

    let r: Desfecho;
    if (passo.faz === 'encerrar') {
      r = await this.enviar(v, passo.loja, dms, '/encerrar', () => ({
        chave: passo.chave,
        motivo: passo.motivo,
      }));
    } else {
      const codigo = await this.empresaNoRegem(v, passo.loja, dms);
      if (typeof codigo !== 'string') {
        r = codigo;
      } else {
        // Anota ANTES de mandar: se a resposta se perder, o aviso ainda é encerrado quando acabar.
        if (abertas[passo.chave]?.desde !== passo.desde) {
          abertas[passo.chave] = {
            loja: passo.loja,
            desde: passo.desde,
            enviadaEm: null,
          };
          if (!(await this.gravar(v))) return 'perdi_a_vez';
        }
        r = await this.enviar(v, passo.loja, dms, '', (numero, agora) => {
          const proposta = propostaDoTotemParado({
            numero,
            chave: passo.chave,
            empresa: codigo,
            loja: passo.loja,
            nome: passo.nome,
            desde: passo.desde,
            agora,
          });
          return problemaDaProposta(proposta) ?? proposta;
        });
      }
    }

    const loja = (v.estado.lojas[passo.loja] ??= {});
    let segue: 'segue' | 'parar_a_loja' = 'segue';
    if (r.tipo === 'ok') {
      delete loja.esperarAte;
      if (passo.faz === 'encerrar') delete abertas[passo.chave];
      else {
        abertas[passo.chave] = {
          loja: passo.loja,
          desde: passo.desde,
          enviadaEm: this.relogio().toISOString(),
        };
      }
    } else {
      this.logger.warn(
        `aviso ao Mister (${passo.faz === 'encerrar' ? 'encerrar' : 'totem parado'}): ${r.detalhe}`,
      );
      if (r.tipo === 'nao_repetir') {
        const aberta = abertas[passo.chave];
        if (passo.faz === 'encerrar') delete abertas[passo.chave];
        else if (aberta) aberta.recusada = true;
      } else {
        segue = 'parar_a_loja';
      }
      if (r.tipo === 'parar') {
        v.estado.lojas[passo.loja] = {
          parado: { motivo: r.motivo, em: this.relogio().toISOString() },
        };
        for (const [chave, a] of Object.entries(abertas)) {
          if (a.loja === passo.loja) delete abertas[chave];
        }
      }
      if (r.tipo === 'esperar') {
        loja.esperarAte = r.ate;
        if (r.reler) delete loja.empresa;
      }
    }
    return (await this.gravar(v)) ? segue : 'perdi_a_vez';
  }

  // ───────────────────────────── a rede ─────────────────────────────

  /** O código da empresa no Regem, lido uma vez por clique. Só vem para quem tem a permissão. */
  private async empresaNoRegem(
    v: Volta,
    lojaId: string,
    dms: ClienteDmsId,
  ): Promise<string | Exclude<Desfecho, { tipo: 'ok' }>> {
    const guardada = v.estado.lojas[lojaId]?.empresa;
    if (guardada) return guardada;
    const r = await this.comToken(v, lojaId, dms, (base, cabecalhos) =>
      this.buscar(`${base}/integracao/loja`, {
        headers: cabecalhos,
        redirect: 'manual',
        signal: AbortSignal.timeout(PRAZO_MS),
      }),
    );
    if (r.tipo !== 'ok') return r;
    const { empresa_id: empresa, loja_id: loja } = r.corpo;
    if (typeof empresa !== 'string' || !empresa) {
      return {
        tipo: 'parar',
        motivo: 'permissao-retirada',
        detalhe: 'o Regem não trouxe a permissão desta loja',
      };
    }
    if (loja !== lojaId) {
      return {
        tipo: 'parar',
        motivo: 'ligacao-invalida',
        detalhe: 'a ligação guardada é de outra loja do Regem',
      };
    }
    (v.estado.lojas[lojaId] ??= {}).empresa = empresa;
    return empresa;
  }

  /**
   * Manda um corpo, assinado sobre o texto que vai, com o número também no `webhook-id`. O corpo que
   * vem como frase é o problema que ele tem: nada sai, e o mesmo não se tenta de novo.
   */
  private async enviar(
    v: Volta,
    lojaId: string,
    dms: ClienteDmsId,
    caminho: '' | '/encerrar',
    montar: (numero: string, agora: Date) => object | string,
  ): Promise<Desfecho> {
    const numero = `gog-${randomUUID()}`;
    const corpo = montar(numero, this.relogio());
    if (typeof corpo === 'string') {
      return { tipo: 'nao_repetir', detalhe: corpo };
    }
    const texto = JSON.stringify(corpo);
    return this.comToken(v, lojaId, dms, (base, cabecalhos, ligacao) =>
      this.buscar(`${base}/integracao/mister/propostas${caminho}`, {
        method: 'POST',
        headers: {
          ...cabecalhos,
          ...assinarEnvio(ligacao, numero, texto, this.relogio()),
          'content-type': 'application/json',
        },
        body: texto,
        redirect: 'manual',
        signal: AbortSignal.timeout(PRAZO_MS),
      }),
    );
  }

  /** A chamada com o token do DMS ID. O token recusado é trocado uma vez, com assinatura nova. */
  private async comToken(
    v: Volta,
    lojaId: string,
    dms: ClienteDmsId,
    chamar: (
      base: string,
      cabecalhos: Record<string, string>,
      ligacao: string,
    ) => Promise<Response>,
  ): Promise<Desfecho> {
    const dono = { tenantId: v.linha.tenantId, unidadeId: null, tipo: 'regem' };
    const aberta = ligacaoDaLoja(dono, v.clique, lojaId, chaveDosSegredos());
    if (!aberta) {
      return { tipo: 'sem_resposta', detalhe: 'a loja saiu do clique' };
    }
    const daqui = (ms: number) =>
      new Date(this.relogio().getTime() + ms).toISOString();
    for (let tentativa = 1; ; tentativa++) {
      let token: string;
      try {
        token = await dms.token(PRAZO_MS);
      } catch (e) {
        const recusou = e instanceof ErroDoDmsId && e.status >= 400;
        return recusou && e.status < 500
          ? {
              tipo: 'esperar',
              ate: daqui(ESPERA_DO_DMS_ID_MS),
              detalhe: motivoDe(e),
            }
          : { tipo: 'sem_resposta', detalhe: motivoDe(e) };
      }
      let r: Desfecho;
      try {
        const res = await chamar(
          aberta.base.replace(/\/$/, ''),
          {
            authorization: `Bearer ${token}`,
            'dms-ligacao': aberta.ligacao,
            accept: 'application/json',
          },
          aberta.ligacao,
        );
        r = lerResposta(
          {
            status: res.status,
            corpo: await res.json().catch((): null => null),
            retryAfter: res.headers.get('retry-after'),
          },
          this.relogio(),
        );
      } catch {
        return { tipo: 'sem_resposta', detalhe: 'o Regem não respondeu' };
      }
      if (r.tipo !== 'token') return r;
      dms.esquecer();
      if (tentativa === 2) {
        return {
          tipo: 'esperar',
          ate: daqui(ESPERA_DO_TOKEN_MS),
          detalhe: r.detalhe,
        };
      }
    }
  }
}
