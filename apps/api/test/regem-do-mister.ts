import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { conferirAviso, problemaDaProposta } from '../src/dms/integracao-dms';

/**
 * A porta do Mister no Regem, de mentira, num servidor HTTP de verdade: confere a assinatura e o
 * corpo como o Regem confere, e responde o que o teste mandar.
 */
export const LETRAS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ';
export const LIGACAO = `dms_lg_regem_${LETRAS}_r5T6u7`;
export const SEGREDO = `whsec_${Buffer.from(LETRAS, 'base64url').toString('base64')}`;
export const EMPRESA = '00000000-0000-4000-8000-00000000e001';

export type Chegou = {
  rota: 'loja' | 'propostas' | 'encerrar';
  corpo: any;
  token: string;
  ligacao: string;
};
export type Resposta = {
  status: number;
  corpo?: unknown;
  cabecalhos?: Record<string, string>;
};

export class RegemDoMister {
  /** Tudo o que chegou, na ordem; só entra aqui o que passou na conferência. */
  chegou: Chegou[] = [];
  /** O que o Regem recusaria: o teste exige que fique vazio. */
  tortos: string[] = [];
  /** A resposta da próxima chamada a cada rota: `'cai'` derruba a conexão. */
  responder: Partial<
    Record<Chegou['rota'], (c: Chegou) => Resposta | 'cai' | undefined>
  > = {};
  agora: () => Date = () => new Date();
  lojaId = '';
  private servidor?: Server;

  async subir(): Promise<void> {
    this.servidor = createServer((req, res) => {
      const partes: Buffer[] = [];
      req.on('data', (b: Buffer) => partes.push(b));
      req.on('end', () => {
        const texto = Buffer.concat(partes).toString('utf8');
        const caminho = (req.url ?? '').replace('/api/v1/integracao/', '');
        const rota =
          caminho === 'loja'
            ? 'loja'
            : caminho === 'mister/propostas'
              ? 'propostas'
              : caminho === 'mister/propostas/encerrar'
                ? 'encerrar'
                : null;
        if (!rota) {
          this.tortos.push(`rota ${req.method} ${req.url}`);
          res.writeHead(404).end('{}');
          return;
        }
        const corpo = texto ? JSON.parse(texto) : null;
        if (rota !== 'loja') {
          const cab = {
            'webhook-id': String(req.headers['webhook-id']),
            'webhook-timestamp': String(req.headers['webhook-timestamp']),
            'webhook-signature': String(req.headers['webhook-signature']),
          };
          if (!conferirAviso(SEGREDO, cab, texto, this.agora())) {
            this.tortos.push('a assinatura não confere');
          }
          if (rota === 'propostas') {
            const problema = problemaDaProposta(corpo);
            if (problema) this.tortos.push(problema);
            if (corpo.numero !== cab['webhook-id']) {
              this.tortos.push('o webhook-id não é o numero');
            }
          }
        }
        const c: Chegou = {
          rota,
          corpo,
          token: String(req.headers.authorization),
          ligacao: String(req.headers['dms-ligacao']),
        };
        this.chegou.push(c);
        const r = this.responder[rota]?.(c) ?? this.certa(rota);
        if (r === 'cai') {
          req.socket.destroy();
          return;
        }
        res.writeHead(r.status, {
          'content-type': 'application/json',
          ...r.cabecalhos,
        });
        res.end(JSON.stringify(r.corpo ?? {}));
      });
    });
    await new Promise<void>((ok) =>
      this.servidor!.listen(0, '127.0.0.1', () => ok()),
    );
  }

  async descer(): Promise<void> {
    this.servidor?.closeAllConnections();
    await new Promise<void>((ok) => this.servidor?.close(() => ok()));
  }

  get base(): string {
    const { port } = this.servidor!.address() as AddressInfo;
    return `http://127.0.0.1:${port}/api/v1`;
  }

  /** Só os envios (propostas e encerramentos), na forma curta que os testes leem. */
  envios(): string[] {
    return this.chegou
      .filter((c) => c.rota !== 'loja')
      .map((c) =>
        c.rota === 'encerrar' ? `encerrar ${c.corpo.motivo}` : 'aviso',
      );
  }

  private certa(rota: Chegou['rota']): Resposta {
    if (rota === 'loja') {
      return {
        status: 200,
        corpo: { empresa_id: EMPRESA, loja_id: this.lojaId },
      };
    }
    return rota === 'encerrar'
      ? { status: 200, corpo: { encerrada: true } }
      : { status: 200, corpo: { id: 'p1', situacao: 'aberta' } };
  }
}

/** Um problema como o Regem manda (`application/problem+json`). */
export const problema = (
  status: number,
  nome: string,
  cabecalhos?: Record<string, string>,
): Resposta => ({
  status,
  corpo: {
    type: `https://dmstecnologias.com/problemas/${nome}`,
    detail: `recusado: ${nome}`,
  },
  cabecalhos,
});
