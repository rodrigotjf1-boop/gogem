import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import helmet from 'helmet';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  caminhoNaPasta,
  chaveSegura,
  lerConfigDoDisco,
  urlDaChave,
} from '../src/midia/armazenamento-em-disco';
import { MidiaService } from '../src/midia/midia.service';
import { servirArquivos } from '../src/midia/servir-arquivos';

/**
 * O armazenamento na pasta da VPS: as regras puras (chave, caminho, endereço, configuração), o
 * serviço gravando, lendo e apagando de verdade numa pasta temporária, e a rota `/arquivos`
 * servindo de verdade (um app Nest no ar, com o `helmet` depois dela como no `main.ts`).
 */

function config(env: Record<string, string | undefined>): ConfigService {
  return { get: (k: string) => env[k] } as unknown as ConfigService;
}

describe('chave e caminho na pasta', () => {
  it('aceita as chaves que o GoGeM grava', () => {
    for (const c of [
      'c8bbacc9-faee-4700-9360-51b329400000/produtos/0a1b.jpg',
      'kiosk/releases/43-6d0f.apk',
      'kiosk/windows/1.0 beta-77aa.zip',
      'c8bbacc9/carrossel-ia/abc.mp4',
    ])
      expect(chaveSegura(c)).toBe(true);
  });

  it('recusa o que sairia da pasta ou seria um temporário', () => {
    for (const c of [
      '',
      '/etc/passwd',
      '../fora.jpg',
      'a/../../fora.jpg',
      'a/./b.jpg',
      'a//b.jpg',
      'a/.x.tmp',
      '.emptyFolderPlaceholder',
      'a\\..\\b.jpg',
      'a/b\0.jpg',
      'x'.repeat(1025),
    ])
      expect(chaveSegura(c)).toBe(false);
  });

  it('o caminho fica sempre dentro da pasta', () => {
    const pasta = join(tmpdir(), 'midia-x');
    expect(caminhoNaPasta(pasta, 'a/b.jpg')).toBe(join(pasta, 'a', 'b.jpg'));
    expect(caminhoNaPasta(pasta, '../b.jpg')).toBeNull();
  });

  it('o endereço codifica cada parte e mantém as barras', () => {
    expect(
      urlDaChave(
        'https://api.gogem.com.br/arquivos',
        'kiosk/windows/1.0 beta.zip',
      ),
    ).toBe('https://api.gogem.com.br/arquivos/kiosk/windows/1.0%20beta.zip');
  });
});

describe('configuração do disco (MIDIA_PASTA e MIDIA_URL_PUBLICA)', () => {
  const url = 'https://api.gogem.com.br/arquivos/';

  it('sem as duas: não está ligado', () => {
    expect(lerConfigDoDisco({ producao: true })).toBeNull();
  });

  it('pasta relativa, endereço torto ou http em produção: erro com o motivo', () => {
    expect(
      lerConfigDoDisco({
        pasta: 'data/midia',
        urlPublica: url,
        producao: false,
      }),
    ).toHaveProperty('erro');
    expect(
      lerConfigDoDisco({
        pasta: '/data/midia',
        urlPublica: 'nada',
        producao: false,
      }),
    ).toHaveProperty('erro');
    expect(
      lerConfigDoDisco({
        pasta: '/data/midia',
        urlPublica: 'http://api.gogem.com.br/arquivos',
        producao: true,
        dispositivoDe: (c) => (c === '/' ? 1 : 2),
      }),
    ).toHaveProperty('erro');
    expect(
      lerConfigDoDisco({
        pasta: '/data/midia',
        urlPublica: `${url}?x=1`,
        producao: false,
      }),
    ).toHaveProperty('erro');
  });

  it('em produção a pasta tem de ser um volume (outro dispositivo que a raiz)', () => {
    const naoVolume = lerConfigDoDisco({
      pasta: '/data/midia',
      urlPublica: url,
      producao: true,
      dispositivoDe: () => 7,
    });
    expect(naoVolume).toHaveProperty('erro');
    expect((naoVolume as { erro: string }).erro).toContain('não é um volume');

    const semPasta = lerConfigDoDisco({
      pasta: '/data/midia',
      urlPublica: url,
      producao: true,
      dispositivoDe: (c) => {
        if (c !== '/') throw new Error('ENOENT');
        return 1;
      },
    });
    expect((semPasta as { erro: string }).erro).toContain('não existe');

    expect(
      lerConfigDoDisco({
        pasta: '/data/midia',
        urlPublica: url,
        producao: true,
        dispositivoDe: (c) => (c === '/' ? 1 : 2),
      }),
    ).toEqual({
      pasta: '/data/midia',
      urlPublica: 'https://api.gogem.com.br/arquivos',
    });
  });
});

describe('MidiaService na pasta', () => {
  let pasta = '';
  let midia: MidiaService;
  const URL_PUBLICA = 'https://api.gogem.com.br/arquivos';

  beforeAll(() => {
    pasta = mkdtempSync(join(tmpdir(), 'gogem-midia-'));
    midia = new MidiaService(
      config({
        MIDIA_PASTA: pasta,
        MIDIA_URL_PUBLICA: URL_PUBLICA,
        // As S3_* juntas: a pasta vence (o S3 fica só para a migração).
        S3_ENDPOINT: 'https://ref.supabase.co/storage/v1/s3',
        S3_ACCESS_KEY: 'a',
        S3_SECRET_KEY: 'b',
        S3_BUCKET: 'gogem-midia',
      }),
    );
  });
  afterAll(() => rmSync(pasta, { recursive: true, force: true }));

  it('a pasta vence o S3 e o endereço é o da rota', async () => {
    expect(midia.modo).toBe('disco');
    expect(midia.pastaDosArquivos()).toBe(pasta);
    expect(midia.prefixoDosEnderecos()).toBe(`${URL_PUBLICA}/`);
    const url = await midia.upload(
      'tenant-a',
      Buffer.from('foto'),
      'image/png',
      '.png',
    );
    expect(url).toMatch(
      /^https:\/\/api\.gogem\.com\.br\/arquivos\/tenant-a\/produtos\/[0-9a-f-]{36}\.png$/,
    );
    const chave = url.slice(URL_PUBLICA.length + 1);
    expect(readFileSync(join(pasta, ...chave.split('/')), 'utf8')).toBe('foto');
  });

  it('o pacote do totem vai na chave dada; ler respeita o teto; apagar tira', async () => {
    const url = await midia.uploadBinario(
      'kiosk/releases/43-x.apk',
      Buffer.from('PK123'),
      'application/vnd.android.package-archive',
    );
    expect(url).toBe(`${URL_PUBLICA}/kiosk/releases/43-x.apk`);
    expect(await midia.tamanhoNaPasta('kiosk/releases/43-x.apk')).toBe(5);
    expect((await midia.ler('kiosk/releases/43-x.apk', 10))?.toString()).toBe(
      'PK123',
    );
    expect(await midia.ler('kiosk/releases/43-x.apk', 4)).toBeNull();
    await midia.apagar('kiosk/releases/43-x.apk');
    expect(await midia.tamanhoNaPasta('kiosk/releases/43-x.apk')).toBeNull();
    // Apagar o que não existe não lança (como o S3).
    await midia.apagar('kiosk/releases/43-x.apk');
  });

  it('chave que sairia da pasta é recusada e nada é gravado fora', async () => {
    await expect(
      midia.uploadBinario('../fora.apk', Buffer.from('x'), 'application/zip'),
    ).rejects.toThrow('Chave de arquivo inválida');
    await expect(midia.tamanhoNaPasta('a/.x.tmp')).rejects.toThrow();
  });

  it('cópia de fluxo cortada não substitui o arquivo e não deixa temporário', async () => {
    await midia.uploadBinario(
      't/produtos/a.jpg',
      Buffer.from('velho'),
      'image/jpeg',
    );
    await expect(
      midia.guardarDoFluxo(
        't/produtos/a.jpg',
        Readable.from([Buffer.from('nov')]),
        10,
      ),
    ).rejects.toThrow('cópia incompleta');
    expect(readFileSync(join(pasta, 't', 'produtos', 'a.jpg'), 'utf8')).toBe(
      'velho',
    );
    expect(readdirSync(join(pasta, 't', 'produtos'))).toEqual(['a.jpg']);

    await midia.guardarDoFluxo(
      't/produtos/a.jpg',
      Readable.from([Buffer.from('novo!')]),
      5,
    );
    expect(readFileSync(join(pasta, 't', 'produtos', 'a.jpg'), 'utf8')).toBe(
      'novo!',
    );
  });
});

describe('MidiaService sem a pasta certa', () => {
  it('pasta torta com o S3 configurado: segue no S3 (nada se perde)', () => {
    const midia = new MidiaService(
      config({
        MIDIA_PASTA: 'relativa',
        MIDIA_URL_PUBLICA: 'https://api.gogem.com.br/arquivos',
        S3_ENDPOINT: 'https://ref.supabase.co/storage/v1/s3',
        S3_ACCESS_KEY: 'a',
        S3_SECRET_KEY: 'b',
        S3_BUCKET: 'gogem-midia',
      }),
    );
    expect(midia.modo).toBe('s3');
    expect(midia.pastaDosArquivos()).toBeNull();
    expect(midia.prefixoDosEnderecos()).toBeNull();
  });

  it('sem nada: o envio responde 400 dizendo o que falta', async () => {
    const midia = new MidiaService(config({}));
    expect(midia.modo).toBeNull();
    await expect(
      midia.upload('t', Buffer.from('x'), 'image/png', '.png'),
    ).rejects.toThrow('MIDIA_PASTA e MIDIA_URL_PUBLICA');
  });
});

@Module({})
class ModuloVazio {}

describe('rota /arquivos de verdade', () => {
  let pasta = '';
  let app: NestExpressApplication;
  let base = '';

  beforeAll(async () => {
    pasta = mkdtempSync(join(tmpdir(), 'gogem-rota-'));
    mkdirSync(join(pasta, 't', 'produtos'), { recursive: true });
    mkdirSync(join(pasta, 'kiosk', 'releases'), { recursive: true });
    writeFileSync(
      join(pasta, 't', 'produtos', 'a.jpg'),
      Buffer.from('0123456789'),
    );
    writeFileSync(join(pasta, 't', 'produtos', '.b.tmp'), 'meio');
    writeFileSync(join(pasta, 'kiosk', 'releases', '43-x.apk'), 'PK');
    writeFileSync(join(pasta, 'pagina.html'), '<script>alert(1)</script>');
    app = await NestFactory.create<NestExpressApplication>(ModuloVazio, {
      logger: false,
    });
    servirArquivos(app, pasta);
    app.use(helmet());
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;
  });
  afterAll(async () => {
    await app.close();
    rmSync(pasta, { recursive: true, force: true });
  });

  it('serve a foto com os cabeçalhos para o painel em outro domínio', async () => {
    const r = await fetch(`${base}/arquivos/t/produtos/a.jpg`);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('0123456789');
    expect(r.headers.get('content-type')).toBe('image/jpeg');
    expect(r.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('cache-control')).toContain('immutable');
  });

  it('o vídeo pede pedaços (Range) e recebe 206', async () => {
    const r = await fetch(`${base}/arquivos/t/produtos/a.jpg`, {
      headers: { Range: 'bytes=2-5' },
    });
    expect(r.status).toBe(206);
    expect(await r.text()).toBe('2345');
  });

  it('o APK sai com o tipo do Android', async () => {
    const r = await fetch(`${base}/arquivos/kiosk/releases/43-x.apk`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toBe(
      'application/vnd.android.package-archive',
    );
  });

  it('página aberta direto não roda nada (sandbox)', async () => {
    const r = await fetch(`${base}/arquivos/pagina.html`);
    expect(r.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );
  });

  it('temporário, pasta, inexistente e fuga da pasta: 404', async () => {
    for (const caminho of [
      '/arquivos/t/produtos/.b.tmp',
      '/arquivos/t/produtos',
      '/arquivos/t/produtos/',
      '/arquivos/nao/existe.jpg',
      '/arquivos/%2e%2e/%2e%2e/package.json',
      '/arquivos/..%2f..%2fpackage.json',
    ]) {
      const r = await fetch(`${base}${caminho}`, { redirect: 'manual' });
      expect([caminho, r.status]).toEqual([caminho, 404]);
    }
  });
});
