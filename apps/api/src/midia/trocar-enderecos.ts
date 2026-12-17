import type { PrismaClient } from '@prisma/client';

/**
 * Tabelas que a troca de endereço NÃO toca: o histórico (auditoria e telemetria guardam o que
 * aconteceu, com o endereço daquela hora), o estado de segurança e o controle das migrations.
 */
export const TABELAS_FORA_DA_TROCA: ReadonlySet<string> = new Set([
  '_prisma_migrations',
  'auditorias',
  'org_auditorias',
  'telemetria_eventos',
  'senha_tentativas',
]);

/** Uma coluna de texto ou JSON do banco. */
export interface ColunaDeTexto {
  tabela: string;
  coluna: string;
  /** `text` | `character varying` | `json` | `jsonb` (o `data_type` do information_schema). */
  tipo: string;
}

/** O que a troca mudou numa coluna (só contagem — nunca o conteúdo). */
export interface TrocaFeita {
  tabela: string;
  coluna: string;
  linhas: number;
}

function nomeSql(nome: string): string {
  return `"${nome.replace(/"/g, '""')}"`;
}

/**
 * O comando que troca `$1` por `$2` dentro da coluna, só nas linhas que têm `$1`. JSON se troca
 * pelo texto e volta ao tipo (o endereço é um valor de texto dentro dele: no Postgres a barra não
 * sai escapada).
 */
export function comandoDaTroca(c: ColunaDeTexto): string {
  const t = nomeSql(c.tabela);
  const col = nomeSql(c.coluna);
  if (c.tipo === 'json' || c.tipo === 'jsonb')
    return `update ${t} set ${col} = replace(${col}::text, $1, $2)::${c.tipo} where strpos(${col}::text, $1) > 0`;
  return `update ${t} set ${col} = replace(${col}, $1, $2) where strpos(${col}, $1) > 0`;
}

/**
 * Troca o começo de endereço `de` por `para` em TODA coluna de texto e JSON das tabelas do esquema
 * atual (fotos de produto, categoria e opção, logo e mídias do descanso, criações com IA, pacotes do
 * totem e o cardápio publicado guardado), menos as de `TABELAS_FORA_DA_TROCA`. Tudo numa transação:
 * ou troca em todas, ou em nenhuma. Idempotente: trocado, o endereço velho não casa mais.
 * Coluna nova que guardar endereço entra sozinha (lê o information_schema, não uma lista).
 */
export async function trocarEnderecosNoBanco(
  prisma: Pick<PrismaClient, '$queryRaw' | '$transaction'>,
  de: string,
  para: string,
): Promise<TrocaFeita[]> {
  if (!de || !para || de === para) return [];
  const colunas = await prisma.$queryRaw<ColunaDeTexto[]>`
    select c.table_name::text as tabela, c.column_name::text as coluna, c.data_type::text as tipo
      from information_schema.columns c
      join information_schema.tables t
        on t.table_schema = c.table_schema and t.table_name = c.table_name
     where c.table_schema = current_schema()
       and t.table_type = 'BASE TABLE'
       and c.data_type in ('text', 'character varying', 'json', 'jsonb')
     order by c.table_name, c.column_name`;
  const alvo = colunas.filter((c) => !TABELAS_FORA_DA_TROCA.has(c.tabela));
  return prisma.$transaction(
    async (tx) => {
      const feitas: TrocaFeita[] = [];
      for (const c of alvo) {
        const linhas = await tx.$executeRawUnsafe(comandoDaTroca(c), de, para);
        if (linhas > 0)
          feitas.push({ tabela: c.tabela, coluna: c.coluna, linhas });
      }
      return feitas;
    },
    { maxWait: 10_000, timeout: 120_000 },
  );
}
