import { inflateRawSync } from 'node:zlib';

/** O app do totem e a peça que o torna dono do aparelho (`apps/kiosk/tool/kiosk_dono_do_aparelho.kt`). */
export const PACOTE_DO_TOTEM = 'br.com.dms.gogem_kiosk';
export const DONO_DO_APARELHO = 'br.com.dms.gogem_kiosk.DonoDoAparelho';

export interface ManifestoDoApk {
  pacote: string;
  versionCode: number;
  versionName: string;
  /** As classes `<receiver>` declaradas. */
  receptores: string[];
}

/**
 * Lê do próprio APK o que ele é. Publicar o arquivo errado só apareceria nos totens: eles baixam
 * 45 MB, o Android recusa, e tentam de novo sem parar.
 *
 * Lança quando o arquivo não é um APK inteiro.
 */
export function lerManifestoDoApk(apk: Buffer): ManifestoDoApk {
  return lerXmlBinario(extrair(apk, 'AndroidManifest.xml'));
}

// ── O ZIP ────────────────────────────────────────────────────────────────────

const FIM_DO_INDICE = 0x06054b50;
const ITEM_DO_INDICE = 0x02014b50;
const ITEM = 0x04034b50;
const MAX_MANIFESTO = 4 * 1024 * 1024;

function extrair(zip: Buffer, nome: string): Buffer {
  // O fim do índice é a última estrutura do arquivo, seguida de um comentário de até 64 KB.
  let fim = zip.length - 22;
  const limite = Math.max(0, fim - 0xffff);
  while (fim >= limite && zip.readUInt32LE(fim) !== FIM_DO_INDICE) fim--;
  if (fim < limite) throw new Error('o arquivo está incompleto');

  const quantos = zip.readUInt16LE(fim + 10);
  let p = zip.readUInt32LE(fim + 16);
  for (let i = 0; i < quantos; i++) {
    if (zip.readUInt32LE(p) !== ITEM_DO_INDICE) {
      throw new Error('o índice do arquivo está quebrado');
    }
    const tamNome = zip.readUInt16LE(p + 28);
    if (zip.toString('utf8', p + 46, p + 46 + tamNome) === nome) {
      const metodo = zip.readUInt16LE(p + 10);
      const tamanho = zip.readUInt32LE(p + 20);
      const inicio = zip.readUInt32LE(p + 42);
      if (zip.readUInt32LE(inicio) !== ITEM) {
        throw new Error('o índice do arquivo está quebrado');
      }
      const dados =
        inicio +
        30 +
        zip.readUInt16LE(inicio + 26) +
        zip.readUInt16LE(inicio + 28);
      const bruto = zip.subarray(dados, dados + tamanho);
      if (metodo === 0) return bruto;
      if (metodo !== 8) throw new Error('compactação desconhecida');
      return inflateRawSync(bruto, { maxOutputLength: MAX_MANIFESTO });
    }
    p += 46 + tamNome + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  throw new Error(`falta o ${nome}`);
}

// ── O manifesto (o XML binário do Android, ResourceTypes.h) ──────────────────

const TEXTOS = 0x0001;
const NOMES_DO_ANDROID = 0x0180;
const ABRE_ELEMENTO = 0x0102;
const TIPO_TEXTO = 0x03;
const EM_UTF8 = 0x100;

const VERSION_CODE = 0x0101021b;
const VERSION_NAME = 0x0101021c;
const NAME = 0x01010003;

function lerXmlBinario(xml: Buffer): ManifestoDoApk {
  let textos: string[] = [];
  const idDoAtributo: number[] = [];
  const r: ManifestoDoApk = {
    pacote: '',
    versionCode: 0,
    versionName: '',
    receptores: [],
  };

  let p = xml.readUInt16LE(2);
  while (p + 8 <= xml.length) {
    const tipo = xml.readUInt16LE(p);
    const cabecalho = xml.readUInt16LE(p + 2);
    const tamanho = xml.readUInt32LE(p + 4);
    if (tamanho < 8) throw new Error('o manifesto está quebrado');

    if (tipo === TEXTOS) {
      textos = lerTextos(xml, p, cabecalho);
    } else if (tipo === NOMES_DO_ANDROID) {
      for (let i = p + cabecalho; i < p + tamanho; i += 4) {
        idDoAtributo.push(xml.readUInt32LE(i));
      }
    } else if (tipo === ABRE_ELEMENTO) {
      const e = p + cabecalho;
      const elemento = textos[xml.readUInt32LE(e + 4)];
      if (elemento === 'manifest' || elemento === 'receiver') {
        const primeiro = e + xml.readUInt16LE(e + 8);
        const passo = xml.readUInt16LE(e + 10);
        const quantos = xml.readUInt16LE(e + 12);
        for (let i = 0; i < quantos; i++) {
          const a = primeiro + i * passo;
          const nome = xml.readUInt32LE(a + 4);
          const dado = xml.readUInt32LE(a + 16);
          const texto = xml[a + 15] === TIPO_TEXTO ? textos[dado] : '';
          const id = idDoAtributo[nome];
          if (elemento === 'receiver') {
            if (id === NAME) r.receptores.push(texto);
          } else if (id === VERSION_CODE) r.versionCode = dado;
          else if (id === VERSION_NAME) r.versionName = texto;
          else if (textos[nome] === 'package') r.pacote = texto;
        }
      }
    }
    p += tamanho;
  }
  if (!r.pacote) throw new Error('o manifesto não diz qual é o app');
  return r;
}

function lerTextos(xml: Buffer, p: number, cabecalho: number): string[] {
  const quantos = xml.readUInt32LE(p + 8);
  const utf8 = (xml.readUInt32LE(p + 16) & EM_UTF8) !== 0;
  const base = p + xml.readUInt32LE(p + 20);
  return Array.from({ length: quantos }, (_, i) => {
    let t = base + xml.readUInt32LE(p + cabecalho + i * 4);
    if (utf8) {
      // Dois tamanhos: em letras (ignorado) e em bytes. Acima de 127, cada um ocupa dois bytes.
      t += xml[t] & 0x80 ? 2 : 1;
      let bytes = xml[t++];
      if (bytes & 0x80) bytes = ((bytes & 0x7f) << 8) | xml[t++];
      return xml.toString('utf8', t, t + bytes);
    }
    let letras = xml.readUInt16LE(t);
    t += 2;
    if (letras & 0x8000) {
      letras = ((letras & 0x7fff) << 16) | xml.readUInt16LE(t);
      t += 2;
    }
    return xml.toString('utf16le', t, t + letras * 2);
  });
}
