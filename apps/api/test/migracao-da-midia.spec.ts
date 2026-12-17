import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import type { ConfigService } from '@nestjs/config';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MidiaService } from '../src/midia/midia.service';
import {
  MigracaoDaMidiaService,
  type OrigemDosArquivos,
  origemDoSupabase,
} from '../src/midia/migracao-da-midia.service';
import { comandoDaTroca } from '../src/midia/trocar-enderecos';
import type { PrismaService } from '../src/prisma/prisma.service';

/**
 * A migração dos arquivos do Supabase para a pasta da VPS: copia tudo, só então troca os endereços
 * no banco (com qualquer falha, não troca), pula o que já está na pasta, ignora os marcadores de pasta
 * do Supabase e confere de novo depois da troca. O S3 é falso; a pasta e o serviço de mídia são de verdade.
 */

const ANTIGO = 'https://ref.supabase.co/storage/v1/object/public/gogem-midia/';
const NOVO = 'https://api.gogem.com.br/arquivos/';

function config(env: Record<string, string | undefined>): ConfigService {
  return { get: (k: string) => env[k] } as unknown as ConfigService;
}

type Objeto = {
  chave: string;
  bytes: Buffer;
  corta?: boolean;
  falha?: boolean;
};

/** S3 falso: lista em páginas de 2 e devolve o conteúdo (ou corta/falha onde pedido). */
function s3Falso(objetos: Objeto[]) {
  const gets: string[] = [];
  const send = vi.fn(async (cmd: unknown) => {
    if (cmd instanceof ListObjectsV2Command) {
      const inicio = Number(cmd.input.ContinuationToken ?? 0);
      const pagina = objetos.slice(inicio, inicio + 2);
      const proximo = inicio + 2;
      return {
        Contents: pagina.map((o) => ({ Key: o.chave, Size: o.bytes.length })),
        IsTruncated: proximo < objetos.length,
        NextContinuationToken:
          proximo < objetos.length ? String(proximo) : undefined,
      };
    }
    if (cmd instanceof GetObjectCommand) {
      const chave = cmd.input.Key ?? '';
      gets.push(chave);
      const o = objetos.find((x) => x.chave === chave);
      if (!o || o.falha) throw new Error('S3 fora');
      const bytes = o.corta ? o.bytes.subarray(0, 1) : o.bytes;
      return { Body: Readable.from([bytes]), ContentLength: o.bytes.length };
    }
    throw new Error('comando inesperado');
  });
  return { s3: { send }, gets };
}

/** Prisma falso: o information_schema devolve 2 colunas; guarda cada troca pedida. */
function prismaFalso() {
  const comandos: { sql: string; de: string; para: string }[] = [];
  const tx = {
    $executeRawUnsafe: vi.fn(async (sql: string, de: string, para: string) => {
      comandos.push({ sql, de, para });
      return sql.includes('"menu_versions"') ? 1 : 3;
    }),
  };
  const prisma = {
    $queryRaw: vi.fn(async () => [
      { tabela: 'auditorias', coluna: 'detalhe', tipo: 'text' },
      { tabela: 'menu_versions', coluna: 'snapshot', tipo: 'jsonb' },
      { tabela: 'produtos', coluna: 'imagemUrl', tipo: 'text' },
    ]),
    $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) =>
      fn(tx),
    ),
  };
  return {
    prisma: prisma as unknown as PrismaService,
    comandos,
    $transaction: prisma.$transaction,
  };
}

describe('MigracaoDaMidiaService', () => {
  let pasta = '';
  let midia: MidiaService;

  beforeEach(() => {
    pasta = mkdtempSync(join(tmpdir(), 'gogem-migra-'));
    midia = new MidiaService(
      config({
        MIDIA_PASTA: pasta,
        MIDIA_URL_PUBLICA: 'https://api.gogem.com.br/arquivos',
      }),
    );
  });
  afterEach(() => rmSync(pasta, { recursive: true, force: true }));

  function servico(prisma: PrismaService) {
    return new MigracaoDaMidiaService(config({}), prisma, midia);
  }
  function origem(s3: { send: unknown }): OrigemDosArquivos {
    return {
      s3: s3 as OrigemDosArquivos['s3'],
      bucket: 'gogem-midia',
      prefixo: ANTIGO,
    };
  }

  it('copia tudo (em páginas), ignora o marcador de pasta e só então troca os endereços', async () => {
    const { s3, gets } = s3Falso([
      {
        chave: 'kiosk/releases/.emptyFolderPlaceholder',
        bytes: Buffer.alloc(0),
      },
      { chave: 't/produtos/a.jpg', bytes: Buffer.from('foto-a') },
      { chave: 't/carrossel-ia/v.mp4', bytes: Buffer.from('video') },
      { chave: 'kiosk/releases/43-x.apk', bytes: Buffer.from('PK-apk') },
      { chave: 'kiosk/windows/1.0 beta-y.zip', bytes: Buffer.from('PK-zip') },
    ]);
    const p = prismaFalso();
    const r = await servico(p.prisma).migrar(origem(s3));

    expect(r).toMatchObject({
      copiados: 4,
      jaEstavam: 0,
      ignorados: 1,
      falhas: [],
      copiadosDepois: 0,
    });
    expect(gets).toHaveLength(4);
    expect(readFileSync(join(pasta, 't', 'produtos', 'a.jpg'), 'utf8')).toBe(
      'foto-a',
    );
    expect(
      readFileSync(join(pasta, 'kiosk', 'windows', '1.0 beta-y.zip'), 'utf8'),
    ).toBe('PK-zip');

    // A auditoria fica como estava; as outras colunas trocam o começo antigo pelo novo.
    expect(p.comandos.map((c) => c.sql)).toEqual([
      comandoDaTroca({
        tabela: 'menu_versions',
        coluna: 'snapshot',
        tipo: 'jsonb',
      }),
      comandoDaTroca({ tabela: 'produtos', coluna: 'imagemUrl', tipo: 'text' }),
    ]);
    expect(p.comandos.every((c) => c.de === ANTIGO && c.para === NOVO)).toBe(
      true,
    );
    expect(r?.trocas).toEqual([
      { tabela: 'menu_versions', coluna: 'snapshot', linhas: 1 },
      { tabela: 'produtos', coluna: 'imagemUrl', linhas: 3 },
    ]);
  });

  it('com um arquivo que não veio, NENHUM endereço é trocado (os outros ficam copiados)', async () => {
    const { s3 } = s3Falso([
      { chave: 't/produtos/a.jpg', bytes: Buffer.from('foto-a') },
      { chave: 't/produtos/b.jpg', bytes: Buffer.from('foto-b'), falha: true },
    ]);
    const p = prismaFalso();
    const r = await servico(p.prisma).migrar(origem(s3));
    expect(r?.copiados).toBe(1);
    expect(r?.falhas).toEqual(['t/produtos/b.jpg: S3 fora']);
    expect(p.$transaction).not.toHaveBeenCalled();
    expect(r?.trocas).toEqual([]);
  });

  it('cópia cortada conta como falha e não fica na pasta', async () => {
    const { s3 } = s3Falso([
      {
        chave: 'kiosk/releases/43-x.apk',
        bytes: Buffer.from('PK-apk'),
        corta: true,
      },
    ]);
    const p = prismaFalso();
    const r = await servico(p.prisma).migrar(origem(s3));
    expect(r?.falhas[0]).toContain('cópia incompleta');
    expect(await midia.tamanhoNaPasta('kiosk/releases/43-x.apk')).toBeNull();
    expect(p.$transaction).not.toHaveBeenCalled();
  });

  it('o que já está na pasta com o mesmo tamanho não baixa de novo', async () => {
    mkdirSync(join(pasta, 't', 'produtos'), { recursive: true });
    writeFileSync(join(pasta, 't', 'produtos', 'a.jpg'), 'foto-a');
    const { s3, gets } = s3Falso([
      { chave: 't/produtos/a.jpg', bytes: Buffer.from('foto-a') },
    ]);
    const r = await servico(prismaFalso().prisma).migrar(origem(s3));
    expect(r).toMatchObject({ copiados: 0, jaEstavam: 1, falhas: [] });
    expect(gets).toEqual([]);
  });

  it('chave que não pode virar caminho é falha (não troca)', async () => {
    const { s3 } = s3Falso([
      { chave: 'a/../../fora.jpg', bytes: Buffer.from('x') },
    ]);
    const p = prismaFalso();
    const r = await servico(p.prisma).migrar(origem(s3));
    expect(r?.falhas).toHaveLength(1);
    expect(p.$transaction).not.toHaveBeenCalled();
  });

  it('duas passadas ao mesmo tempo viram uma só', async () => {
    const { s3 } = s3Falso([
      { chave: 't/produtos/a.jpg', bytes: Buffer.from('foto-a') },
    ]);
    const s = servico(prismaFalso().prisma);
    const [a, b] = await Promise.all([
      s.migrar(origem(s3)),
      s.migrar(origem(s3)),
    ]);
    expect(a).toBe(b);
  });

  it('sem a pasta ligada ou sem a origem: não há o que migrar', async () => {
    const semPasta = new MidiaService(config({}));
    const s = new MigracaoDaMidiaService(
      config({}),
      prismaFalso().prisma,
      semPasta,
    );
    const { s3 } = s3Falso([]);
    expect(await s.migrar(origem(s3))).toBeNull();
    expect(await servico(prismaFalso().prisma).migrar(null)).toBeNull();
    expect(
      await servico(prismaFalso().prisma).migrar({ erro: 'x' }),
    ).toBeNull();
  });
});

describe('origemDoSupabase', () => {
  const env = (e: Record<string, string>) => (k: string) => e[k];

  it('sem as S3_*: não há origem', () => {
    expect(origemDoSupabase(env({}))).toBeNull();
    expect(
      origemDoSupabase(
        env({ S3_ENDPOINT: 'https://x.supabase.co/storage/v1/s3' }),
      ),
    ).toBeNull();
  });

  it('o endereço antigo sai do endpoint do Supabase', () => {
    const o = origemDoSupabase(
      env({
        S3_ENDPOINT: 'https://ref.supabase.co/storage/v1/s3/',
        S3_ACCESS_KEY: 'a',
        S3_SECRET_KEY: 'b',
        S3_BUCKET: 'gogem-midia',
      }),
    );
    expect(o).toMatchObject({ bucket: 'gogem-midia', prefixo: ANTIGO });
  });

  it('endpoint que não é do Supabase: erro (não se deduz o endereço antigo)', () => {
    const o = origemDoSupabase(
      env({
        S3_ENDPOINT: 'http://gogem-media:9000',
        S3_ACCESS_KEY: 'a',
        S3_SECRET_KEY: 'b',
        S3_BUCKET: 'g',
      }),
    );
    expect(o).toHaveProperty('erro');
  });
});

describe('comandoDaTroca', () => {
  it('texto troca direto; JSON troca pelo texto e volta ao tipo; nomes entre aspas', () => {
    expect(
      comandoDaTroca({ tabela: 'produtos', coluna: 'imagemUrl', tipo: 'text' }),
    ).toBe(
      'update "produtos" set "imagemUrl" = replace("imagemUrl", $1, $2) where strpos("imagemUrl", $1) > 0',
    );
    expect(
      comandoDaTroca({
        tabela: 'aparencias',
        coluna: 'descansoMidias',
        tipo: 'jsonb',
      }),
    ).toBe(
      'update "aparencias" set "descansoMidias" = replace("descansoMidias"::text, $1, $2)::jsonb where strpos("descansoMidias"::text, $1) > 0',
    );
    expect(
      comandoDaTroca({ tabela: 'a"b', coluna: 'c', tipo: 'json' }),
    ).toContain('"a""b"');
  });
});
