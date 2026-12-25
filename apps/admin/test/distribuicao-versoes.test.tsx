import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import App from '@/App';
import { server } from '@/test/msw/server';
import type { KioskRelease, TotemNaVersao } from '@/lib/org-releases';
import { clearOrgToken, setOrgToken } from '@/lib/org-token';
import { queryClient } from '@/lib/query';

const API = import.meta.env.VITE_API_URL ?? 'http://localhost:3000/api/v1';

const versao = (
  versionCode: number,
  versionName: string,
  mais: Partial<KioskRelease> = {},
): KioskRelease => ({
  id: `v${versionCode}`,
  versionCode,
  versionName,
  apkUrl: 'https://exemplo/a.apk',
  sha256: 'a'.repeat(64),
  notas: null,
  obrigatorio: false,
  ativo: true,
  createdAt: '2026-12-26T12:00:00Z',
  ...mais,
});

const totem = (
  nome: string,
  mais: Partial<TotemNaVersao> = {},
): TotemNaVersao => ({
  id: nome,
  nome,
  loja: 'Loja Centro',
  ultimoSinal: new Date().toISOString(),
  appVersao: '0.6.14+45',
  modo: 'silencioso',
  situacao: 'em_dia',
  detalhe: null,
  ...mais,
});

/** Abre a tela com o servidor simulado. Devolve as mudanças que a tela pediu. */
async function abrir(versoes: KioskRelease[], totens: TotemNaVersao[]) {
  const pedidos: { versionCode: number; corpo: unknown }[] = [];
  server.use(
    http.get(`${API}/org/me`, () =>
      HttpResponse.json({
        id: 'org-1',
        email: 'pessoa@exemplo.com.br',
        nome: 'Pessoa da DMS',
        papel: 'admin',
        ativo: true,
        totpAtivo: true,
      }),
    ),
    http.get(`${API}/kiosk/releases`, () => HttpResponse.json(versoes)),
    http.get(`${API}/kiosk/windows`, () => HttpResponse.json([])),
    http.get(`${API}/kiosk/totens`, () => HttpResponse.json(totens)),
    http.patch(`${API}/kiosk/releases/:code`, async ({ params, request }) => {
      const corpo = (await request.json()) as Partial<KioskRelease>;
      const alvo = versoes.find((v) => v.versionCode === Number(params.code))!;
      pedidos.push({ versionCode: alvo.versionCode, corpo });
      Object.assign(alvo, corpo);
      return HttpResponse.json(alvo);
    }),
  );
  window.history.pushState({}, '', '/distribuicao/versoes');
  render(<App />);
  await screen.findByRole('heading', { name: 'Versões do totem' });
  return pedidos;
}

const linha = async (texto: string) =>
  within((await screen.findByText(texto)).closest('li')!);

beforeEach(() => {
  queryClient.clear();
  setOrgToken('tok-org');
});
afterEach(() => clearOrgToken());

describe('Console da Distribuição — versões do totem', () => {
  it('pausa a versão com defeito num toque, e só retoma depois de confirmar', async () => {
    const pedidos = await abrir(
      [versao(46, '0.6.15'), versao(45, '0.6.14'), versao(44, '0.6.13')],
      [],
    );
    const nova = await linha('0.6.15');
    expect(nova.getByText('no ar')).toBeInTheDocument();
    // Só a versão no ar se pausa: as anteriores já não vão para nenhum totem.
    expect(screen.getAllByRole('button', { name: 'Pausar' })).toHaveLength(1);

    fireEvent.click(nova.getByRole('button', { name: 'Pausar' }));
    await waitFor(async () =>
      expect((await linha('0.6.15')).getByText('pausada')).toBeInTheDocument(),
    );
    expect((await linha('0.6.14')).getByText('no ar')).toBeInTheDocument();

    fireEvent.click(
      (await linha('0.6.15')).getByRole('button', { name: 'Retomar' }),
    );
    const janela = within(await screen.findByRole('dialog'));
    expect(pedidos).toEqual([{ versionCode: 46, corpo: { ativo: false } }]);
    fireEvent.click(janela.getByRole('button', { name: 'Retomar' }));
    await waitFor(() =>
      expect(pedidos.at(-1)).toEqual({
        versionCode: 46,
        corpo: { ativo: true },
      }),
    );
  });

  it('libera para todos os totens sem esperar a primeira venda', async () => {
    const pedidos = await abrir([versao(46, '0.6.15')], []);
    fireEvent.click(
      (await linha('0.6.15')).getByRole('button', {
        name: 'Liberar para todos',
      }),
    );
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Liberar para todos',
      }),
    );
    expect(
      await screen.findByText('no ar, liberada para todos'),
    ).toBeInTheDocument();
    expect(pedidos).toEqual([
      { versionCode: 46, corpo: { obrigatorio: true } },
    ]);
  });

  it('mostra a versão de cada totem e o que falta para a nova entrar', async () => {
    await abrir(
      [versao(46, '0.6.15')],
      [
        totem('Totem 1', { appVersao: '0.6.15+46' }),
        totem('Totem 2', {
          situacao: 'pronta',
          detalhe: 'esperando o Totem 1 fazer a primeira venda na versão nova',
        }),
        totem('Totem 3', {
          modo: 'confirmacao',
          situacao: 'falhou',
          detalhe: 'sem espaço no aparelho',
        }),
        totem('Totem 4', {
          appVersao: '0.6.10+41',
          modo: null,
          situacao: null,
          ultimoSinal: null,
        }),
      ],
    );
    const t1 = await linha('Totem 1');
    expect(t1.getByText('0.6.15')).toBeInTheDocument();
    expect(t1.queryByText('falta a 0.6.15')).not.toBeInTheDocument();
    const t2 = await linha('Totem 2');
    expect(t2.getByText('falta a 0.6.15')).toBeInTheDocument();
    expect(t2.getByText('atualiza sozinho')).toBeInTheDocument();
    expect(
      t2.getByText(
        'baixada: esperando o Totem 1 fazer a primeira venda na versão nova',
      ),
    ).toBeInTheDocument();
    const t3 = await linha('Totem 3');
    expect(t3.getByText('pede um toque em Instalar')).toBeInTheDocument();
    expect(
      t3.getByText('não entrou: sem espaço no aparelho'),
    ).toBeInTheDocument();
    const t4 = await linha('Totem 4');
    expect(
      t4.getByText('app antigo: pede um toque em Instalar · nunca ligou'),
    ).toBeInTheDocument();
  });
});
