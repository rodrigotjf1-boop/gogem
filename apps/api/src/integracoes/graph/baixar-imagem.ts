import { lookup as lookupDns, type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { isIP } from 'node:net';
import type { Readable } from 'node:stream';

/**
 * Baixar a foto de um produto ou de uma mídia do carrossel para mandar ao DMS Graph (G2).
 *
 * A foto do produto pode estar em qualquer endereço absoluto (a do Regem chega como veio), então o
 * download é de um endereço de FORA dito por quem cadastra: só https, sem seguir redirecionamento,
 * sem endereço interno (a conexão vai ao IP conferido — o `lookup` da própria conexão confere, sem
 * brecha entre a conferência e a conexão), com teto de bytes contado enquanto chega e o tipo
 * conferido pelos bytes (JPG, PNG, WebP ou GIF).
 */

export type TipoDeImagem =
  'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';

export type ImagemBaixada = { bytes: Buffer; mimeType: TipoDeImagem };

export class ErroAoBaixar extends Error {
  constructor(
    readonly motivo:
      | 'endereco'
      | 'interno'
      | 'redirecionou'
      | 'status'
      | 'grande'
      | 'tipo'
      | 'rede'
      | 'prazo',
    mensagem: string,
  ) {
    super(mensagem);
  }
}

/** O tipo da imagem pelos primeiros bytes (nunca pelo nome nem pelo cabeçalho). */
export function tipoPelosBytes(b: Buffer): TipoDeImagem | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    return 'image/jpeg';
  if (
    b.length >= 8 &&
    b
      .subarray(0, 8)
      .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'image/png';
  if (
    b.length >= 12 &&
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1')))
    return 'image/gif';
  return null;
}

function ipv4EmNumeros(ip: string): number[] | null {
  const p = ip.split('.').map((x) => Number(x));
  return p.length === 4 &&
    p.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? p
    : null;
}

/**
 * Os 8 grupos de 16 bits de um IPv6, em qualquer grafia (comprimida com `::`, com o IPv4 no fim em
 * pontos). O endereço do navegador (WHATWG URL) reescreve `[::ffff:127.0.0.1]` como
 * `[::ffff:7f00:1]`: conferir pela grafia deixaria passar o mapeado em hexadecimal.
 */
function gruposIpv6(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/%.*$/, '');
  const ultimo = s.lastIndexOf(':');
  const fimEmPontos = s.slice(ultimo + 1);
  if (fimEmPontos.includes('.')) {
    const v4 = ipv4EmNumeros(fimEmPontos);
    if (!v4) return null;
    s = `${s.slice(0, ultimo + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }
  const metades = s.split('::');
  if (metades.length > 2) return null;
  const parte = (t: string) => (t ? t.split(':') : []);
  const esquerda = parte(metades[0]);
  const direita = metades.length === 2 ? parte(metades[1]) : [];
  const faltam = 8 - esquerda.length - direita.length;
  if (metades.length === 2 ? faltam < 1 : faltam !== 0) return null;
  const todos = [...esquerda, ...Array<string>(faltam).fill('0'), ...direita];
  const n = todos.map((g) =>
    /^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN,
  );
  return n.every((x) => Number.isInteger(x)) ? n : null;
}

/** Endereço que não é da internet pública: interno, local, reservado ou de teste. */
export function enderecoInterno(ip: string): boolean {
  const versao = isIP(ip);
  if (versao === 4) {
    const v4 = ipv4EmNumeros(ip);
    if (!v4) return true;
    const [a, b, c] = v4;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }
  if (versao === 6) {
    const g = gruposIpv6(ip);
    if (!g) return true;
    const zerosAte = (n: number) => g.slice(0, n).every((x) => x === 0);
    // o IPv4 mapeado (::ffff:a.b.c.d) vale pelo IPv4 de dentro
    if (zerosAte(5) && g[5] === 0xffff) {
      return enderecoInterno(
        `${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`,
      );
    }
    return (
      zerosAte(6) || // ::, ::1 e o IPv4 compatível (obsoleto)
      (zerosAte(4) && g[4] === 0xffff) || // IPv4 traduzido (::ffff:0:a.b.c.d)
      (g[0] & 0xfe00) === 0xfc00 || // fc00::/7, rede local
      (g[0] & 0xffc0) === 0xfe80 || // fe80::/10, link local
      (g[0] & 0xffc0) === 0xfec0 || // fec0::/10, site local (obsoleto)
      (g[0] & 0xff00) === 0xff00 || // ff00::/8, multicast
      (g[0] === 0x64 && g[1] === 0xff9b) || // NAT64, leva um IPv4 dentro
      g[0] === 0x2002 || // 6to4, leva um IPv4 dentro
      (g[0] === 0x2001 && g[1] === 0) || // Teredo
      (g[0] === 0x2001 && g[1] === 0xdb8) || // documentação
      (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) // descarte
    );
  }
  return true;
}

/** O endereço que pode ser baixado: https, sem usuário e senha, nome (não IP interno). */
export function enderecoBaixavel(url: string): URL | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && enderecoInterno(host)) return null;
  if (host === 'localhost' || host.endsWith('.localhost')) return null;
  return u;
}

/**
 * O `lookup` da conexão: resolve e recusa se algum endereço for interno. Exportado para o teste
 * (`localhost` resolve pelo arquivo de nomes da máquina, sem rede).
 */
export function lookupSoPublico(
  hostname: string,
  opcoes: object,
  callback: (
    err: NodeJS.ErrnoException | null,
    address: string | LookupAddress[],
    family?: number,
  ) => void,
): void {
  lookupDns(hostname, { ...opcoes, all: true }, (err, enderecos) => {
    if (err) return callback(err, '', 0);
    const lista = enderecos as LookupAddress[];
    if (!lista.length || lista.some((e) => enderecoInterno(e.address))) {
      const recusa: NodeJS.ErrnoException = new Error(
        'endereço interno recusado',
      );
      recusa.code = 'EENDERECOINTERNO';
      return callback(recusa, '', 0);
    }
    const all = (opcoes as { all?: boolean }).all;
    if (all) return callback(null, lista);
    return callback(null, lista[0].address, lista[0].family);
  });
}

/** O que `receberImagem` lê da resposta (o `IncomingMessage`; o teste passa um falso). */
export type RespostaHttp = Readable & {
  statusCode?: number;
  headers: Record<string, string | string[] | undefined>;
};

/** O tipo do arquivo pelos bytes; nulo = não é do tipo esperado. */
export type ConferirTipo = (b: Buffer) => string | null;

export type ArquivoBaixado = { bytes: Buffer; mimeType: string };

/**
 * Lê a resposta: só 200 (redirecionamento é recusado, nunca seguido), o teto de bytes pelo
 * `content-length` E contado enquanto chega (o cabeçalho pode mentir ou faltar), e o tipo pelos
 * bytes. Passou do teto: corta a conexão na hora.
 */
export function receberImagem(
  res: RespostaHttp,
  maxBytes: number,
): Promise<ImagemBaixada> {
  return receberArquivo(
    res,
    maxBytes,
    tipoPelosBytes,
  ) as Promise<ImagemBaixada>;
}

/** O mesmo `receberImagem` para outro tipo de arquivo (o MP4 do DMS Graph, G3). */
export function receberArquivo(
  res: RespostaHttp,
  maxBytes: number,
  conferir: ConferirTipo,
): Promise<ArquivoBaixado> {
  return new Promise((resolve, reject) => {
    let terminou = false;
    const falha = (e: ErroAoBaixar) => {
      if (terminou) return;
      terminou = true;
      res.destroy();
      reject(e);
    };
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400)
      return falha(
        new ErroAoBaixar(
          'redirecionou',
          'O endereço da foto redireciona para outro lugar.',
        ),
      );
    if (status !== 200)
      return falha(
        new ErroAoBaixar('status', `O endereço da foto respondeu ${status}.`),
      );
    const declarado = Number(res.headers['content-length'] ?? 0);
    if (declarado > maxBytes)
      return falha(
        new ErroAoBaixar('grande', 'A foto passa do tamanho aceito.'),
      );
    const partes: Buffer[] = [];
    let total = 0;
    res.on('data', (c: Buffer) => {
      if (terminou) return;
      total += c.length;
      if (total > maxBytes)
        return falha(
          new ErroAoBaixar('grande', 'A foto passa do tamanho aceito.'),
        );
      partes.push(c);
    });
    res.on('error', () =>
      falha(new ErroAoBaixar('rede', 'A foto não chegou inteira.')),
    );
    res.on('end', () => {
      if (terminou) return;
      const bytes = Buffer.concat(partes);
      const mimeType = conferir(bytes);
      if (!mimeType)
        return falha(
          new ErroAoBaixar(
            'tipo',
            'O arquivo do endereço não é do tipo esperado.',
          ),
        );
      terminou = true;
      resolve({ bytes, mimeType });
    });
  });
}

export type Baixador = (
  url: string,
  limite: { maxBytes: number; prazoMs: number },
) => Promise<ImagemBaixada>;

/** O download de um arquivo de outro tipo (o MP4 e a capa que o DMS Graph devolve por link). */
export type BaixadorDeArquivo = (
  url: string,
  limite: { maxBytes: number; prazoMs: number; conferir: ConferirTipo },
) => Promise<ArquivoBaixado>;

/** O download de verdade (https, só endereço público). Os testes do serviço trocam por um falso. */
export const baixarImagemPublica: Baixador = (url, { maxBytes, prazoMs }) =>
  baixarArquivoPublico(url, {
    maxBytes,
    prazoMs,
    conferir: tipoPelosBytes,
  }) as Promise<ImagemBaixada>;

/** O mesmo download, com o tipo conferido por quem pede. */
export const baixarArquivoPublico: BaixadorDeArquivo = (
  url,
  { maxBytes, prazoMs, conferir },
) =>
  new Promise((resolve, reject) => {
    const u = enderecoBaixavel(url);
    if (!u) {
      reject(
        new ErroAoBaixar('endereco', 'O endereço da foto não é https público.'),
      );
      return;
    }
    let terminou = false;
    const fim = (e: Error | null, r?: ArquivoBaixado) => {
      if (terminou) return;
      terminou = true;
      clearTimeout(relogio);
      if (e) {
        req.destroy();
        reject(e);
      } else resolve(r as ArquivoBaixado);
    };
    const req = request(
      u,
      {
        method: 'GET',
        lookup: lookupSoPublico as never,
        headers: {
          accept: 'image/jpeg,image/png,image/webp,image/gif,video/mp4',
        },
      },
      (res) => {
        receberArquivo(res as RespostaHttp, maxBytes, conferir).then(
          (r) => fim(null, r),
          (e: Error) => fim(e),
        );
      },
    );
    const relogio = setTimeout(
      () =>
        fim(new ErroAoBaixar('prazo', 'A foto demorou demais para chegar.')),
      prazoMs,
    );
    req.on('error', (e: NodeJS.ErrnoException) =>
      fim(
        e.code === 'EENDERECOINTERNO'
          ? new ErroAoBaixar(
              'interno',
              'O endereço da foto aponta para uma rede interna.',
            )
          : new ErroAoBaixar('rede', 'Não deu para baixar a foto.'),
      ),
    );
    req.end();
  });
