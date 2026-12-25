import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { orgGet, orgPatch, orgPost } from '@/lib/org-api';

/**
 * Releases do APK do totem (auto-update) — visão do Console da Distribuição.
 * A auth é a da ORGANIZAÇÃO (orgApi injeta o Bearer org); não há mais token
 * colado. O APK é GLOBAL (mesmo produto para todas as lojas).
 */
export interface KioskRelease {
  id: string;
  versionCode: number;
  versionName: string;
  apkUrl: string;
  sha256: string;
  notas: string | null;
  obrigatorio: boolean;
  ativo: boolean;
  createdAt: string;
}

export function useReleases(): UseQueryResult<KioskRelease[]> {
  return useQuery({
    queryKey: ['org-kiosk-releases'],
    queryFn: () => orgGet<KioskRelease[]>('/kiosk/releases'),
    retry: false,
  });
}

export interface PublicarReleaseInput {
  apk: File;
  versionCode: number;
  versionName: string;
  notas?: string;
  obrigatorio?: boolean;
}

export function usePublicarRelease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PublicarReleaseInput) => {
      const form = new FormData();
      form.append('apk', input.apk);
      form.append('versionCode', String(input.versionCode));
      form.append('versionName', input.versionName);
      if (input.notas) form.append('notas', input.notas);
      form.append('obrigatorio', input.obrigatorio ? 'true' : 'false');
      return orgPost<KioskRelease, FormData>('/kiosk/releases', form);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['org-kiosk-releases'] }),
  });
}

/** Pausa ou retoma uma versão (`ativo`), ou a libera para todos (`obrigatorio`). */
export function useMudarRelease() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      versionCode,
      ...mudanca
    }: {
      versionCode: number;
      ativo?: boolean;
      obrigatorio?: boolean;
    }) => orgPatch<KioskRelease>(`/kiosk/releases/${versionCode}`, mudanca),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['org-kiosk-releases'] }),
  });
}

/** Um totem de qualquer loja e a versão dele, pelo último sinal de vida. */
export interface TotemNaVersao {
  id: string;
  nome: string;
  loja: string;
  ultimoSinal: string | null;
  /** "0.6.14+45". */
  appVersao: string | null;
  /** silencioso | confirmacao | sem_permissao | play. `null` = app anterior ao 0.6.14. */
  modo: string | null;
  /** em_dia | disponivel | baixando | pronta | instalando | falhou */
  situacao: string | null;
  detalhe: string | null;
}

export function useTotens(): UseQueryResult<TotemNaVersao[]> {
  return useQuery({
    queryKey: ['org-kiosk-totens'],
    queryFn: () => orgGet<TotemNaVersao[]>('/kiosk/totens'),
    refetchInterval: 30_000,
    retry: false,
  });
}

// ── Windows (só download; sem auto-update) ──────────────────────────────────

export interface WindowsBuild {
  id: string;
  versao: string;
  url: string;
  sha256: string;
  notas: string | null;
  ativo: boolean;
  createdAt: string;
}

export function useWindowsBuilds(): UseQueryResult<WindowsBuild[]> {
  return useQuery({
    queryKey: ['org-windows-builds'],
    queryFn: () => orgGet<WindowsBuild[]>('/kiosk/windows'),
    retry: false,
  });
}

export interface PublicarWindowsInput {
  build: File;
  versao: string;
  notas?: string;
}

export function usePublicarWindows() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PublicarWindowsInput) => {
      const form = new FormData();
      form.append('build', input.build);
      form.append('versao', input.versao);
      if (input.notas) form.append('notas', input.notas);
      return orgPost<WindowsBuild, FormData>('/kiosk/windows', form);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['org-windows-builds'] }),
  });
}
