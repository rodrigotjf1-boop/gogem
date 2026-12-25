import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { apiGet, apiPost } from '@/lib/api';

/**
 * Relatórios operacionais (Fase 7). Espelha o contrato do backend
 * (`/relatorios/*`, gerente+). Dinheiro sempre em centavos.
 */
export interface FaturamentoCard {
  totalCentavos: number;
  pedidos: number;
  ticketMedioCentavos: number;
}

export interface Resumo {
  hoje: FaturamentoCard;
  semana: FaturamentoCard;
  mesAtual: FaturamentoCard;
  mesAnterior: FaturamentoCard;
}

export type PedidoStatus = 'pendente' | 'enviado' | 'falha' | 'cancelado';

/**
 * O dinheiro do pedido cancelado: `confirmado` = o Mercado Pago mostrou o valor devolvido;
 * `em_andamento` = o GoGeM pediu e acompanha; `recusado` = quem devolve é a loja;
 * `sem_confirmacao` = conferir no Mercado Pago.
 */
export type EstornoNoRelatorio = 'confirmado' | 'em_andamento' | 'recusado' | 'sem_confirmacao';

export interface PedidoRelatorio {
  id: string;
  criadoEm: string;
  dispositivo: string | null;
  cliente: string | null;
  cpf: string | null;
  /** A que o cliente levou no papel ("T-5"). */
  senha: string | number | null;
  status: PedidoStatus;
  totalCentavos: number;
  formas: string[];
  itens: number;
  canceladoMotivo: string | null;
  /** Ausente na API de antes desta coluna. */
  estorno?: EstornoNoRelatorio | null;
}

export interface ProdutoRanking {
  codigoPdv: string;
  nome: string;
  quantidade: number;
  pedidos: number;
}

export interface PagamentoRanking {
  forma: string;
  bandeira: string | null;
  pedidos: number;
  totalCentavos: number;
}

export interface HorarioPonto {
  hora: number;
  pedidos: number;
  totalCentavos: number;
}

/** Filtro de período (datas YYYY-MM-DD) + status opcional. */
export interface FiltroRelatorio {
  de: string;
  ate: string;
  status?: PedidoStatus;
}

/**
 * Datas do input (dia) → o período que vai à API. Vai SÓ a data: quem sabe onde o dia começa é
 * a API, no fuso da loja. Com `T00:00:00` sem fuso, a API (em UTC) lia meia-noite de UTC — o dia
 * virava às 21h de Brasília (ERR-014).
 */
function intervalo(de: string, ate: string): { de: string; ate: string } {
  return { de, ate };
}

export function useResumo(): UseQueryResult<Resumo> {
  return useQuery({
    queryKey: ['relatorios', 'resumo'],
    queryFn: () => apiGet<Resumo>('/relatorios/resumo'),
  });
}

export function usePedidos(f: FiltroRelatorio): UseQueryResult<PedidoRelatorio[]> {
  const { de, ate } = intervalo(f.de, f.ate);
  return useQuery({
    queryKey: ['relatorios', 'pedidos', f.de, f.ate, f.status ?? 'todos'],
    queryFn: () =>
      apiGet<PedidoRelatorio[]>('/relatorios/pedidos', {
        params: { de, ate, ...(f.status ? { status: f.status } : {}) },
      }),
  });
}

export function useProdutos(
  f: Pick<FiltroRelatorio, 'de' | 'ate'>,
): UseQueryResult<ProdutoRanking[]> {
  const { de, ate } = intervalo(f.de, f.ate);
  return useQuery({
    queryKey: ['relatorios', 'produtos', f.de, f.ate],
    queryFn: () =>
      apiGet<ProdutoRanking[]>('/relatorios/produtos', { params: { de, ate } }),
  });
}

export function useRelatorioPagamentos(
  f: Pick<FiltroRelatorio, 'de' | 'ate'>,
): UseQueryResult<PagamentoRanking[]> {
  const { de, ate } = intervalo(f.de, f.ate);
  return useQuery({
    queryKey: ['relatorios', 'pagamentos', f.de, f.ate],
    queryFn: () =>
      apiGet<PagamentoRanking[]>('/relatorios/pagamentos', {
        params: { de, ate },
      }),
  });
}

export function useRelatorioHorarios(
  f: Pick<FiltroRelatorio, 'de' | 'ate'>,
): UseQueryResult<HorarioPonto[]> {
  const { de, ate } = intervalo(f.de, f.ate);
  return useQuery({
    queryKey: ['relatorios', 'horarios', f.de, f.ate],
    queryFn: () =>
      apiGet<HorarioPonto[]>('/relatorios/horarios', { params: { de, ate } }),
  });
}

/** Detalhe do estorno devolvido ao cancelar (para exibir na UI). */
export interface EstornoResultado {
  feito: boolean;
  meio: string;
  valorCentavos: number;
  refundId?: string;
  mensagem: string;
}

export interface CancelamentoResultado {
  status: 'cancelado';
  pedidoId: string | null;
  estorno: EstornoResultado;
}

/**
 * O painel pode cancelar pedidos desta loja? Com o Regem ATIVO, não: o cancelamento é
 * feito no Regem, que avisa o GoGeM para estornar (decisão do dono, 25/09/2026). A regra
 * é do servidor — a tela só esconde o botão e explica.
 */
export interface RegraCancelamento {
  noPainel: boolean;
  mensagem: string | null;
}

export function useRegraCancelamento() {
  return useQuery({
    queryKey: ['relatorios', 'cancelamento'],
    queryFn: () => apiGet<RegraCancelamento>('/relatorios/cancelamento'),
  });
}

export function useCancelarPedido() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; motivo: string }) =>
      apiPost<CancelamentoResultado, { motivo: string }>(
        `/relatorios/pedidos/${v.id}/cancelar`,
        { motivo: v.motivo },
      ),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['relatorios'], exact: false }),
  });
}
