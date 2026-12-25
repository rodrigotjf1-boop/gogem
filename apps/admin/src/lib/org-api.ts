import axios, {
  type AxiosInstance,
  type AxiosRequestConfig,
  type InternalAxiosRequestConfig,
} from 'axios';
import { clearOrgToken, getOrgToken } from './org-token';

/**
 * Cliente HTTP do **Console da Distribuição** (organização). Instância axios
 * PRÓPRIA: injeta o token ORG (`gogem.org.token`), e em 401 limpa e volta pra
 * `/distribuicao/login` (não pro /login do cliente). Mesma baseURL da API.
 */
const baseURL = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

export const orgApi: AxiosInstance = axios.create({
  baseURL,
  headers: { 'Content-Type': 'application/json' },
});

orgApi.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = getOrgToken();
  // Um token posto à mão (o do cadastro do segundo fator) vale no lugar da sessão.
  if (token && !config.headers.has('Authorization')) {
    config.headers.set('Authorization', `Bearer ${token}`);
  }
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    config.headers.delete('Content-Type');
  }
  return config;
});

orgApi.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error?.response?.status === 401) {
      clearOrgToken();
      if (
        typeof window !== 'undefined' &&
        !window.location.pathname.startsWith('/distribuicao/login')
      ) {
        window.location.assign('/distribuicao/login');
      }
    }
    return Promise.reject(error);
  },
);

export async function orgGet<T>(
  url: string,
  config?: AxiosRequestConfig,
): Promise<T> {
  const { data } = await orgApi.get<T>(url, config);
  return data;
}

export async function orgPost<T, B = unknown>(
  url: string,
  body?: B,
  config?: AxiosRequestConfig,
): Promise<T> {
  const { data } = await orgApi.post<T>(url, body, config);
  return data;
}

export async function orgPatch<T, B = unknown>(
  url: string,
  body?: B,
): Promise<T> {
  const { data } = await orgApi.patch<T>(url, body);
  return data;
}

/**
 * POST com um token próprio no lugar da sessão: o token do CADASTRO do segundo
 * fator (AG0, A22), que só `auth/mfa/iniciar` e `auth/mfa/confirmar` aceitam.
 */
export async function orgPostComToken<T, B = unknown>(
  url: string,
  token: string,
  body?: B,
): Promise<T> {
  const { data } = await orgApi.post<T>(url, body, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return data;
}
