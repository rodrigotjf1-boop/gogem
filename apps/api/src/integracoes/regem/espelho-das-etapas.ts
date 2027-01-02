import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../prisma/prisma.service';
import type { RegemGrupo, RegemOpcao } from './regem-catalog.client';
import {
  comRefDoRegem,
  disponivelDaOpcao,
  idDoRegem,
  lerRefs,
  normalizar,
  precoDaOpcao,
  refDoRegem,
  repeteNoRegem,
  urlPublicaOuNull,
} from './regem-vinculo';

/**
 * O ESPELHO DAS ETAPAS (02/01/2027, ERR-097): a cada ciclo, as etapas de um produto ligado ao Regem
 * ficam iguais às de lá — a que falta nasce, a que saiu de lá sai do produto, e nome, limites, códigos,
 * preços, fotos e disponibilidade acompanham.
 *
 * Antes, etapa e opção nova só chegavam pelo "Importar catálogo", que alguém tem de apertar: quando o
 * Regem separou a etapa de um produto em duas, o totem seguiu com a antiga (o preço de outro tamanho) ou
 * sem etapa nenhuma (o produto por R$ 0,00).
 *
 * O que NÃO se toca: a etapa montada no painel (nenhuma opção dela tem código do Regem), a opção sem
 * código dentro de uma etapa do Regem, a ordem escolhida no painel e a foto posta aqui quando o Regem
 * não tem uma.
 */

/** A opção, como está no cadastro do totem. */
export interface OpcaoDoTotem {
  id: string;
  nome: string;
  precoCentavosDelta: number;
  disponivel: boolean;
  imagemUrl: string | null;
  externalRefs: unknown;
}

/** A etapa num produto: o vínculo (`id`, `ordem`) e a etapa, que pode servir a outros produtos. */
export interface EtapaDoProduto {
  id: string;
  ordem: number;
  grupo: {
    id: string;
    nome: string;
    min: number;
    max: number | null;
    obrigatorio: boolean;
    permiteRepetir: boolean;
    opcoes: OpcaoDoTotem[];
    /** Em quantos produtos ela está, em todos os cardápios. */
    _count: { produtos: number };
  };
}

/** O que o produto precisa trazer do banco para o espelho. */
export const ETAPAS_DO_PRODUTO = {
  select: {
    id: true,
    ordem: true,
    grupo: {
      select: {
        id: true,
        nome: true,
        min: true,
        max: true,
        obrigatorio: true,
        permiteRepetir: true,
        opcoes: {
          select: {
            id: true,
            nome: true,
            precoCentavosDelta: true,
            disponivel: true,
            imagemUrl: true,
            externalRefs: true,
          },
          orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
        },
        _count: { select: { produtos: true } },
      },
    },
  },
  orderBy: [{ ordem: 'asc' }, { id: 'asc' }],
} satisfies Prisma.Produto$complementosArgs;

/**
 * O par de cada opção do Regem entre as da etapa: pelo id, depois pelo código PDV e só então pelo
 * nome, entre as que sobraram — cada uma com UM par (nome e código repetem dentro da etapa, ERR-040).
 * Devolve, na ordem das do Regem, o índice da do totem (`-1` = não há).
 */
export function parearOpcoes(
  doTotem: { nome: string; externalRefs: unknown }[],
  doRegem: RegemOpcao[],
): number[] {
  const refs = doTotem.map((o) => refDoRegem(o.externalRefs));
  const nomes = doTotem.map((o) => normalizar(o.nome));
  const pares = doRegem.map(() => -1);
  const usadas = new Set<number>();
  const casar = (serve: (i: number, ro: RegemOpcao) => boolean) =>
    doRegem.forEach((ro, r) => {
      if (pares[r] >= 0) return;
      const i = doTotem.findIndex((_, i) => !usadas.has(i) && serve(i, ro));
      if (i < 0) return;
      pares[r] = i;
      usadas.add(i);
    });
  casar((i, ro) => !!idDoRegem(ro) && refs[i]?.regemId === idDoRegem(ro));
  casar(
    (i, ro) => !!codigoDaOpcao(ro) && refs[i]?.codigo === codigoDaOpcao(ro),
  );
  casar((i, ro) => nomes[i] === normalizar(ro.nome));
  return pares;
}

/**
 * O par de cada etapa do Regem entre as do produto: pelo nome; senão, a que tem mais opções em comum —
 * ao menos metade das dela —, que é a etapa que só mudou de nome. `undefined` = não há.
 */
export function parearEtapas<E extends EtapaDoProduto>(
  doProduto: E[],
  doRegem: RegemGrupo[],
): (E | undefined)[] {
  const livres = new Set(doProduto);
  const pares = doRegem.map((rg) => {
    const par = [...livres].find(
      (e) => normalizar(e.grupo.nome) === normalizar(rg.nome),
    );
    if (par) livres.delete(par);
    return par;
  });
  doRegem.forEach((rg, r) => {
    if (pares[r]) return;
    const codigos = new Set((rg.opcoes ?? []).map(codigoDaOpcao));
    const ids = new Set((rg.opcoes ?? []).map(idDoRegem));
    let melhor: { etapa: E; emComum: number } | undefined;
    for (const etapa of livres) {
      const refs = refsDaEtapa(etapa);
      const emComum = refs.filter(
        (ref) => codigos.has(ref.codigo) || ids.has(ref.regemId ?? ''),
      ).length;
      if (!emComum || emComum * 2 < refs.length) continue;
      if (!melhor || emComum > melhor.emComum) melhor = { etapa, emComum };
    }
    if (!melhor) return;
    pares[r] = melhor.etapa;
    livres.delete(melhor.etapa);
  });
  return pares;
}

/**
 * Deixa as etapas do produto como no Regem. Chama `mudou` a cada gravação que o totem precisa receber
 * (quem chama republica), também quando a seguinte falha. Só o id do Regem é outro (ele refaz as opções
 * a cada edição) → grava, sem contar.
 */
export async function espelharEtapas(
  prisma: PrismaService,
  produtoId: string,
  doProduto: EtapaDoProduto[],
  doRegem: RegemGrupo[],
  mudou: () => void,
): Promise<void> {
  const pares = parearEtapas(doProduto, doRegem);
  // O Regem lê as etapas e as opções em consultas separadas: com ele refazendo o produto no meio, a
  // etapa chega sem opções. Aí não se sabe o que saiu de lá, e nada é tirado neste ciclo.
  let podeTirar = !doRegem.some(
    (rg, r) => !rg.opcoes?.length && pares[r] && refsDaEtapa(pares[r]).length,
  );
  for (const [r, rg] of doRegem.entries()) {
    const etapa = pares[r];
    if (!rg.opcoes?.length) continue;
    if (!etapa) {
      if (await criarEtapa(prisma, produtoId, rg, rg.ordem ?? r)) mudou();
      else podeTirar = false; // a que falta pode ser a que entra no lugar de outra
      continue;
    }
    const plano = planejar(etapa, rg);
    if (etapa.grupo._count.produtos === 1) {
      await aplicar(prisma, etapa.grupo.id, plano, mudou);
      continue;
    }
    // Serve a outros produtos, e mudar aqui mudaria neles: este produto ganha a etapa dele.
    if (!muda(plano)) continue;
    if (!(await criarEtapa(prisma, produtoId, rg, etapa.ordem))) continue;
    await prisma.produtoComplemento.delete({ where: { id: etapa.id } });
    mudou();
  }
  if (!podeTirar) return;

  // O que sobrou e é do Regem saiu de lá: a venda com esses códigos seria recusada. Só o vínculo é
  // apagado; a etapa fica na biblioteca do painel.
  const comPar = new Set(pares);
  for (const etapa of doProduto) {
    if (comPar.has(etapa) || !refsDaEtapa(etapa).length) continue;
    await prisma.produtoComplemento.delete({ where: { id: etapa.id } });
    mudou();
  }
}

interface Plano {
  etapa: Prisma.ComplementoGrupoUncheckedUpdateInput | null;
  mudar: { id: string; data: Prisma.ComplementoOpcaoUncheckedUpdateInput }[];
  /** Só o id do Regem é outro: nada que o totem veja. */
  soVinculo: {
    id: string;
    data: Prisma.ComplementoOpcaoUncheckedUpdateInput;
  }[];
  criar: { opcao: RegemOpcao; ordem: number }[];
  apagar: string[];
}

/** O totem veria diferença? */
function muda({ etapa, mudar, criar, apagar }: Plano): boolean {
  return !!etapa || mudar.length + criar.length + apagar.length > 0;
}

/** O que falta para a etapa ficar como no Regem. */
function planejar(etapa: EtapaDoProduto, rg: RegemGrupo): Plano {
  const { grupo } = etapa;
  const limites: Prisma.ComplementoGrupoUncheckedUpdateInput = {};
  if (rg.nome && rg.nome !== grupo.nome) limites.nome = rg.nome;
  const quer = limitesDaEtapa(rg);
  if (quer.min !== grupo.min) limites.min = quer.min;
  if (quer.max !== grupo.max) limites.max = quer.max;
  if (quer.obrigatorio !== grupo.obrigatorio)
    limites.obrigatorio = quer.obrigatorio;
  const repete = repeteNoRegem(rg);
  if (repete !== null && repete !== grupo.permiteRepetir)
    limites.permiteRepetir = repete;

  const plano: Plano = {
    etapa: Object.keys(limites).length ? limites : null,
    mudar: [],
    soVinculo: [],
    criar: [],
    apagar: [],
  };
  const pares = parearOpcoes(grupo.opcoes, rg.opcoes);
  rg.opcoes.forEach((ro, r) => {
    const o = grupo.opcoes[pares[r]];
    if (!o) {
      // Sem preço conhecido não nasce: viraria um adicional de graça.
      if (precoDaOpcao(ro) !== null)
        plano.criar.push({ opcao: ro, ordem: ro.ordem ?? r });
      return;
    }
    const data: Prisma.ComplementoOpcaoUncheckedUpdateInput = {};
    if (ro.nome && ro.nome !== o.nome) data.nome = ro.nome;
    const preco = precoDaOpcao(ro);
    if (preco !== null && preco !== o.precoCentavosDelta)
      data.precoCentavosDelta = preco;
    const disponivel = disponivelDaOpcao(ro);
    if (disponivel !== null && disponivel !== o.disponivel)
      data.disponivel = disponivel;
    const imagemUrl = urlPublicaOuNull(ro.imagem);
    if (imagemUrl && imagemUrl !== o.imagemUrl) data.imagemUrl = imagemUrl;

    const ref = refDoRegem(o.externalRefs);
    const codigo = codigoDaOpcao(ro);
    const regemId = idDoRegem(ro) ?? ref?.regemId ?? null;
    const codigoMudou = codigo !== (ref?.codigo ?? '');
    const vista = Object.keys(data).length > 0 || codigoMudou;
    if (codigoMudou || (codigo && regemId !== ref?.regemId)) {
      const refs = lerRefs(o.externalRefs);
      data.externalRefs = (codigo
        ? comRefDoRegem(refs, codigo, regemId)
        : refs.filter(
            (x) => x.sistema !== 'regem',
          )) as unknown as Prisma.InputJsonValue;
    }
    if (vista) plano.mudar.push({ id: o.id, data });
    else if (data.externalRefs) plano.soVinculo.push({ id: o.id, data });
  });
  const comPar = new Set(pares);
  plano.apagar = grupo.opcoes
    .filter((o, i) => !comPar.has(i) && refDoRegem(o.externalRefs))
    .map((o) => o.id);
  return plano;
}

async function aplicar(
  prisma: PrismaService,
  grupoId: string,
  plano: Plano,
  mudou: () => void,
): Promise<void> {
  if (plano.etapa) {
    await prisma.complementoGrupo.update({
      where: { id: grupoId },
      data: plano.etapa,
    });
    mudou();
  }
  for (const { id, data } of plano.mudar) {
    await prisma.complementoOpcao.update({ where: { id }, data });
    mudou();
  }
  for (const { opcao, ordem } of plano.criar) {
    await criarOpcao(prisma, grupoId, opcao, ordem);
    mudou();
  }
  for (const id of plano.apagar) {
    await prisma.complementoOpcao.delete({ where: { id } });
    mudou();
  }
  for (const { id, data } of plano.soVinculo)
    await prisma.complementoOpcao.update({ where: { id }, data });
}

/** A etapa do Regem, nova, no produto. O vínculo vem por último: pela metade, ela não aparece. */
async function criarEtapa(
  prisma: PrismaService,
  produtoId: string,
  rg: RegemGrupo,
  ordem: number,
): Promise<boolean> {
  // Uma opção sem preço conhecido: melhor a etapa como está do que nascer faltando uma.
  if (rg.opcoes.some((ro) => precoDaOpcao(ro) === null)) return false;
  const grupo = {
    nome: rg.nome,
    ...limitesDaEtapa(rg),
    permiteRepetir: repeteNoRegem(rg) ?? false,
  } satisfies Omit<Prisma.ComplementoGrupoUncheckedCreateInput, 'tenantId'>;
  const { id: grupoId } = await prisma.complementoGrupo.create({
    data: grupo as Prisma.ComplementoGrupoUncheckedCreateInput,
  });
  for (const [i, ro] of rg.opcoes.entries())
    await criarOpcao(prisma, grupoId, ro, ro.ordem ?? i);
  const vinculo = { produtoId, grupoId, ordem } satisfies Omit<
    Prisma.ProdutoComplementoUncheckedCreateInput,
    'tenantId'
  >;
  await prisma.produtoComplemento.create({
    data: vinculo as Prisma.ProdutoComplementoUncheckedCreateInput,
  });
  return true;
}

async function criarOpcao(
  prisma: PrismaService,
  grupoId: string,
  ro: RegemOpcao,
  ordem: number,
): Promise<void> {
  const codigo = codigoDaOpcao(ro);
  const data = {
    grupoId,
    nome: ro.nome,
    precoCentavosDelta: precoDaOpcao(ro) ?? 0,
    disponivel: disponivelDaOpcao(ro) ?? true,
    imagemUrl: urlPublicaOuNull(ro.imagem),
    ordem,
    externalRefs: (codigo
      ? comRefDoRegem([], codigo, idDoRegem(ro))
      : []) as unknown as Prisma.InputJsonValue,
  } satisfies Omit<Prisma.ComplementoOpcaoUncheckedCreateInput, 'tenantId'>;
  await prisma.complementoOpcao.create({
    data: data as Prisma.ComplementoOpcaoUncheckedCreateInput,
  });
}

function limitesDaEtapa(rg: RegemGrupo) {
  return {
    min: rg.min ?? 0,
    max: rg.max ?? null,
    obrigatorio: rg.obrigatorio ?? false,
  };
}

function codigoDaOpcao(ro: RegemOpcao): string {
  return (ro.codigoPdv ?? '').trim();
}

/** Os vínculos com o Regem das opções da etapa (vazio = etapa montada no painel). */
function refsDaEtapa({ grupo }: EtapaDoProduto) {
  return grupo.opcoes.flatMap((o) => refDoRegem(o.externalRefs) ?? []);
}
