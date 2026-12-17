import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  caminhoNaPasta,
  type ConfigDoDisco,
  lerConfigDoDisco,
  urlDaChave,
} from './armazenamento-em-disco';

/** Onde os arquivos ficam agora. */
export type ModoDaMidia = 'disco' | 's3';

const NAO_CONFIGURADO =
  'Armazenamento de mídia não configurado: defina MIDIA_PASTA e MIDIA_URL_PUBLICA (pasta na VPS) ' +
  'ou S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY, S3_SECRET_KEY e S3_BUCKET no ambiente da API.';

/**
 * MidiaService — onde ficam as fotos, as mídias do carrossel e os pacotes do totem.
 *
 * Dois destinos, escolhidos pelo ambiente (EasyPanel):
 * - **Pasta na VPS** (`MIDIA_PASTA` + `MIDIA_URL_PUBLICA`): um volume que a própria API serve em
 *   `/arquivos/...` (ver `servir-arquivos.ts`). Vence quando está ligado e certo.
 * - **S3 de antes** (`S3_ENDPOINT`… — o Supabase Storage): a URL pública sai do formato do Supabase
 *   (`.../storage/v1/object/public/<bucket>/<key>`). Fica como volta enquanto as S3_* existirem, e
 *   é de onde a `MigracaoDaMidiaService` copia os arquivos antigos para a pasta.
 *
 * Sem nenhum dos dois, o envio responde 400 explicando o que falta (o resto da API funciona normal).
 * A chave (`<empresa>/produtos/<id>.jpg`, `kiosk/releases/…`) é a mesma nos dois destinos.
 */
@Injectable()
export class MidiaService {
  private readonly logger = new Logger(MidiaService.name);
  private readonly s3: S3Client | null;
  private readonly bucket: string;
  private readonly publicBase: string;
  private readonly disco: ConfigDoDisco | null;

  constructor(config: ConfigService) {
    const endpoint = config.get<string>('S3_ENDPOINT');
    const region = config.get<string>('S3_REGION') ?? 'us-east-1';
    const accessKeyId = config.get<string>('S3_ACCESS_KEY');
    const secretAccessKey = config.get<string>('S3_SECRET_KEY');
    this.bucket = config.get<string>('S3_BUCKET') ?? '';
    // Supabase: endpoint = https://<ref>.supabase.co/storage/v1/s3
    this.publicBase = endpoint
      ? endpoint.replace(/\/storage\/v1\/s3\/?$/, '')
      : '';
    this.s3 =
      endpoint && accessKeyId && secretAccessKey
        ? new S3Client({
            endpoint,
            region,
            forcePathStyle: true,
            credentials: { accessKeyId, secretAccessKey },
          })
        : null;

    const disco = lerConfigDoDisco({
      pasta: config.get<string>('MIDIA_PASTA'),
      urlPublica: config.get<string>('MIDIA_URL_PUBLICA'),
      producao: config.get<string>('NODE_ENV') === 'production',
    });
    if (disco && 'erro' in disco) {
      this.logger.error(
        `armazenamento na pasta NÃO ligado: ${disco.erro}${
          this.s3 ? ' Os arquivos seguem no S3 de antes.' : ''
        }`,
      );
      this.disco = null;
    } else {
      this.disco = disco;
    }
    if (this.disco)
      this.logger.log(
        `arquivos na pasta ${this.disco.pasta}, servidos em ${this.disco.urlPublica}`,
      );
  }

  /** Onde um arquivo novo vai agora (`null` = nenhum armazenamento configurado). */
  get modo(): ModoDaMidia | null {
    if (this.disco) return 'disco';
    return this.s3 && this.bucket ? 's3' : null;
  }

  /** A pasta que a rota `/arquivos` serve — só com o disco ligado. */
  pastaDosArquivos(): string | null {
    return this.disco?.pasta ?? null;
  }

  /** O começo de todo endereço da pasta (`https://…/arquivos/`) — só com o disco ligado. */
  prefixoDosEnderecos(): string | null {
    return this.disco ? `${this.disco.urlPublica}/` : null;
  }

  /** Sobe um arquivo e devolve a URL pública. Escopo por tenant no caminho. */
  async upload(
    tenantId: string,
    buffer: Buffer,
    contentType: string,
    ext: string,
  ): Promise<string> {
    const key = `${tenantId}/produtos/${randomUUID()}${ext}`;
    return this.guardar(key, buffer, contentType);
  }

  /**
   * Sobe um binário arbitrário (ex.: APK do totem) numa chave dada e devolve a
   * URL pública. Usado pela publicação de release do totem (auto-update).
   */
  async uploadBinario(
    key: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<string> {
    return this.guardar(key, buffer, contentType);
  }

  /**
   * Apaga um objeto pela chave (ex.: a criação com IA descartada ou vencida, que não está no
   * carrossel). Sem armazenamento configurado, não há o que apagar.
   */
  async apagar(key: string): Promise<void> {
    if (this.disco) {
      await rm(this.caminho(key), { force: true });
      return;
    }
    if (!this.s3 || !this.bucket) return;
    await this.s3.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  /**
   * Lê de volta um objeto guardado (ex.: o vídeo da loja que volta ao DMS Graph para tirar a capa).
   * Passou de `maxBytes`: null, sem ler o corpo inteiro. Sem armazenamento configurado, lança.
   */
  async ler(key: string, maxBytes: number): Promise<Buffer | null> {
    if (this.disco) {
      const caminho = this.caminho(key);
      const info = await stat(caminho);
      if (info.size > maxBytes) return null;
      const bytes = await readFile(caminho);
      return bytes.length > maxBytes ? null : bytes;
    }
    if (!this.s3 || !this.bucket) {
      throw new BadRequestException('Storage de mídia não configurado.');
    }
    const r = await this.s3.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    if ((r.ContentLength ?? 0) > maxBytes || !r.Body) {
      (r.Body as { destroy?: () => void } | undefined)?.destroy?.();
      return null;
    }
    const bytes = Buffer.from(await r.Body.transformToByteArray());
    return bytes.length > maxBytes ? null : bytes;
  }

  /**
   * O tamanho do arquivo da chave na pasta, ou `null` quando ainda não está lá (a migração pula o que
   * já copiou). Chave que não pode virar caminho: lança.
   */
  async tamanhoNaPasta(key: string): Promise<number | null> {
    try {
      return (await stat(this.caminho(key))).size;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  }

  /**
   * Grava na pasta o que chega por um fluxo (a cópia de um arquivo do S3 de antes), conferindo o
   * tamanho esperado ANTES de pôr no lugar: cortado no meio, o arquivo velho (se havia) fica.
   */
  async guardarDoFluxo(
    key: string,
    corpo: Readable,
    tamanhoEsperado?: number,
  ): Promise<void> {
    const caminho = this.caminho(key);
    await mkdir(dirname(caminho), { recursive: true });
    const tmp = join(dirname(caminho), `.${randomUUID()}.tmp`);
    try {
      await pipeline(corpo, createWriteStream(tmp));
      const gravado = (await stat(tmp)).size;
      if (tamanhoEsperado !== undefined && gravado !== tamanhoEsperado)
        throw new Error(
          `cópia incompleta (${gravado} de ${tamanhoEsperado} bytes)`,
        );
      await rename(tmp, caminho);
    } catch (e) {
      await rm(tmp, { force: true });
      throw e;
    }
  }

  private async guardar(
    key: string,
    buffer: Buffer,
    contentType: string,
  ): Promise<string> {
    if (this.disco) {
      const caminho = this.caminho(key);
      await mkdir(dirname(caminho), { recursive: true });
      // Gravação atômica: o arquivo só aparece inteiro (o temporário começa com ponto — a rota não o
      // serve e a migração não o conta).
      const tmp = join(dirname(caminho), `.${randomUUID()}.tmp`);
      try {
        await writeFile(tmp, buffer);
        await rename(tmp, caminho);
      } catch (e) {
        await rm(tmp, { force: true });
        throw e;
      }
      return urlDaChave(this.disco.urlPublica, key);
    }
    if (!this.s3 || !this.bucket) {
      throw new BadRequestException(NAO_CONFIGURADO);
    }
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: buffer,
        ContentType: contentType,
        CacheControl: 'public, max-age=31536000, immutable',
      }),
    );
    return `${this.publicBase}/storage/v1/object/public/${this.bucket}/${key}`;
  }

  /** O caminho da chave na pasta; chave que sairia dela (ou com parte começando por ponto) é recusada. */
  private caminho(key: string): string {
    if (!this.disco) throw new BadRequestException(NAO_CONFIGURADO);
    const caminho = caminhoNaPasta(this.disco.pasta, key);
    if (!caminho) throw new BadRequestException('Chave de arquivo inválida.');
    return caminho;
  }
}
