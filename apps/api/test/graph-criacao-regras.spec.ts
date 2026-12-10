import { describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { BadRequestException } from '@nestjs/common';
import {
  baixarImagemPublica,
  enderecoBaixavel,
  enderecoInterno,
  ErroAoBaixar,
  lookupSoPublico,
  receberImagem,
  tipoPelosBytes,
  type RespostaHttp,
} from '../src/integracoes/graph/baixar-imagem';
import {
  lerPedidoDeGif,
  lerPedidoDeImagem,
  resumoDoPedido,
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
});
