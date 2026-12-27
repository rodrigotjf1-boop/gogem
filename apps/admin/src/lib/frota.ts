import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { apiGet, apiPatch, apiPost, apiPut } from '@/lib/api';

/**
 * Camada de dados da Frota (dispositivos/totens) sobre a API real. Espelha o
 * DispositivoService: criar emite um código de pareamento de 6 dígitos (uso
 * único, 15 min); o totem troca esse código por um token de dispositivo.
 * O token NUNCA volta ao admin (segredo do dispositivo).
 */

/** Estado reportado pelo totem no heartbeat (Json flexível). */
export interface DispositivoStatus {
  versaoCatalogo?: number;
  filaImpressao?: number;
  impressoraOk?: boolean;
  papelAcabando?: boolean;
  appVersao?: string;
}

export interface Dispositivo {
  id: string;
  unidadeId: string | null;
  nome: string;
  tipo: string;
  pareado: boolean;
  codigoPareamento: string | null;
  codigoExpiraEm: string | null;
  ativo: boolean;
  ultimoHeartbeat: string | null;
  ultimoStatus: DispositivoStatus | null;
  /** Maquininha Point vinculada a este totem (modo PDV). Nulo = padrão da loja. */
  pointDeviceId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Uma maquininha Point da conta Mercado Pago (para vincular a um totem). */
export interface PointDevice {
  id: string;
  posId?: number;
  operatingMode?: string;
}

/** Online = heartbeat recente (< 2 min). */
export function estaOnline(ultimoHeartbeat: string | null): boolean {
  if (!ultimoHeartbeat) return false;
  return Date.now() - new Date(ultimoHeartbeat).getTime() < 2 * 60_000;
}

/** Resposta ao criar/reparear: o código aparece UMA vez. */
export interface CodigoEmitido {
  id: string;
  nome: string;
  codigoPareamento: string;
  codigoExpiraEm: string;
}

export interface CriarDispositivoInput {
  nome: string;
  tipo?: string;
  unidadeId?: string;
}

export const frotaKeys = {
  dispositivos: ['dispositivos'] as const,
  senhaDoPainel: ['dispositivos', 'senha-do-painel'] as const,
};

export function useDispositivos(): UseQueryResult<Dispositivo[]> {
  return useQuery({
    queryKey: frotaKeys.dispositivos,
    queryFn: () => apiGet<Dispositivo[]>('/dispositivos'),
    // o código expira em 15 min; recarrega sozinho de tempos em tempos.
    refetchInterval: 30_000,
  });
}

function invalidar(qc: ReturnType<typeof useQueryClient>) {
  return qc.invalidateQueries({ queryKey: frotaKeys.dispositivos });
}

export function useCriarDispositivo() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CriarDispositivoInput) =>
      apiPost<CodigoEmitido, CriarDispositivoInput>('/dispositivos', input),
    onSuccess: () => invalidar(qc),
  });
}

/** Renomeia o totem — só o nome do painel; o pareamento e a maquininha ficam. */
export function useRenomearTotem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; nome: string }) =>
      apiPatch<Dispositivo, { nome: string }>(`/dispositivos/${v.id}`, {
        nome: v.nome,
      }),
    onSuccess: () => invalidar(qc),
  });
}

export function useRevogar() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiPost<Dispositivo>(`/dispositivos/${id}/revogar`),
    onSuccess: () => invalidar(qc),
  });
}

export function useReparear() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiPost<CodigoEmitido>(`/dispositivos/${id}/reparear`),
    onSuccess: () => invalidar(qc),
  });
}

/** A senha do painel do totem: se a loja já definiu a dela, e quando. */
export interface SituacaoDaSenha {
  definida: boolean;
  em: string | null;
}

/** O app do totem confere a senha da loja a partir da 0.6.15 (build 46). */
export function usaSenhaDaLoja(appVersao: string): boolean {
  return Number(appVersao.split('+')[1] ?? 0) >= 46;
}

export function useSenhaDoPainel() {
  return useQuery({
    queryKey: frotaKeys.senhaDoPainel,
    queryFn: () => apiGet<SituacaoDaSenha>('/dispositivos/senha-do-painel'),
  });
}

export function useDefinirSenhaDoPainel() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (senha: string) =>
      apiPut<SituacaoDaSenha, { senha: string }>(
        '/dispositivos/senha-do-painel',
        { senha },
      ),
    onSuccess: (s) => qc.setQueryData(frotaKeys.senhaDoPainel, s),
  });
}

/** Vincula (ou desvincula com null) a maquininha Point deste totem. */
export function useVincularMaquininha() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; pointDeviceId: string | null }) =>
      apiPost<Dispositivo, { pointDeviceId: string | null }>(
        `/dispositivos/${v.id}/maquininha`,
        { pointDeviceId: v.pointDeviceId },
      ),
    onSuccess: () => invalidar(qc),
  });
}

/** Lista as maquininhas Point da conta (sob demanda — usa o token da loja). */
export function usePointDevices(enabled: boolean) {
  return useQuery({
    queryKey: ['point-devices'] as const,
    queryFn: () => apiGet<PointDevice[]>('/pagamentos/point/devices'),
    enabled,
    staleTime: 60_000,
  });
}

// ── Testar maquininha (cobrança de teste pela Orders API) ────────────────────

/** Maquininha da conta MP (Orders API) + o totem da loja que a usa. */
export interface TerminalDoTeste {
  id: string;
  posId: string | null;
  storeId: string | null;
  externalPosId: string | null;
  /** PDV | STANDALONE | UNDEFINED. */
  modo: string | null;
  totem: string | null;
}

/** Cobrança de teste como a API devolve. */
export interface CobrancaTeste {
  id: string;
  terminalId: string;
  valorCentavos: number;
  /** created | at_terminal | processed | action_required | failed | expired | refunded | canceled | nao_enviada */
  situacao: string;
  detalhe: string | null;
  forma: string | null;
  bandeira: string | null;
  criadoEm: string;
  mensagem?: string;
}

/** Situações em que a cobrança não muda mais sozinha (para de consultar). */
const SITUACOES_PARADAS = new Set([
  'processed',
  'refunded',
  'canceled',
  'expired',
  'failed',
  'action_required',
  'nao_enviada',
]);

export function cobrancaParada(situacao: string): boolean {
  return SITUACOES_PARADAS.has(situacao);
}

/** Maquininhas da conta pela Orders API (sob demanda). */
export function useTerminaisDoTeste(enabled: boolean) {
  return useQuery({
    queryKey: ['point-teste-terminais'] as const,
    queryFn: () =>
      apiGet<TerminalDoTeste[]>('/pagamentos/point/teste/terminais'),
    enabled,
    retry: false,
    staleTime: 0,
  });
}

export function useModoPdv() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (terminalId: string) =>
      apiPost<{ ok: true; mensagem: string }, { terminalId: string }>(
        '/pagamentos/point/teste/terminais/modo-pdv',
        { terminalId },
      ),
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['point-teste-terminais'] }),
  });
}

export function useCriarTeste() {
  return useMutation({
    mutationFn: (v: { terminalId: string; valorCentavos: number }) =>
      apiPost<CobrancaTeste, typeof v>('/pagamentos/point/teste', v),
  });
}

/** Acompanha a cobrança: consulta a cada 3 s até ela parar. */
export function useCobrancaTeste(id: string | null) {
  return useQuery({
    queryKey: ['point-teste', id] as const,
    queryFn: () => apiGet<CobrancaTeste>(`/pagamentos/point/teste/${id}`),
    enabled: Boolean(id),
    retry: false,
    refetchInterval: (q) =>
      q.state.data && cobrancaParada(q.state.data.situacao) ? false : 3000,
  });
}

export function useCancelarTeste() {
  return useMutation({
    mutationFn: (id: string) =>
      apiPost<CobrancaTeste>(`/pagamentos/point/teste/${id}/cancelar`),
  });
}

export function useEstornarTeste() {
  return useMutation({
    mutationFn: (id: string) =>
      apiPost<CobrancaTeste>(`/pagamentos/point/teste/${id}/estornar`),
  });
}

/** Um código expirou? (compara com agora). */
export function codigoExpirado(codigoExpiraEm: string | null): boolean {
  if (!codigoExpiraEm) return true;
  return new Date(codigoExpiraEm).getTime() < Date.now();
}
