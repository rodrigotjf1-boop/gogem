import { beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import App from '@/App';
import { server } from '@/test/msw/server';
import { clearToken, setToken } from '@/lib/auth-token';
import { queryClient } from '@/lib/query';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

function usuario(papel: 'presidente' | 'gerente' | 'execucao') {
  return {
    id: 'u1',
    tenantId: 't1',
    unidadeId: null,
    email: 'chefe@loja.com.br',
    nome: 'Chefe',
    papel,
  };
}

const RESUMO = {
  hoje: { totalCentavos: 5000, pedidos: 2, ticketMedioCentavos: 2500 },
  semana: { totalCentavos: 12000, pedidos: 5, ticketMedioCentavos: 2400 },
  mesAtual: { totalCentavos: 30000, pedidos: 12, ticketMedioCentavos: 2500 },
  mesAnterior: { totalCentavos: 20000, pedidos: 8, ticketMedioCentavos: 2500 },
};

const PEDIDOS = [
  {
    id: 'p1',
    criadoEm: '2026-07-10T14:30:00.000Z',
    dispositivo: 'Totem entrada',
    cliente: 'Ana',
    cpf: null,
    senha: 42,
    status: 'enviado',
    totalCentavos: 2990,
    formas: ['cartao'],
    itens: 2,
    canceladoMotivo: null,
  },
];

const PRODUTOS = [
  { codigoPdv: 'A', nome: 'X-Burger', quantidade: 10, pedidos: 6 },
  { codigoPdv: 'B', nome: 'Batata', quantidade: 4, pedidos: 4 },
];

function baseHandlers(cancelamento = { noPainel: true, mensagem: null as string | null }) {
  server.use(
    http.get(`${API}/relatorios/resumo`, () => HttpResponse.json(RESUMO)),
    http.get(`${API}/relatorios/pedidos`, () => HttpResponse.json(PEDIDOS)),
    http.get(`${API}/relatorios/produtos`, () => HttpResponse.json(PRODUTOS)),
    http.get(`${API}/relatorios/cancelamento`, () => HttpResponse.json(cancelamento)),
  );
}

function montar(papel: 'presidente' | 'gerente' | 'execucao' = 'gerente') {
  setToken('tok');
  server.use(http.get(`${API}/auth/me`, () => HttpResponse.json(usuario(papel))));
  window.history.pushState({}, '', '/relatorios');
  render(<App />);
}

beforeEach(() => {
  clearToken();
  queryClient.clear();
});

describe('Relatórios', () => {
  it('mostra os cards de faturamento e a variação vs mês anterior', async () => {
    baseHandlers();
    montar('gerente');

    // Ancora nos cards do resumo por um texto que só existe neles (o preset
    // "Hoje" também renderiza um botão com esse texto).
    expect(await screen.findByText('Mês atual')).toBeInTheDocument();
    expect(screen.getByText('Últimos 7 dias')).toBeInTheDocument();
    // 30000 vs 20000 = +50%
    expect(await screen.findByText(/50% vs mês anterior/)).toBeInTheDocument();
  });

  it('lista pedidos com totem, cliente e forma de pagamento', async () => {
    baseHandlers();
    montar('gerente');

    expect(await screen.findByText('Totem entrada')).toBeInTheDocument();
    expect(screen.getByText('Ana')).toBeInTheDocument();
    expect(screen.getByText('cartao')).toBeInTheDocument();
    // "Enviado" também é uma opção do filtro; o badge está na tabela.
    expect(within(screen.getByRole('table')).getByText('Enviado')).toBeInTheDocument();
  });

  it('troca para o ranking de produtos', async () => {
    baseHandlers();
    montar('gerente');

    fireEvent.click(await screen.findByRole('tab', { name: 'Ranking de produtos' }));
    expect(await screen.findByText('X-Burger')).toBeInTheDocument();
    expect(screen.getByText('Batata')).toBeInTheDocument();
  });

  it('cancela um pedido enviado com motivo', async () => {
    baseHandlers();
    let cancelado: { id: string; motivo: string } | null = null;
    server.use(
      http.post(`${API}/relatorios/pedidos/:id/cancelar`, async ({ request, params }) => {
        const body = (await request.json()) as { motivo: string };
        cancelado = { id: String(params.id), motivo: body.motivo };
        return HttpResponse.json({
          status: 'cancelado',
          pedidoId: String(params.id),
          estorno: {
            feito: true,
            meio: 'credito',
            valorCentavos: 3000,
            refundId: 'REF1',
            mensagem: 'Cai na fatura em alguns dias.',
          },
        });
      }),
    );
    montar('gerente');

    fireEvent.click(await screen.findByRole('button', { name: /Cancelar pedido/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar cancelamento' }));

    // Após confirmar, o dialog mostra o resultado do estorno (não fecha na hora).
    expect(await within(dialog).findByText('Pedido cancelado.')).toBeInTheDocument();
    expect(within(dialog).getByText(/Estorno solicitado/)).toBeInTheDocument();
    expect(cancelado).toEqual({ id: 'p1', motivo: 'Falta de saldo' });
  });

  it('mostra a senha como o cliente a levou no papel, com a letra do totem', async () => {
    baseHandlers();
    server.use(
      http.get(`${API}/relatorios/pedidos`, () =>
        HttpResponse.json([{ ...PEDIDOS[0], senha: 'T-5' }]),
      ),
    );
    montar('gerente');

    expect(await screen.findByText('senha T-5')).toBeInTheDocument();
  });

  // Pedir o estorno não é o cliente ter recebido: a tela só diz "devolvido" com a confirmação.
  it.each([
    ['confirmado', 'Dinheiro devolvido ao cliente (confirmado pelo Mercado Pago)'],
    ['em_andamento', 'Estorno pedido ao Mercado Pago — ainda sem confirmação'],
    ['recusado', 'O Mercado Pago recusou o estorno: devolva ao cliente'],
    ['sem_confirmacao', 'Estorno sem confirmação: confira no Mercado Pago'],
  ])('pedido cancelado com o estorno %s diz o que houve com o dinheiro', async (estorno, texto) => {
    baseHandlers();
    server.use(
      http.get(`${API}/relatorios/pedidos`, () =>
        HttpResponse.json([
          { ...PEDIDOS[0], status: 'cancelado', canceladoMotivo: 'Falta de saldo', estorno },
        ]),
      ),
    );
    montar('gerente');

    expect(await screen.findByText(texto)).toBeInTheDocument();
    expect(screen.getByText('Falta de saldo')).toBeInTheDocument();
  });

  it('cancelado sem pagamento eletrônico (dinheiro) não fala de estorno', async () => {
    baseHandlers();
    server.use(
      http.get(`${API}/relatorios/pedidos`, () =>
        HttpResponse.json([
          { ...PEDIDOS[0], status: 'cancelado', canceladoMotivo: 'Cliente desistiu', estorno: null },
        ]),
      ),
    );
    montar('gerente');

    expect(await screen.findByText('Cliente desistiu')).toBeInTheDocument();
    expect(screen.queryByText(/Mercado Pago/)).not.toBeInTheDocument();
  });

  it('execução (somente leitura) não vê ação de cancelar', async () => {
    baseHandlers();
    montar('execucao');

    expect(await screen.findByText('Totem entrada')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Cancelar pedido/ }),
    ).not.toBeInTheDocument();
  });
});

// ERR-016 — decisão do dono (25/09/2026): com o Regem ATIVO, o cancelamento é feito no
// Regem (ele avisa o GoGeM, que estorna). O painel não oferece o botão e diz por quê.
describe('Relatórios — cancelamento com o Regem ativo', () => {
  it('loja integrada: sem botão de cancelar, e a tela explica onde cancelar', async () => {
    baseHandlers({
      noPainel: false,
      mensagem:
        'Loja integrada ao Regem: o cancelamento é feito no Regem, que avisa o GoGeM para estornar o cartão/PIX.',
    });
    montar('gerente');

    expect(
      await screen.findByText(/o cancelamento é feito no Regem/),
    ).toBeInTheDocument();
    // A tabela carregou (o pedido aparece), mas sem a ação.
    expect(await screen.findByText('Ana')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Cancelar pedido/ }),
    ).not.toBeInTheDocument();
  });

  it('recusa do servidor (409) aparece com o motivo real, não um erro genérico', async () => {
    // A tela carregou antes de a integração ser ligada: o botão aparece, o servidor recusa.
    baseHandlers();
    server.use(
      http.post(`${API}/relatorios/pedidos/:id/cancelar`, () =>
        HttpResponse.json(
          {
            statusCode: 409,
            message:
              'Loja integrada ao Regem: o cancelamento é feito no Regem, que avisa o GoGeM para estornar o cartão/PIX.',
          },
          { status: 409 },
        ),
      ),
    );
    montar('gerente');

    fireEvent.click(await screen.findByRole('button', { name: /Cancelar pedido/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar cancelamento' }));

    expect(
      await within(dialog).findByText(/o cancelamento é feito no Regem/),
    ).toBeInTheDocument();
  });
});

// ERR-014 — o painel mandava `T00:00:00`/`T23:59:59` sem fuso e a API (em UTC) cortava o dia
// às 21h de Brasília. Agora vai só a data; o dia da loja é calculado na API.
describe('Relatórios — período enviado à API', () => {
  it('manda só a data (sem hora), para a API aplicar o fuso da loja', async () => {
    const pedidas: URLSearchParams[] = [];
    baseHandlers();
    server.use(
      http.get(`${API}/relatorios/pedidos`, ({ request }) => {
        pedidas.push(new URL(request.url).searchParams);
        return HttpResponse.json(PEDIDOS);
      }),
    );
    montar('gerente');

    expect(await screen.findByText('Totem entrada')).toBeInTheDocument();
    expect(pedidas.length).toBeGreaterThan(0);
    for (const q of pedidas) {
      expect(q.get('de')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(q.get('ate')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

