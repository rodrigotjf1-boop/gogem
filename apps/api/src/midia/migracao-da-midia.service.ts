import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';
import { PrismaService } from '../prisma/prisma.service';
import { MidiaService } from './midia.service';
import { type TrocaFeita, trocarEnderecosNoBanco } from './trocar-enderecos';

/**
 * Espera depois de subir (como a `SegredosMigracao`): durante a implantação o container anterior
 * ainda atende por alguns segundos, sem a rota `/arquivos` e mandando foto nova ao Supabase —
 * trocar os endereços antes de ele sair deixaria foto apontando para onde ninguém serve.
 */
export const ATRASO_DA_MIGRACAO_DA_MIDIA_MS = 3 * 60_000;
/** Faltou algum arquivo (rede, S3 fora): tenta de novo depois disso, até dar certo. */
export const NOVA_TENTATIVA_DA_MIGRACAO_MS = 15 * 60_000;

/** De onde vêm os arquivos antigos: o S3 do Supabase, o único com o formato de endereço conhecido. */
export interface OrigemDosArquivos {
  s3: Pick<S3Client, 'send'>;
  bucket: string;
  /** O começo dos endereços antigos: `https://<ref>.supabase.co/storage/v1/object/public/<bucket>/`. */
  prefixo: string;
}

/**
 * A origem pelas S3_* do ambiente. Sem elas: `null` (não há o que trazer). Endpoint que não é o do
 * Supabase: `{ erro }` — o endereço público antigo não se deduz, então nada é trocado.
 */
export function origemDoSupabase(
  env: (nome: string) => string | undefined,
): OrigemDosArquivos | { erro: string } | null {
  const endpoint = (env('S3_ENDPOINT') ?? '').trim();
  const accessKeyId = (env('S3_ACCESS_KEY') ?? '').trim();
  const secretAccessKey = (env('S3_SECRET_KEY') ?? '').trim();
  const bucket = (env('S3_BUCKET') ?? '').trim();
  if (!endpoint || !accessKeyId || !secretAccessKey || !bucket) return null;
  const supabase = /\/storage\/v1\/s3\/?$/;
  if (!supabase.test(endpoint))
    return {
      erro: 'S3_ENDPOINT não é o do Supabase (…/storage/v1/s3): o endereço antigo dos arquivos não se deduz, nada foi copiado nem trocado.',
    };
  return {
    s3: new S3Client({
      endpoint,
      region: (env('S3_REGION') ?? '').trim() || 'us-east-1',
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    }),
    bucket,
    prefixo: `${endpoint.replace(supabase, '')}/storage/v1/object/public/${bucket}/`,
  };
}

/** O que uma passada fez — só contagens, chaves e nomes de coluna (nunca conteúdo). */
export interface ResumoDaMigracaoDaMidia {
  /** Arquivos trazidos do Supabase nesta passada. */
  copiados: number;
  /** Já estavam na pasta com o mesmo tamanho. */
  jaEstavam: number;
  /** Marcadores de pasta do Supabase (`.emptyFolderPlaceholder`), que não são arquivo. */
  ignorados: number;
  /** `chave: motivo` do que não veio — com alguma, os endereços NÃO são trocados. */
  falhas: string[];
  /** Onde os endereços foram trocados. */
  trocas: TrocaFeita[];
  /** Trazidos na conferência depois da troca (chegaram ao Supabase no meio). */
  copiadosDepois: number;
}

type Contagem = Pick<
  ResumoDaMigracaoDaMidia,
  'copiados' | 'jaEstavam' | 'ignorados' | 'falhas'
>;

/**
 * Leva os arquivos do Supabase para a pasta da VPS e troca os endereços gravados no banco.
 *
 * - Roda sozinha ao subir, só com a pasta ligada (`MIDIA_PASTA`) E as S3_* ainda no ambiente;
 *   tirar as S3_* depois de conferido encerra (e desliga o Supabase de vez).
 * - Copia TUDO antes de trocar: com qualquer falha, nenhum endereço muda e tenta de novo em 15 min.
 * - Idempotente: arquivo já na pasta com o mesmo tamanho não baixa de novo; endereço trocado não
 *   casa mais. Depois da troca, uma conferência traz o que chegou ao Supabase no meio.
 * - Não trava a subida e nunca rejeita: o resultado (e a falha) vão ao log.
 */
@Injectable()
export class MigracaoDaMidiaService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(MigracaoDaMidiaService.name);
  private readonly origem: OrigemDosArquivos | { erro: string } | null;
  private timer?: ReturnType<typeof setTimeout>;
  private emCurso: Promise<ResumoDaMigracaoDaMidia | null> | null = null;

  constructor(
    config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly midia: MidiaService,
  ) {
    this.origem = origemDoSupabase((nome) => config.get<string>(nome));
  }

  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    if (this.midia.modo !== 'disco' || !this.origem) return;
    if ('erro' in this.origem) {
      this.logger.error(`migração dos arquivos parada: ${this.origem.erro}`);
      return;
    }
    this.agendar(ATRASO_DA_MIGRACAO_DA_MIDIA_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  private agendar(ms: number): void {
    this.timer = setTimeout(() => void this.passada(), ms);
    this.timer.unref?.();
  }

  /** Uma passada pelo relógio: nunca rejeita; com falha, agenda a próxima. */
  private async passada(): Promise<void> {
    try {
      const r = await this.migrar();
      if (r && r.falhas.length > 0) this.agendar(NOVA_TENTATIVA_DA_MIGRACAO_MS);
    } catch (e) {
      this.logger.error(
        `migração dos arquivos falhou (tenta de novo em 15 min): ${
          e instanceof Error ? e.message : String(e)
        }`,
      );
      this.agendar(NOVA_TENTATIVA_DA_MIGRACAO_MS);
    }
  }

  /**
   * Uma passada inteira; duas ao mesmo tempo viram uma só. `null` = não há o que migrar. A origem
   * é a do ambiente (os testes passam um S3 falso).
   */
  migrar(
    origem: OrigemDosArquivos | { erro: string } | null = this.origem,
  ): Promise<ResumoDaMigracaoDaMidia | null> {
    if (!this.emCurso)
      this.emCurso = this.executar(origem).finally(() => {
        this.emCurso = null;
      });
    return this.emCurso;
  }

  private async executar(
    origem: OrigemDosArquivos | { erro: string } | null,
  ): Promise<ResumoDaMigracaoDaMidia | null> {
    const prefixoNovo = this.midia.prefixoDosEnderecos();
    if (!prefixoNovo || !origem || 'erro' in origem) return null;

    const resumo: ResumoDaMigracaoDaMidia = {
      copiados: 0,
      jaEstavam: 0,
      ignorados: 0,
      falhas: [],
      trocas: [],
      copiadosDepois: 0,
    };
    await this.copiar(origem, resumo);
    if (resumo.falhas.length > 0) {
      this.logger.warn(
        `arquivos do Supabase: ${resumo.copiados} copiados, ${resumo.jaEstavam} já estavam; ` +
          `${resumo.falhas.length} não vieram — nenhum endereço trocado, nova tentativa em 15 min. ` +
          resumo.falhas.slice(0, 10).join(' | '),
      );
      return resumo;
    }

    resumo.trocas = await trocarEnderecosNoBanco(
      this.prisma,
      origem.prefixo,
      prefixoNovo,
    );

    const depois: Contagem = {
      copiados: 0,
      jaEstavam: 0,
      ignorados: 0,
      falhas: [],
    };
    await this.copiar(origem, depois);
    resumo.copiadosDepois = depois.copiados;
    resumo.falhas.push(...depois.falhas);

    const trocas = resumo.trocas.length
      ? resumo.trocas
          .map((t) => `${t.tabela}.${t.coluna} (${t.linhas})`)
          .join(', ')
      : 'nenhum endereço antigo no banco';
    const linha =
      `arquivos do Supabase na pasta: ${resumo.copiados} copiados, ${resumo.jaEstavam} já estavam, ` +
      `${resumo.ignorados} marcadores ignorados; endereços trocados: ${trocas}; ` +
      `conferência depois: ${resumo.copiadosDepois} copiados`;
    if (depois.falhas.length > 0) {
      this.logger.warn(
        `${linha}; ${depois.falhas.length} não vieram na conferência — nova tentativa em 15 min. ` +
          depois.falhas.slice(0, 10).join(' | '),
      );
    } else if (
      resumo.copiados + resumo.copiadosDepois === 0 &&
      !resumo.trocas.length
    ) {
      this.logger.log(
        `${linha}. Tudo já está na pasta: as S3_* podem sair do ambiente.`,
      );
    } else {
      this.logger.log(linha);
    }
    return resumo;
  }

  /** Traz da origem tudo o que ainda não está na pasta com o mesmo tamanho. */
  private async copiar(o: OrigemDosArquivos, c: Contagem): Promise<void> {
    let token: string | undefined;
    do {
      const pagina = await o.s3.send(
        new ListObjectsV2Command({
          Bucket: o.bucket,
          ContinuationToken: token,
        }),
      );
      for (const objeto of pagina.Contents ?? []) {
        const chave = objeto.Key ?? '';
        if (
          !chave ||
          chave.endsWith('/') ||
          chave.split('/').pop() === '.emptyFolderPlaceholder'
        ) {
          c.ignorados += 1;
          continue;
        }
        try {
          const naPasta = await this.midia.tamanhoNaPasta(chave);
          if (naPasta !== null && naPasta === objeto.Size) {
            c.jaEstavam += 1;
            continue;
          }
          const r = await o.s3.send(
            new GetObjectCommand({ Bucket: o.bucket, Key: chave }),
          );
          if (!r.Body) throw new Error('o S3 não devolveu o conteúdo');
          await this.midia.guardarDoFluxo(
            chave,
            r.Body as Readable,
            objeto.Size ?? r.ContentLength,
          );
          c.copiados += 1;
        } catch (e) {
          c.falhas.push(
            `${chave}: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      token = pagina.IsTruncated ? pagina.NextContinuationToken : undefined;
    } while (token);
  }
}
