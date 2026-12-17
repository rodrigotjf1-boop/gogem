import { statSync } from 'node:fs';
import { isAbsolute, resolve, sep } from 'node:path';

/**
 * Armazenamento dos arquivos NA VPS: uma pasta (volume do EasyPanel) que a própria API serve em
 * `PREFIXO_DOS_ARQUIVOS`. Aqui ficam as regras puras (testáveis sem disco de verdade): a chave que
 * pode virar caminho, o caminho dentro da pasta, o endereço público e a configuração lida do ambiente.
 */

/** A rota que serve os arquivos da pasta — fora do `/api/v1` (é arquivo, não API). */
export const PREFIXO_DOS_ARQUIVOS = '/arquivos';

/**
 * A chave que pode virar caminho na pasta: relativa, partes não vazias e nenhuma parte começando
 * com ponto (fecha `..` e os temporários `.<id>.tmp` da gravação atômica, que a rota não serve).
 * O resto é livre (a versão do build do Windows é texto livre): o endereço codifica cada parte.
 */
export function chaveSegura(chave: string): boolean {
  if (typeof chave !== 'string' || !chave || chave.length > 1024) return false;
  if (chave.includes('\0') || chave.includes('\\') || chave.startsWith('/'))
    return false;
  return chave
    .split('/')
    .every((parte) => parte.length > 0 && !parte.startsWith('.'));
}

/** O caminho da chave DENTRO da pasta; `null` para a chave que não serve ou que sairia dela. */
export function caminhoNaPasta(pasta: string, chave: string): string | null {
  if (!chaveSegura(chave)) return null;
  const base = resolve(pasta);
  const alvo = resolve(base, ...chave.split('/'));
  return alvo.startsWith(base + sep) ? alvo : null;
}

/** O endereço público da chave: a base da rota + cada parte codificada. */
export function urlDaChave(urlPublica: string, chave: string): string {
  return `${urlPublica}/${chave.split('/').map(encodeURIComponent).join('/')}`;
}

/** A configuração do disco que valeu. */
export interface ConfigDoDisco {
  pasta: string;
  /** Sem a barra do fim (ex.: `https://api.gogem.com.br/arquivos`). */
  urlPublica: string;
}

/**
 * Lê `MIDIA_PASTA` e `MIDIA_URL_PUBLICA`. As duas vazias: `null` (o disco não está ligado — segue o
 * S3 de antes). Alguma torta: `{ erro }` com o motivo (vai ao log e o disco NÃO liga — nada se perde).
 * Em produção a pasta tem de ser um VOLUME: pasta solta no container some a cada implantação, e
 * aí cada foto enviada se perderia calada. O volume aparece como outro dispositivo que a raiz
 * do container (`stat().dev` diferente).
 */
export function lerConfigDoDisco(o: {
  pasta?: string;
  urlPublica?: string;
  producao: boolean;
  /** Troca nos testes: o `stat` do caminho (só o `dev` interessa). */
  dispositivoDe?: (caminho: string) => number;
}): ConfigDoDisco | { erro: string } | null {
  const pasta = (o.pasta ?? '').trim();
  const urlCrua = (o.urlPublica ?? '').trim();
  if (!pasta && !urlCrua) return null;
  if (!pasta || !isAbsolute(pasta))
    return {
      erro: 'MIDIA_PASTA precisa ser o caminho absoluto da pasta (ex.: /data/midia).',
    };
  let url: URL;
  try {
    url = new URL(urlCrua);
  } catch {
    return {
      erro: 'MIDIA_URL_PUBLICA precisa ser o endereço público da rota (ex.: https://api.gogem.com.br/arquivos).',
    };
  }
  if (url.search || url.hash || url.username || url.password)
    return {
      erro: 'MIDIA_URL_PUBLICA não leva consulta, âncora nem usuário.',
    };
  if (o.producao && url.protocol !== 'https:')
    return { erro: 'MIDIA_URL_PUBLICA precisa ser https em produção.' };
  if (url.protocol !== 'https:' && url.protocol !== 'http:')
    return { erro: 'MIDIA_URL_PUBLICA precisa ser http ou https.' };
  if (o.producao) {
    const dev = o.dispositivoDe ?? ((c: string) => statSync(c).dev);
    let daPasta: number;
    let daRaiz: number;
    try {
      daPasta = dev(pasta);
      daRaiz = dev('/');
    } catch {
      return {
        erro: `a pasta ${pasta} não existe: monte o volume nela no EasyPanel (Montagens → Volume).`,
      };
    }
    if (daPasta === daRaiz)
      return {
        erro: `a pasta ${pasta} não é um volume: os arquivos se perderiam a cada implantação. Monte o volume nela no EasyPanel (Montagens → Volume).`,
      };
  }
  return { pasta, urlPublica: url.toString().replace(/\/+$/, '') };
}
