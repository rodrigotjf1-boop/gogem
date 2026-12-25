import { deflateRawSync } from 'node:zlib';
import {
  DONO_DO_APARELHO,
  PACOTE_DO_TOTEM,
} from '../src/kiosk-release/apk-manifesto';

/**
 * Um APK mínimo para os testes: um ZIP com o AndroidManifest.xml no formato binário do Android e um
 * arquivo antes dele. Só tem o que a publicação confere.
 */
export function apkFalso({
  pacote = PACOTE_DO_TOTEM,
  versionCode = 46,
  versionName = '0.6.15',
  receptores = [DONO_DO_APARELHO],
  utf8 = false,
  comprimido = true,
} = {}): Buffer {
  return zip(
    [
      ['classes.dex', Buffer.from('dex')],
      [
        'AndroidManifest.xml',
        manifesto({ pacote, versionCode, versionName, receptores, utf8 }),
      ],
    ],
    comprimido,
  );
}

const u16 = (n: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(n);
  return b;
};
const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n >>> 0);
  return b;
};
const NADA = 0xffffffff;

const parte = (tipo: number, cabecalho: Buffer, corpo: Buffer) =>
  Buffer.concat([
    u16(tipo),
    u16(8 + cabecalho.length),
    u32(8 + cabecalho.length + corpo.length),
    cabecalho,
    corpo,
  ]);

function manifesto(m: {
  pacote: string;
  versionCode: number;
  versionName: string;
  receptores: string[];
  utf8: boolean;
}): Buffer {
  // Os atributos do Android vêm primeiro: o mapa de ids segue a ordem dos textos.
  const textos = ['versionCode', 'versionName', 'name'];
  const ids = [0x0101021b, 0x0101021c, 0x01010003];
  const indice = (s: string) => {
    if (!textos.includes(s)) textos.push(s);
    return textos.indexOf(s);
  };
  const atributo = (nome: string, valor: string | number) =>
    Buffer.concat([
      u32(NADA),
      u32(indice(nome)),
      u32(typeof valor === 'string' ? indice(valor) : NADA),
      u16(8),
      Buffer.from([0, typeof valor === 'string' ? 0x03 : 0x10]),
      u32(typeof valor === 'string' ? indice(valor) : valor),
    ]);
  const elemento = (nome: string, atributos: Buffer[]) =>
    parte(
      0x0102,
      Buffer.concat([u32(1), u32(NADA)]),
      Buffer.concat([
        u32(NADA),
        u32(indice(nome)),
        u16(20),
        u16(20),
        u16(atributos.length),
        u16(0),
        u16(0),
        u16(0),
        ...atributos,
      ]),
    );
  const elementos = [
    elemento('manifest', [
      atributo('versionCode', m.versionCode),
      atributo('versionName', m.versionName),
      atributo('package', m.pacote),
    ]),
    elemento('activity', [atributo('name', `${m.pacote}.MainActivity`)]),
    ...m.receptores.map((r) => elemento('receiver', [atributo('name', r)])),
  ];

  const escritos = textos.map((s) => {
    if (!m.utf8) {
      return Buffer.concat([u16(s.length), Buffer.from(s, 'utf16le'), u16(0)]);
    }
    const bytes = Buffer.from(s, 'utf8');
    return Buffer.concat([
      Buffer.from([s.length, bytes.length]),
      bytes,
      Buffer.from([0]),
    ]);
  });
  let onde = 0;
  const posicoes = escritos.map((b) => {
    const p = u32(onde);
    onde += b.length;
    return p;
  });
  const sobra = Buffer.alloc((4 - (onde % 4)) % 4);
  const pool = parte(
    0x0001,
    Buffer.concat([
      u32(textos.length),
      u32(0),
      u32(m.utf8 ? 0x100 : 0),
      u32(28 + posicoes.length * 4),
      u32(0),
    ]),
    Buffer.concat([...posicoes, ...escritos, sobra]),
  );
  const mapa = parte(0x0180, Buffer.alloc(0), Buffer.concat(ids.map(u32)));
  return parte(
    0x0003,
    Buffer.alloc(0),
    Buffer.concat([pool, mapa, ...elementos]),
  );
}

function zip(arquivos: [string, Buffer][], comprimido: boolean): Buffer {
  const locais: Buffer[] = [];
  const indice: Buffer[] = [];
  let onde = 0;
  for (const [nome, conteudo] of arquivos) {
    const dados = comprimido ? deflateRawSync(conteudo) : conteudo;
    const comum = Buffer.concat([
      u16(20),
      u16(0),
      u16(comprimido ? 8 : 0),
      u32(0),
      u32(0),
      u32(dados.length),
      u32(conteudo.length),
      u16(nome.length),
      u16(0),
    ]);
    const local = Buffer.concat([
      u32(0x04034b50),
      comum,
      Buffer.from(nome),
      dados,
    ]);
    indice.push(
      Buffer.concat([
        u32(0x02014b50),
        u16(20),
        comum,
        Buffer.alloc(10),
        u32(onde),
        Buffer.from(nome),
      ]),
    );
    locais.push(local);
    onde += local.length;
  }
  const lista = Buffer.concat(indice);
  return Buffer.concat([
    ...locais,
    lista,
    u32(0x06054b50),
    Buffer.alloc(4),
    u16(arquivos.length),
    u16(arquivos.length),
    u32(lista.length),
    u32(onde),
    u16(0),
  ]);
}
