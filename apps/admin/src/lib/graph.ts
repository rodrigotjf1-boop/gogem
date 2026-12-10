import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { apiGet, apiPost } from '@/lib/api';

/**
 * O DMS Graph no GoGeM (G1 do "Criar com IA" do carrossel): o cartão de Integrações e a volta da
 * página de autorização. Espelha `GET/POST /integracoes/graph` do servidor. A ligação (o segredo)
 * nunca chega ao painel: o servidor guarda cifrada e só diz se há ligação, quem ligou e o que o
 * Graph liberou.
 */

export interface RecursoDoGraph {
  id: string;
  nome: string;
  frase: string;
  necessaria: boolean;
  pago: boolean;
}

export interface Franquia {
  usados: number;
  total: number;
}

export interface CapacidadesDoGraph {
  permissoes: { id: string; concedida: boolean; disponivel: boolean }[];
  franquias: { imagem: Franquia | null; video: Franquia | null };
}

export interface SituacaoDoGraph {
  disponivel: boolean;
  podeLigar: boolean;
  empresaTemCnpj: boolean;
  recursos: RecursoDoGraph[];
  ligacao: null | {
    contaNome: string | null;
    desde: string;
    por: string | null;
    permissoes: string[];
    ultimoUso: string | null;
  };
  desligadaPeloGraphEm: string | null;
  capacidades:
    | null
    | ({ lida: true } & CapacidadesDoGraph)
    | { lida: false; mensagem: string };
}

export type VoltaDoGraph =
  | { ligada: true; contaNome: string | null; permissoes: string[] }
  | { ligada: false; mensagem: string; continuaLigada: boolean | null };

export const graphKeys = {
  situacao: ['integracoes', 'graph'] as const,
};

export function useSituacaoDoGraph(): UseQueryResult<SituacaoDoGraph> {
  return useQuery({
    queryKey: graphKeys.situacao,
    queryFn: () => apiGet<SituacaoDoGraph>('/integracoes/graph'),
    // Sem permissão (403) não adianta repetir: o cartão some.
    retry: (n, e) =>
      (e as { response?: { status?: number } })?.response?.status !== 403 &&
      n < 2,
  });
}

/**
 * A página de autorização do Graph: só https (http só na máquina de quem desenvolve). Quem decide
 * o endereço é o servidor; o painel confere antes de mandar o navegador para lá.
 */
export function enderecoDoGraph(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    return (
      u.protocol === 'http:' &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
    );
  } catch {
    return false;
  }
}

/** Abre o pedido no Graph. `pedir` = as permissões opcionais que faltam (o "Pedir a permissão"). */
export function useLigarGraph() {
  return useMutation({
    mutationFn: (pedir?: string[]) =>
      apiPost<{ url: string }>(
        '/integracoes/graph/ligar',
        pedir && pedir.length ? { pedir } : {},
      ),
  });
}

export function useInformarCnpj() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cnpj: string) =>
      apiPost<{ empresaTemCnpj: boolean }>('/integracoes/graph/cnpj', {
        cnpj,
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: graphKeys.situacao }),
  });
}

export function useConcluirGraph() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (volta: {
      code?: string;
      state?: string;
      iss?: string;
      error?: string;
    }) => apiPost<VoltaDoGraph>('/integracoes/graph/volta', volta),
    onSettled: () => qc.invalidateQueries({ queryKey: graphKeys.situacao }),
  });
}

export function useDesligarGraph() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiPost<{ desligada: boolean }>('/integracoes/graph/desligar'),
    onSuccess: () => qc.invalidateQueries({ queryKey: graphKeys.situacao }),
  });
}

/** Só os dígitos do CNPJ digitado (a máscara é só para ler). */
export function digitosDoCnpj(v: string): string {
  return v.replace(/\D/g, '').slice(0, 14);
}

/** 00.000.000/0000-00 enquanto digita. */
export function mascaraDoCnpj(v: string): string {
  const d = digitosDoCnpj(v);
  return d
    .replace(/^(\d{2})(\d)/, '$1.$2')
    .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1/$2')
    .replace(/(\d{4})(\d)/, '$1-$2');
}
