import { describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { BadRequestException } from '@nestjs/common';
import {
  baixarArquivoPublico,
  baixarImagemPublica,
  enderecoBaixavel,
  enderecoInterno,
  ErroAoBaixar,
  lookupSoPublico,
  receberArquivo,
  receberImagem,
  tipoPelosBytes,
  type RespostaHttp,
} from '../src/integracoes/graph/baixar-imagem';
import {
  lerPedidoDeGif,
  lerPedidoDeImagem,
  lerPedidoDeVideo,
  lerPedidoDeVideoDaLoja,
  resumoDoPedido,
  resumoDoVideoDaLoja,
  tipoDeVideoPelosBytes,
  urlsDoCarrossel,
  type ArquivoEnviado,
} from '../src/integracoes/graph/graph-criacao.regras';

/**
 * As regras do "Criar com IA" do carrossel (G2) e o download protegido das fotos: o pedido conferido
 * na borda (campo a campo, as combinações de cada origem, o tipo pelos bytes), e o download que só
 * vai a endereço https público, nunca segue redirecionamento e corta no teto de bytes.
 */

const JPG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(60),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(60),
]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.alloc(4),
  Buffer.from('WEBP'),
  Buffer.alloc(60),
]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(60)]);
const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 0x18]),
  Buffer.from('ftypisom'),
  Buffer.alloc(60),
]);
const MOV = Buffer.concat([
  Buffer.from([0, 0, 0, 0x14]),
  Buffer.from('ftypqt  '),
  Buffer.alloc(60),
]);
const WEBM = Buffer.concat([
  Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
  Buffer.alloc(60),
]);
const ID1 = '0f8fad5b-d9cb-469f-a165-70867728950e';
const ID2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const CHAVE = 'tentativa-123';

const arq = (buffer: Buffer, mimetype = 'image/jpeg'): ArquivoEnviado => ({
  buffer,
  mimetype,
  size: buffer.length,
});

const pedido = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    origem: 'catalogo',
    produtoIds: [ID1],
    pedido: 'Hambúrguer na tábua, luz quente',
    formato: '9:16',
    chave: CHAVE,
    ...o,
  });

function recusa(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(BadRequestException);
    return (e as BadRequestException).message;
  }
  throw new Error('esperava recusa');
}

describe('lerPedidoDeImagem', () => {
  it('aceita o pedido do catálogo e devolve os campos limpos', () => {
    const p = lerPedidoDeImagem(pedido({ pedido: '  luz quente  ' }), []);
    expect(p).toEqual({
      origem: 'catalogo',
      produtoIds: [ID1],
      referenciaUrl: null,
      pedido: 'luz quente',
      formato: '9:16',
      chave: CHAVE,
    });
  });

  it('aceita o objeto já lido (não só o texto do formulário)', () => {
    expect(lerPedidoDeImagem(JSON.parse(pedido()) as unknown, []).origem).toBe(
      'catalogo',
    );
  });

  it('recusa campo desconhecido dizendo o nome', () => {
    expect(recusa(() => lerPedidoDeImagem(pedido({ preco: 1 }), []))).toContain(
      'preco',
    );
  });

  it('recusa o JSON torto, o grande demais e o que não é objeto', () => {
    expect(recusa(() => lerPedidoDeImagem('{', []))).toContain('formato');
    expect(recusa(() => lerPedidoDeImagem('x'.repeat(20_001), []))).toContain(
      'grande',
    );
    expect(recusa(() => lerPedidoDeImagem('[1]', []))).toContain('pedido');
    expect(recusa(() => lerPedidoDeImagem(undefined, []))).toContain('pedido');
  });

  it('recusa origem, formato e chave fora da lista', () => {
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ origem: 'x' }), [])),
    ).toContain('de onde partir');
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ formato: '4:3' }), [])),
    ).toContain('formato');
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ chave: 'curta' }), [])),
    ).toContain('chave');
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ chave: 'tem espaço 123' }), [])),
    ).toContain('chave');
  });

  it('recusa produto que não é uuid, repetido ou mais de 3', () => {
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ produtoIds: ['1'] }), [])),
    ).toContain('produtos');
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ produtoIds: [ID1, ID1] }), [])),
    ).toContain('produtos');
    expect(
      recusa(() =>
        lerPedidoDeImagem(pedido({ produtoIds: [ID1, ID2, ID1, ID2] }), []),
      ),
    ).toContain('produtos');
  });

  it('o pedido: vazio, só espaço, com caractere de controle e acima do limite de cada ferramenta', () => {
    expect(recusa(() => lerPedidoDeImagem(pedido({ pedido: '   ' }), []))).toBe(
      'Escreva o pedido.',
    );
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ pedido: 'a\u0000b' }), [])),
    ).toContain('não são texto');
    // editar: 2.000 letras; criar (sem foto): 4.000
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ pedido: 'a'.repeat(2001) }), [])),
    ).toContain('2.000');
    expect(lerPedidoDeImagem(pedido({ pedido: 'a\nb\tc' }), []).pedido).toBe(
      'a\nb\tc',
    );
    const sem = pedido({
      origem: 'sem',
      produtoIds: [],
      pedido: 'a'.repeat(4000),
    });
    expect(lerPedidoDeImagem(sem, []).pedido).toHaveLength(4000);
    expect(
      recusa(() =>
        lerPedidoDeImagem(
          pedido({ origem: 'sem', produtoIds: [], pedido: 'a'.repeat(4001) }),
          [],
        ),
      ),
    ).toContain('4.000');
  });

  it('cada origem leva só o que é dela', () => {
    // catálogo: produto sim, foto enviada não
    expect(
      recusa(() => lerPedidoDeImagem(pedido({ produtoIds: [] }), [])),
    ).toContain('ao menos um produto');
    expect(recusa(() => lerPedidoDeImagem(pedido(), [arq(JPG)]))).toContain(
      'não levam fotos enviadas',
    );
    // enviar fotos: foto sim, produto não
    const up = (o = {}) => pedido({ origem: 'upload', produtoIds: [], ...o });
    expect(lerPedidoDeImagem(up(), [arq(JPG)]).origem).toBe('upload');
    expect(recusa(() => lerPedidoDeImagem(up(), []))).toContain(
      'ao menos uma foto',
    );
    expect(
      recusa(() => lerPedidoDeImagem(up({ produtoIds: [ID1] }), [arq(JPG)])),
    ).toContain('não levam produtos');
    // sem foto: nada de foto, produto nem referência
    const sem = (o = {}) => pedido({ origem: 'sem', produtoIds: [], ...o });
    expect(lerPedidoDeImagem(sem(), []).origem).toBe('sem');
    expect(recusa(() => lerPedidoDeImagem(sem(), [arq(JPG)]))).toContain(
      'não leva fotos',
    );
    expect(
      recusa(() => lerPedidoDeImagem(sem({ produtoIds: [ID1] }), [])),
    ).toContain('não leva produtos');
    expect(
      recusa(() =>
        lerPedidoDeImagem(
          sem({ referenciaUrl: 'https://cdn.exemplo/a.jpg' }),
          [],
        ),
      ),
    ).toContain('parta de uma foto');
  });

  it('até 3 fotos contando a referência do carrossel', () => {
    const ref = 'https://cdn.exemplo/carrossel/1.jpg';
    expect(
      lerPedidoDeImagem(
        pedido({ produtoIds: [ID1, ID2], referenciaUrl: ref }),
        [],
      ).referenciaUrl,
    ).toBe(ref);
    const tres = [ID1, ID2, '1b4e28ba-2fa1-41d2-883f-0016d3cca427'];
    expect(
      recusa(() =>
        lerPedidoDeImagem(pedido({ produtoIds: tres, referenciaUrl: ref }), []),
      ),
    ).toContain('Até 3 fotos');
    const up = pedido({ origem: 'upload', produtoIds: [], referenciaUrl: ref });
    expect(
      recusa(() => lerPedidoDeImagem(up, [arq(JPG), arq(PNG), arq(WEBP)])),
    ).toContain('Até 3 fotos');
  });

  it('a referência só https (nada de http nem outro esquema)', () => {
    for (const url of [
      'http://cdn.exemplo/a.jpg',
      'file:///etc/passwd',
      'javascript:1',
    ])
      expect(
        recusa(() => lerPedidoDeImagem(pedido({ referenciaUrl: url }), [])),
      ).toContain('mídia do carrossel');
  });

  it('a foto enviada: tipo pelos bytes (o nome e o cabeçalho não valem) e o tamanho', () => {
    const up = pedido({ origem: 'upload', produtoIds: [] });
    // um GIF dizendo ser JPG: recusado pelos bytes
    expect(
      recusa(() => lerPedidoDeImagem(up, [arq(GIF, 'image/jpeg')])),
    ).toContain('não é JPG, PNG nem WEBP');
    expect(
      recusa(() =>
        lerPedidoDeImagem(up, [arq(Buffer.from('<svg>'), 'image/png')]),
      ),
    ).toContain('foto 1');
    const grande = Buffer.concat([JPG, Buffer.alloc(5 * 1024 * 1024)]);
    expect(
      recusa(() => lerPedidoDeImagem(up, [arq(JPG), arq(grande)])),
    ).toContain('A foto 2 passa de 5 MB');
    // o tamanho que o multer diz também vale
    expect(
      recusa(() =>
        lerPedidoDeImagem(up, [{ ...arq(JPG), size: 6 * 1024 * 1024 }]),
      ),
    ).toContain('5 MB');
    expect(lerPedidoDeImagem(up, [arq(JPG), arq(PNG), arq(WEBP)]).origem).toBe(
      'upload',
    );
  });
});

describe('lerPedidoDeGif', () => {
  it('aceita as três imagens de partida', () => {
    expect(
      lerPedidoDeGif({ base: { tipo: 'produto', id: ID1 }, chave: CHAVE }),
    ).toEqual({
      base: { tipo: 'produto', id: ID1 },
      chave: CHAVE,
    });
    expect(
      lerPedidoDeGif({ base: { tipo: 'criacao', id: ID2 }, chave: CHAVE }).base,
    ).toEqual({ tipo: 'criacao', id: ID2 });
    expect(
      lerPedidoDeGif({
        base: { tipo: 'carrossel', url: 'https://cdn.exemplo/1.jpg' },
        chave: CHAVE,
      }).base,
    ).toEqual({ tipo: 'carrossel', url: 'https://cdn.exemplo/1.jpg' });
  });

  it('recusa campo a mais, base torta e chave que falta', () => {
    expect(
      recusa(() =>
        lerPedidoDeGif({
          base: { tipo: 'produto', id: ID1 },
          chave: CHAVE,
          x: 1,
        }),
      ),
    ).toContain('x');
    expect(
      recusa(() =>
        lerPedidoDeGif({
          base: { tipo: 'produto', id: ID1, url: 'a' },
          chave: CHAVE,
        }),
      ),
    ).toContain('imagem de partida');
    expect(
      recusa(() =>
        lerPedidoDeGif({ base: { tipo: 'produto', id: '1' }, chave: CHAVE }),
      ),
    ).toContain('fora do formato');
    expect(
      recusa(() =>
        lerPedidoDeGif({
          base: { tipo: 'carrossel', url: 'http://cdn.exemplo/1.jpg' },
          chave: CHAVE,
        }),
      ),
    ).toContain('mídia do carrossel');
    expect(
      recusa(() => lerPedidoDeGif({ base: { tipo: 'produto', id: ID1 } })),
    ).toContain('chave');
    expect(recusa(() => lerPedidoDeGif(null))).toContain('pedido');
  });
});

describe('lerPedidoDeVideo (G3, pela IA)', () => {
  const video = (o: Record<string, unknown> = {}) => ({
    base: { tipo: 'produto', id: ID1 },
    pedido: '  A câmera se aproxima devagar.  ',
    duracao: 6,
    chave: CHAVE,
    ...o,
  });

  it('aceita as três imagens de partida e as durações 4, 6 e 8', () => {
    expect(lerPedidoDeVideo(video())).toEqual({
      base: { tipo: 'produto', id: ID1 },
      pedido: 'A câmera se aproxima devagar.',
      duracao: 6,
      chave: CHAVE,
    });
    for (const duracao of [4, 8])
      expect(lerPedidoDeVideo(video({ duracao })).duracao).toBe(duracao);
    expect(
      lerPedidoDeVideo(video({ base: { tipo: 'criacao', id: ID2 } })).base,
    ).toEqual({ tipo: 'criacao', id: ID2 });
    expect(
      lerPedidoDeVideo(
        video({
          base: { tipo: 'carrossel', url: 'https://cdn.exemplo/1.jpg' },
        }),
      ).base,
    ).toEqual({ tipo: 'carrossel', url: 'https://cdn.exemplo/1.jpg' });
  });

  it('recusa a duração fora da lista, o pedido vazio, grande ou com controle, e campo a mais', () => {
    for (const duracao of [5, 3, 10, '6', null, undefined])
      expect(recusa(() => lerPedidoDeVideo(video({ duracao })))).toBe(
        'A duração precisa ser de 4, 6 ou 8 segundos.',
      );
    expect(recusa(() => lerPedidoDeVideo(video({ pedido: '   ' })))).toBe(
      'Escreva o pedido.',
    );
    expect(
      recusa(() => lerPedidoDeVideo(video({ pedido: 'a'.repeat(2001) }))),
    ).toContain('2.000');
    expect(
      lerPedidoDeVideo(video({ pedido: 'a'.repeat(2000) })).pedido,
    ).toHaveLength(2000);
    expect(
      recusa(() => lerPedidoDeVideo(video({ pedido: 'mexe\u0007' }))),
    ).toContain('caracteres');
    expect(
      recusa(() => lerPedidoDeVideo(video({ proporcao: '1:1' }))),
    ).toContain('proporcao');
    expect(
      recusa(() => lerPedidoDeVideo(video({ base: { tipo: 'produto' } }))),
    ).toContain('imagem de partida');
    expect(recusa(() => lerPedidoDeVideo(video({ chave: 'curta' })))).toContain(
      'chave',
    );
  });
});

describe('lerPedidoDeVideoDaLoja (G3, sem IA)', () => {
  const dados = (o: Record<string, unknown> = {}) =>
    JSON.stringify({
      inicio: 3,
      fim: 12.5,
      encaixe: 'preencher',
      formato: '9:16',
      chave: CHAVE,
      ...o,
    });
  const video = (buffer: Buffer, size = buffer.length): ArquivoEnviado => ({
    buffer,
    mimetype: 'video/mp4',
    size,
  });

  it('aceita MP4, MOV e WebM pelos bytes (o cabeçalho do navegador não vale) e o trecho em décimos', () => {
    expect(lerPedidoDeVideoDaLoja(dados(), video(MP4))).toEqual({
      bytes: MP4,
      mimeType: 'video/mp4',
      inicio: 3,
      fim: 12.5,
      encaixe: 'preencher',
      formato: '9:16',
      chave: CHAVE,
    });
    expect(lerPedidoDeVideoDaLoja(dados(), video(MOV)).mimeType).toBe(
      'video/quicktime',
    );
    expect(lerPedidoDeVideoDaLoja(dados(), video(WEBM)).mimeType).toBe(
      'video/webm',
    );
    const p = lerPedidoDeVideoDaLoja(
      dados({ inicio: 0.04, fim: 1.06, encaixe: 'encaixar', formato: '1:1' }),
      video(MP4),
    );
    expect(p).toMatchObject({
      inicio: 0,
      fim: 1.1,
      encaixe: 'encaixar',
      formato: '1:1',
    });
  });

  it('o trecho: de 1 a 15 segundos, dentro de 0 a 180', () => {
    expect(
      lerPedidoDeVideoDaLoja(dados({ inicio: 0, fim: 15 }), video(MP4)).fim,
    ).toBe(15);
    expect(
      recusa(() =>
        lerPedidoDeVideoDaLoja(dados({ inicio: 0, fim: 15.1 }), video(MP4)),
      ),
    ).toBe('O trecho passa de 15 segundos. Escolha um trecho menor.');
    expect(
      recusa(() =>
        lerPedidoDeVideoDaLoja(dados({ inicio: 5, fim: 5.9 }), video(MP4)),
      ),
    ).toBe('Escolha um trecho de ao menos 1 segundo.');
    expect(
      recusa(() =>
        lerPedidoDeVideoDaLoja(dados({ inicio: 8, fim: 3 }), video(MP4)),
      ),
    ).toBe('Escolha um trecho de ao menos 1 segundo.');
    for (const inicio of [-1, 181, '3', null, Number.NaN])
      expect(
        recusa(() => lerPedidoDeVideoDaLoja(dados({ inicio }), video(MP4))),
      ).toContain('de 0 a 180');
  });

  it('recusa o formato 16:9, o encaixe torto, campo a mais e o JSON torto', () => {
    expect(
      recusa(() =>
        lerPedidoDeVideoDaLoja(dados({ formato: '16:9' }), video(MP4)),
      ),
    ).toBe('O formato do vídeo precisa ser vertical (9:16) ou quadrado (1:1).');
    expect(
      recusa(() =>
        lerPedidoDeVideoDaLoja(dados({ encaixe: 'esticar' }), video(MP4)),
      ),
    ).toContain('encher ou caber inteiro');
    expect(
      recusa(() => lerPedidoDeVideoDaLoja(dados({ som: true }), video(MP4))),
    ).toContain('som');
    expect(recusa(() => lerPedidoDeVideoDaLoja('{', video(MP4)))).toBe(
      'O pedido veio fora do formato.',
    );
    expect(
      recusa(() => lerPedidoDeVideoDaLoja('x'.repeat(2001), video(MP4))),
    ).toBe('O pedido veio grande demais.');
  });

  it('o arquivo: falta, passa de 12 MB (pelo tamanho e pelos bytes) ou não é vídeo', () => {
    expect(recusa(() => lerPedidoDeVideoDaLoja(dados(), undefined))).toBe(
      'Escolha um vídeo.',
    );
    expect(
      recusa(() =>
        lerPedidoDeVideoDaLoja(dados(), video(MP4, 12 * 1024 * 1024 + 1)),
      ),
    ).toBe('O vídeo passa de 12 MB. Envie um vídeo menor.');
    expect(
      recusa(() =>
        lerPedidoDeVideoDaLoja(
          dados(),
          video(Buffer.concat([MP4, Buffer.alloc(12 * 1024 * 1024)]), 10),
        ),
      ),
    ).toBe('O vídeo passa de 12 MB. Envie um vídeo menor.');
    for (const b of [JPG, GIF, Buffer.from('<html>'), Buffer.alloc(0)])
      expect(recusa(() => lerPedidoDeVideoDaLoja(dados(), video(b)))).toBe(
        'O arquivo não é um vídeo MP4, MOV nem WebM.',
      );
  });

  it('o resumo que fica no "Pedido enviado"', () => {
    expect(
      resumoDoVideoDaLoja({
        inicio: 3,
        fim: 12.5,
        encaixe: 'preencher',
        formato: '9:16',
      }),
    ).toBe('Vídeo da loja: de 0:03 a 0:12,5, vertical, enchendo a tela.');
    expect(
      resumoDoVideoDaLoja({
        inicio: 62.9,
        fim: 75,
        encaixe: 'encaixar',
        formato: '1:1',
      }),
    ).toBe('Vídeo da loja: de 1:02,9 a 1:15, quadrado, cabendo inteiro.');
  });

  it('o tipo do vídeo pelos bytes', () => {
    expect(tipoDeVideoPelosBytes(MP4)).toBe('video/mp4');
    expect(tipoDeVideoPelosBytes(MOV)).toBe('video/quicktime');
    expect(tipoDeVideoPelosBytes(WEBM)).toBe('video/webm');
    expect(tipoDeVideoPelosBytes(JPG)).toBeNull();
    expect(tipoDeVideoPelosBytes(Buffer.from('ftyp'))).toBeNull();
    expect(tipoDeVideoPelosBytes(Buffer.alloc(0))).toBeNull();
  });
});

describe('resumoDoPedido e urlsDoCarrossel', () => {
  it('o resumo não depende da ordem das chaves e muda com o pedido', () => {
    expect(resumoDoPedido({ a: 1, b: [2, 3] })).toBe(
      resumoDoPedido({ b: [2, 3], a: 1 }),
    );
    expect(resumoDoPedido({ a: 1 })).not.toBe(resumoDoPedido({ a: 2 }));
  });

  it('as URLs do carrossel salvo; "só imagem" tira o GIF e o vídeo', () => {
    const midias = [
      { url: 'https://c/1.jpg' },
      { url: 'https://c/2.jpg', tipo: 'imagem' },
      { url: 'https://c/3.gif', tipo: 'gif' },
      { url: 'https://c/4.mp4', tipo: 'video' },
      { url: '' },
      null,
      'texto',
    ];
    expect([...urlsDoCarrossel(midias)]).toEqual([
      'https://c/1.jpg',
      'https://c/2.jpg',
      'https://c/3.gif',
      'https://c/4.mp4',
    ]);
    expect([...urlsDoCarrossel(midias, true)]).toEqual([
      'https://c/1.jpg',
      'https://c/2.jpg',
    ]);
    expect(urlsDoCarrossel(null).size).toBe(0);
  });

  it('o vídeo do carrossel conta pela capa E pelo MP4; "só imagem" não leva nenhum dos dois', () => {
    const midias = [
      { url: 'https://c/capa.jpg', tipo: 'video', video: 'https://c/v.mp4' },
      { url: 'https://c/1.jpg', tipo: 'imagem' },
    ];
    expect([...urlsDoCarrossel(midias)].sort()).toEqual([
      'https://c/1.jpg',
      'https://c/capa.jpg',
      'https://c/v.mp4',
    ]);
    expect([...urlsDoCarrossel(midias, true)]).toEqual(['https://c/1.jpg']);
  });
});

describe('o download protegido', () => {
  it('o tipo pelos bytes', () => {
    expect(tipoPelosBytes(JPG)).toBe('image/jpeg');
    expect(tipoPelosBytes(PNG)).toBe('image/png');
    expect(tipoPelosBytes(WEBP)).toBe('image/webp');
    expect(tipoPelosBytes(GIF)).toBe('image/gif');
    expect(tipoPelosBytes(Buffer.from('<html>'))).toBeNull();
    expect(tipoPelosBytes(Buffer.alloc(0))).toBeNull();
  });

  it('endereço interno: IPv4 privado, local, reservado e de teste', () => {
    for (const ip of [
      '0.0.0.0',
      '10.1.2.3',
      '127.0.0.1',
      '100.64.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.3',
      '192.0.2.1',
      '198.18.0.1',
      '198.51.100.7',
      '203.0.113.9',
      '224.0.0.1',
      '255.255.255.255',
    ])
      expect(enderecoInterno(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '200.160.2.3'])
      expect(enderecoInterno(ip), ip).toBe(false);
  });

  it('endereço interno: IPv6 em qualquer grafia, inclusive o IPv4 mapeado em hexadecimal', () => {
    for (const ip of [
      '::',
      '::1',
      '0:0:0:0:0:0:0:1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1', // a grafia que o endereço do navegador produz
      '::ffff:a9fe:a9fe', // 169.254.169.254
      '::ffff:c0a8:103', // 192.168.1.3
      '::127.0.0.1',
      '::ffff:0:7f00:1',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'febf::1',
      'fec0::1',
      'ff02::1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      '2001:0:4136:e378::1',
      '2001:db8::1',
      '100::1',
      'não é ip',
    ])
      expect(enderecoInterno(ip), ip).toBe(true);
    for (const ip of [
      '2606:4700::1111',
      '2a00:1450:4001::200e',
      '::ffff:808:808',
    ])
      expect(enderecoInterno(ip), ip).toBe(false);
  });

  it('enderecoBaixavel: só https público, sem usuário e senha, sem localhost', () => {
    expect(enderecoBaixavel('https://cdn.exemplo.com/a.jpg')?.hostname).toBe(
      'cdn.exemplo.com',
    );
    for (const url of [
      'http://cdn.exemplo.com/a.jpg',
      'ftp://cdn.exemplo.com/a.jpg',
      'https://user:senha@cdn.exemplo.com/a.jpg',
      'https://localhost/a.jpg',
      'https://painel.localhost/a.jpg',
      'https://127.0.0.1/a.jpg',
      'https://2130706433/a.jpg', // 127.0.0.1 escrito como número
      'https://0x7f.1/a.jpg',
      'https://[::1]/a.jpg',
      'https://[::ffff:127.0.0.1]/a.jpg', // vira [::ffff:7f00:1] no navegador
      'https://[::ffff:169.254.169.254]/latest/meta-data',
      'https://169.254.169.254/latest/meta-data',
      'não é url',
    ])
      expect(enderecoBaixavel(url), url).toBeNull();
  });

  it('o download recusa o endereço antes de qualquer conexão', async () => {
    await expect(
      baixarImagemPublica('https://[::ffff:127.0.0.1]/a.jpg', {
        maxBytes: 1000,
        prazoMs: 1000,
      }),
    ).rejects.toMatchObject({ motivo: 'endereco' });
    await expect(
      baixarImagemPublica('http://cdn.exemplo.com/a.jpg', {
        maxBytes: 1000,
        prazoMs: 1000,
      }),
    ).rejects.toBeInstanceOf(ErroAoBaixar);
  });

  it('o lookup da conexão recusa o nome que resolve para dentro (localhost, sem rede)', async () => {
    const erro = await new Promise<NodeJS.ErrnoException | null>((r) =>
      lookupSoPublico('localhost', {}, (e) => r(e)),
    );
    expect(erro?.code).toBe('EENDERECOINTERNO');
  });

  function resposta(
    statusCode: number,
    headers: Record<string, string> = {},
  ): RespostaHttp & PassThrough {
    const r = new PassThrough() as RespostaHttp & PassThrough;
    r.statusCode = statusCode;
    r.headers = headers;
    return r;
  }

  it('a resposta: 200 com a imagem passa e o tipo vem dos bytes', async () => {
    const r = resposta(200, { 'content-type': 'text/html' });
    const lida = receberImagem(r, 1000);
    r.end(PNG);
    await expect(lida).resolves.toMatchObject({ mimeType: 'image/png' });
  });

  it('a resposta: redirecionamento e status diferente de 200 são recusados', async () => {
    await expect(
      receberImagem(resposta(302, { location: 'https://127.0.0.1/' }), 1000),
    ).rejects.toMatchObject({ motivo: 'redirecionou' });
    await expect(receberImagem(resposta(404), 1000)).rejects.toMatchObject({
      motivo: 'status',
    });
  });

  it('a resposta: o teto pelo content-length e contado enquanto chega (o cabeçalho pode mentir)', async () => {
    const declarada = resposta(200, { 'content-length': '5000' });
    await expect(receberImagem(declarada, 1000)).rejects.toMatchObject({
      motivo: 'grande',
    });
    expect(declarada.destroyed).toBe(true);

    const mentirosa = resposta(200, { 'content-length': '10' });
    const lida = receberImagem(mentirosa, 1000);
    mentirosa.write(JPG);
    mentirosa.write(Buffer.alloc(2000));
    await expect(lida).rejects.toMatchObject({ motivo: 'grande' });
    expect(mentirosa.destroyed).toBe(true);
  });

  it('a resposta: o que não é imagem pelos bytes é recusado', async () => {
    const r = resposta(200, { 'content-type': 'image/jpeg' });
    const lida = receberImagem(r, 1000);
    r.end(Buffer.from('<html>erro</html>'));
    await expect(lida).rejects.toMatchObject({ motivo: 'tipo' });
  });

  it('o arquivo do resultado (G3): o tipo pela conferência de quem pede, com o mesmo teto', async () => {
    const soMp4 = (b: Buffer) =>
      tipoDeVideoPelosBytes(b) === 'video/mp4' ? 'video/mp4' : null;
    const ok = resposta(200, { 'content-type': 'application/octet-stream' });
    const lida = receberArquivo(ok, 1000, soMp4);
    ok.end(MP4);
    await expect(lida).resolves.toEqual({ bytes: MP4, mimeType: 'video/mp4' });

    const mov = resposta(200);
    const recusada = receberArquivo(mov, 1000, soMp4);
    mov.end(MOV);
    await expect(recusada).rejects.toMatchObject({ motivo: 'tipo' });

    await expect(
      receberArquivo(resposta(200, { 'content-length': '5000' }), 1000, soMp4),
    ).rejects.toMatchObject({ motivo: 'grande' });

    await expect(
      baixarArquivoPublico('https://[::1]/v.mp4', {
        maxBytes: 1000,
        prazoMs: 1000,
        conferir: soMp4,
      }),
    ).rejects.toMatchObject({ motivo: 'endereco' });
  });
});
