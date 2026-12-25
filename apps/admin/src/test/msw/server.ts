import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

/**
 * Handlers default do MSW. O Shell (autenticado) chama `GET /cardapios` em toda
 * página (seletor de cardápio, Fase 3B), então respondemos um cardápio ativo
 * padrão aqui — as suítes que precisarem sobrescrevem com `server.use(...)`.
 * Os demais endpoints continuam por suíte.
 */
export const handlers = [
  http.get(`${API}/cardapios`, () =>
    HttpResponse.json([
      { id: 'card-ativo', nome: 'Cardápio padrão', ativo: true, ordem: 0, produtos: 0 },
    ]),
  ),
  // Auto atendimentos lê a situação da senha do painel do totem em toda abertura.
  http.get(`${API}/dispositivos/senha-do-painel`, () =>
    HttpResponse.json({ definida: false, em: null }),
  ),
  // Integrações lê o cartão do DMS Graph em toda abertura; desligado neste servidor = sem cartão.
  http.get(`${API}/integracoes/graph`, () =>
    HttpResponse.json({
      disponivel: false,
      podeLigar: false,
      empresaTemCnpj: false,
      recursos: [],
      ligacao: null,
      desligadaPeloGraphEm: null,
      capacidades: null,
    }),
  ),
];

export const server = setupServer(...handlers);
