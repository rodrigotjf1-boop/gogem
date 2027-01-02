/**
 * Mercado Pago de mentira, no nível da REDE: responde às mesmas rotas que os gateways chamam
 * (maquininha em modo PDV, PIX, pagamentos e estornos) e guarda o dinheiro que entrou e o que voltou.
 * O que os testes conferem no fim é o saldo — se o cliente pagou, ou levou o pedido ou recebeu de volta.
 */

export interface PagamentoFalso {
  id: string;
  status: string;
  status_detail: string;
  transaction_amount: number;
  transaction_amount_refunded: number;
  external_reference: string;
  payment_type_id: string;
  payment_method_id: string;
  date_of_expiration?: string;
}

export interface CobrancaFalsa {
  id: string;
  maquininha: string;
  orderId: string;
  amount: number;
  state: string;
  paymentId?: string;
}

interface EstornoFalso {
  id: string;
  paymentId: string;
  chave: string;
  status: string;
}

const json = (status: number, corpo: unknown) =>
  new Response(JSON.stringify(corpo), {
    status,
    headers: { 'content-type': 'application/json' },
  });

export class MercadoPagoFalso {
  readonly cobrancas: CobrancaFalsa[] = [];
  readonly pagamentos: PagamentoFalso[] = [];
  readonly estornos: EstornoFalso[] = [];
  /** `METODO /caminho` de cada chamada, na ordem. */
  readonly chamadas: string[] = [];
  /** Os tokens que chegaram (prova de que cada empresa usa a própria conta). */
  readonly tokens = new Set<string>();

  /** Nada responde (rede fora). */
  foraDoAr = false;
  /** Como a maquininha recebe a próxima cobrança. `sem_resposta` = ela ACENDE e a resposta se perde. */
  aoCriar: 'ok' | 'sem_resposta' | 'ocupada' | 'recusa' = 'ok';
  /** Como o estorno é recebido. `sem_resposta` = o pedido CHEGA e a resposta se perde. */
  aoEstornar: 'aprova' | 'processa' | 'recusa' | 'sem_resposta' = 'aprova';
  /** O Mercado Pago recusa a data de validade do PIX. */
  recusaValidade = false;

  private seq = 1000;

  // ── O cliente ──────────────────────────────────────────────────────────────

  /** A maquininha pega a cobrança: daqui em diante só se cancela nela. */
  aMaquininhaPegou(orderId: string): void {
    this.cobranca(orderId).state = 'ON_TERMINAL';
  }

  /** A pessoa cancela na tela da maquininha. */
  cancelarNaMaquininha(orderId: string): void {
    this.cobranca(orderId).state = 'CANCELED';
  }

  /** O cliente passa o cartão. */
  passarCartao(orderId: string, status = 'approved'): PagamentoFalso {
    const c = this.cobranca(orderId);
    const p = this.novoPagamento({
      status,
      transaction_amount: c.amount / 100,
      external_reference: orderId,
      payment_type_id: 'debit_card',
      payment_method_id: 'debmaster',
    });
    c.paymentId = p.id;
    c.state = 'FINISHED';
    return p;
  }

  /** O cliente paga o PIX no celular. `false` = o QR já não vale. */
  pagarPix(orderId: string): boolean {
    const p = this.pagamentoDe(orderId);
    if (!p || p.status !== 'pending') return false;
    p.status = 'approved';
    p.status_detail = 'accredited';
    return true;
  }

  // ── O que se confere ───────────────────────────────────────────────────────

  cobranca(orderId: string): CobrancaFalsa {
    const c = this.cobrancas.find((x) => x.orderId === orderId);
    if (!c) throw new Error(`sem cobrança na maquininha para ${orderId}`);
    return c;
  }

  pagamentoDe(orderId: string): PagamentoFalso | undefined {
    return this.pagamentos.find((p) => p.external_reference === orderId);
  }

  /** Quanto dinheiro deste pedido ficou com a loja, em centavos. */
  comALoja(orderId: string): number {
    return this.pagamentos
      .filter(
        (p) =>
          p.external_reference === orderId &&
          ['approved', 'refunded'].includes(p.status),
      )
      .reduce(
        (s, p) =>
          s +
          Math.round(
            (p.transaction_amount - p.transaction_amount_refunded) * 100,
          ),
        0,
      );
  }

  /** O estorno que estava em processamento termina: `true` = o dinheiro voltou. */
  terminarEstornos(aprovado: boolean): void {
    for (const e of this.estornos.filter((x) => x.status === 'in_process')) {
      e.status = aprovado ? 'approved' : 'rejected';
      if (aprovado) this.devolver(e.paymentId);
    }
  }

  // ── A rede ─────────────────────────────────────────────────────────────────

  readonly fetch = async (
    url: string | URL,
    init: RequestInit = {},
  ): Promise<Response> => {
    const u = new URL(String(url));
    const metodo = init.method ?? 'GET';
    const cab = new Headers(init.headers);
    this.chamadas.push(`${metodo} ${u.pathname}`);
    this.tokens.add(cab.get('authorization') ?? '');
    if (this.foraDoAr) throw new TypeError('fetch failed');
    const corpo = init.body ? JSON.parse(String(init.body)) : {};
    const partes = u.pathname.split('/').filter(Boolean);

    if (u.pathname.startsWith('/point/integration-api/')) {
      return this.maquininha(metodo, partes, corpo);
    }
    if (u.pathname === '/v1/payments' && metodo === 'POST') {
      return this.criarPix(corpo, cab.get('x-idempotency-key') ?? '');
    }
    if (u.pathname === '/v1/payments/search') {
      const ref = u.searchParams.get('external_reference');
      return json(200, {
        results: this.pagamentos.filter((p) => p.external_reference === ref),
      });
    }
    const p = this.pagamentos.find((x) => x.id === partes[2]);
    if (!p) return json(404, { message: 'Payment not found' });
    if (partes[3] === 'refunds') {
      return metodo === 'POST'
        ? this.estornar(p, cab.get('x-idempotency-key') ?? '')
        : json(200, this.estornos.find((e) => e.id === partes[4]) ?? {});
    }
    if (metodo === 'PUT') {
      if (p.status !== 'pending') {
        return json(400, { message: 'You cannot update this payment' });
      }
      p.status = String(corpo.status);
      p.status_detail = 'by_collector';
    }
    return json(200, p);
  };

  private maquininha(metodo: string, partes: string[], corpo: any): Response {
    // /point/integration-api/devices/:id[/payment-intents[/:intent]] | /payment-intents/:intent
    if (metodo === 'PATCH') return json(200, { operating_mode: 'PDV' });
    if (metodo === 'GET') {
      const c = this.cobrancas.find((x) => x.id === partes[3]);
      if (!c) return json(404, { message: 'not found' });
      return json(200, {
        id: c.id,
        state: c.state,
        ...(c.paymentId ? { payment: { id: c.paymentId } } : {}),
      });
    }
    if (metodo === 'DELETE') {
      const c = this.cobrancas.find((x) => x.id === partes[5]);
      if (!c) return json(404, { message: 'not found' });
      if (c.state !== 'OPEN') {
        return json(409, { message: 'payment intent on terminal' });
      }
      c.state = 'CANCELED';
      return json(200, { id: c.id });
    }
    if (this.aoCriar === 'recusa') return json(400, { message: 'bad request' });
    const aberta = this.cobrancas.some(
      (c) =>
        c.maquininha === partes[3] && ['OPEN', 'ON_TERMINAL'].includes(c.state),
    );
    if (this.aoCriar === 'ocupada' || aberta) {
      return json(409, {
        message: 'There is already a queued intent for the device',
      });
    }
    const c: CobrancaFalsa = {
      id: `int-${this.seq++}`,
      maquininha: partes[3],
      orderId: corpo.additional_info.external_reference,
      amount: corpo.amount,
      state: 'OPEN',
    };
    this.cobrancas.push(c);
    if (this.aoCriar === 'sem_resposta') throw new TypeError('fetch failed');
    return json(201, { id: c.id, state: c.state });
  }

  private criarPix(corpo: any, chave: string): Response {
    if (this.recusaValidade && corpo.date_of_expiration) {
      return json(400, { message: 'invalid date_of_expiration', chave });
    }
    const p = this.novoPagamento({
      status: 'pending',
      transaction_amount: corpo.transaction_amount,
      external_reference: corpo.external_reference,
      payment_type_id: 'bank_transfer',
      payment_method_id: 'pix',
      date_of_expiration: corpo.date_of_expiration,
    });
    return json(201, {
      ...p,
      point_of_interaction: { transaction_data: { qr_code: `pix-${p.id}` } },
    });
  }

  private estornar(p: PagamentoFalso, chave: string): Response {
    const repetido = this.estornos.find((e) => e.chave === chave);
    if (repetido) return json(201, repetido);
    if (this.aoEstornar === 'recusa') {
      return json(400, { message: 'insufficient funds' });
    }
    if (p.status !== 'approved') {
      return json(400, { message: 'payment not refundable' });
    }
    const e: EstornoFalso = {
      id: `ref-${this.seq++}`,
      paymentId: p.id,
      chave,
      status: this.aoEstornar === 'processa' ? 'in_process' : 'approved',
    };
    this.estornos.push(e);
    if (e.status === 'approved') this.devolver(p.id);
    if (this.aoEstornar === 'sem_resposta') throw new TypeError('fetch failed');
    return json(201, e);
  }

  private devolver(paymentId: string): void {
    const p = this.pagamentos.find((x) => x.id === paymentId);
    if (!p) return;
    p.status = 'refunded';
    p.transaction_amount_refunded = p.transaction_amount;
  }

  private novoPagamento(
    d: Omit<
      PagamentoFalso,
      'id' | 'status_detail' | 'transaction_amount_refunded'
    >,
  ): PagamentoFalso {
    const p: PagamentoFalso = {
      id: String(this.seq++),
      status_detail: '',
      transaction_amount_refunded: 0,
      ...d,
    };
    this.pagamentos.push(p);
    return p;
  }
}
