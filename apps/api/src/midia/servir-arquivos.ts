import type { NestExpressApplication } from '@nestjs/platform-express';
import { PREFIXO_DOS_ARQUIVOS } from './armazenamento-em-disco';

type ComCabecalho = { setHeader(nome: string, valor: string): unknown };

/**
 * Os cabeçalhos de todo arquivo da pasta. Registrados ANTES do `helmet` (no `main.ts`), porque o
 * padrão dele (`Cross-Origin-Resource-Policy: same-origin`) faria o navegador bloquear a foto no
 * painel, que roda em outro domínio (app.gogem.com.br).
 */
export function cabecalhosDosArquivos(
  res: ComCabecalho,
  caminho: string,
): void {
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  // Como o Supabase público fazia: qualquer origem lê (arquivo público, sem credencial).
  res.setHeader('Access-Control-Allow-Origin', '*');
  // O tipo sai da extensão que o próprio GoGeM gravou; o navegador não adivinha outro, e nada
  // da pasta roda como página, nem aberto direto.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  if (caminho.toLowerCase().endsWith('.apk'))
    res.setHeader('Content-Type', 'application/vnd.android.package-archive');
}

/**
 * Serve a pasta dos arquivos em `/arquivos/<chave>` (só GET e HEAD, com `Range` para o vídeo do
 * carrossel). Fica fora das guardas do Nest — não passa pelo limite de 120 chamadas por minuto, que
 * os 4 totens da loja (mesmo IP) estourariam baixando as fotos. Arquivo que não existe, arquivo
 * começando com ponto (os temporários da gravação) e pasta caem no 404 do Nest.
 */
export function servirArquivos(
  app: NestExpressApplication,
  pasta: string,
): void {
  app.useStaticAssets(pasta, {
    prefix: PREFIXO_DOS_ARQUIVOS,
    index: false,
    redirect: false,
    dotfiles: 'deny',
    fallthrough: true,
    // A chave leva um id novo a cada envio: o mesmo endereço nunca muda de conteúdo.
    immutable: true,
    maxAge: '365d',
    setHeaders: cabecalhosDosArquivos,
  });
}
