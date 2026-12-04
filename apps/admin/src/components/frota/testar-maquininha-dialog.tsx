import * as React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog } from '@/components/ui/dialog';
import {
  cobrancaParada,
  useCancelarTeste,
  useCobrancaTeste,
  useCriarTeste,
  useEstornarTeste,
  useModoPdv,
  useTerminaisDoTeste,
  type CobrancaTeste,
  type TerminalDoTeste,
} from '@/lib/frota';
import { mensagemDeErro } from '@/lib/publicacao';

/** Os valores que a API aceita no teste (centavos). */
const VALORES = [100, 200, 500] as const;
/** Depois disso sem a maquininha pegar, mostra a dica do "Atualizar". */
const DICA_ATUALIZAR_S = 20;

function reais(centavos: number): string {
  return `R$ ${(centavos / 100).toFixed(2).replace('.', ',')}`;
}

function rotuloModo(modo: string | null): string {
  if (modo === 'PDV') return 'Modo PDV';
  if (modo === 'STANDALONE') return 'Sem integração';
  return 'Modo desconhecido';
}

const FORMAS: Record<string, string> = {
  credito: 'crédito',
  debito: 'débito',
  voucher: 'vale',
};

/**
 * Auto atendimentos › Testar maquininha: manda uma cobrança de verdade (R$ 1,
 * 2 ou 5) para a maquininha escolhida pela Orders API do Mercado Pago, mostra
 * em quanto tempo ela pegou a cobrança e deixa cancelar ou estornar. Não cria
 * pedido nem vai ao Regem; os totens seguem no caminho de hoje.
 */
export function TestarMaquininhaDialog({
  aberto,
  onFechar,
}: {
  aberto: boolean;
  onFechar: () => void;
}) {
  const [cobrancaId, setCobrancaId] = React.useState<string | null>(null);
  const [enviadaEm, setEnviadaEm] = React.useState<number>(0);

  React.useEffect(() => {
    if (aberto) setCobrancaId(null);
  }, [aberto]);

  return (
    <Dialog
      aberto={aberto}
      onFechar={onFechar}
      titulo="Testar maquininha"
      descricao="Manda uma cobrança de verdade para a maquininha, pela forma nova do Mercado Pago."
      larguraClasse="max-w-lg"
    >
      {cobrancaId ? (
        <AcompanharCobranca
          id={cobrancaId}
          enviadaEm={enviadaEm}
          onNovoTeste={() => setCobrancaId(null)}
          onFechar={onFechar}
        />
      ) : (
        <EscolherMaquininha
          aberto={aberto}
          onEnviada={(c) => {
            setEnviadaEm(Date.now());
            setCobrancaId(c.id);
          }}
        />
      )}
    </Dialog>
  );
}

function EscolherMaquininha({
  aberto,
  onEnviada,
}: {
  aberto: boolean;
  onEnviada: (c: CobrancaTeste) => void;
}) {
  const qc = useQueryClient();
  const terminais = useTerminaisDoTeste(aberto);
  const modoPdv = useModoPdv();
  const criar = useCriarTeste();
  const [valor, setValor] = React.useState<number>(VALORES[0]);
  const [aviso, setAviso] = React.useState<string | null>(null);
  const [erro, setErro] = React.useState<string | null>(null);
  const ocupado = modoPdv.isPending || criar.isPending;

  async function passarParaPdv(t: TerminalDoTeste) {
    setErro(null);
    setAviso(null);
    try {
      const r = await modoPdv.mutateAsync(t.id);
      setAviso(r.mensagem);
    } catch (e) {
      setErro(mensagemDeErro(e));
    }
  }

  async function testar(t: TerminalDoTeste) {
    setErro(null);
    setAviso(null);
    try {
      const c = await criar.mutateAsync({ terminalId: t.id, valorCentavos: valor });
      qc.setQueryData(['point-teste', c.id], c);
      onEnviada(c);
    } catch (e) {
      setErro(mensagemDeErro(e));
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted-foreground">
        A cobrança deve aparecer sozinha na maquininha. Pague com um cartão seu e
        estorne logo depois pelo botão <strong>Estornar</strong> — o valor volta
        ao cartão. Não cria pedido nem vai ao Regem.
      </p>

      <div className="space-y-2" role="group" aria-labelledby="valor-do-teste">
        <span id="valor-do-teste" className="text-xs font-medium">
          Valor do teste
        </span>
        <div className="flex flex-wrap gap-2">
          {VALORES.map((v) => (
            <Button
              key={v}
              type="button"
              size="sm"
              variant={valor === v ? 'primary' : 'outline'}
              aria-pressed={valor === v}
              onClick={() => setValor(v)}
            >
              {reais(v)}
            </Button>
          ))}
        </div>
      </div>

      {aviso && (
        <p className="rounded-md bg-success/10 p-3 text-xs text-success" role="status">
          {aviso}
        </p>
      )}
      {erro && (
        <p className="rounded-md bg-destructive/10 p-3 text-xs text-destructive" role="alert">
          {erro}
        </p>
      )}

      {terminais.isLoading && (
        <div className="flex items-center gap-2 py-2 text-muted-foreground" role="status">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Buscando as maquininhas da conta…
        </div>
      )}
      {terminais.isError && (
        <div className="space-y-2">
          <p className="text-destructive">{mensagemDeErro(terminais.error)}</p>
          <Button variant="outline" size="sm" onClick={() => terminais.refetch()}>
            Tentar de novo
          </Button>
        </div>
      )}
      {terminais.data && terminais.data.length === 0 && (
        <p className="text-muted-foreground">
          Nenhuma maquininha na conta do Mercado Pago da loja. Faça o login na
          maquininha com a conta da loja (pelo QR, no app do Mercado Pago),
          escolhendo a loja e um caixa que não tenha outra maquininha.
        </p>
      )}
      {terminais.data && terminais.data.length > 0 && (
        <ul className="space-y-2">
          {terminais.data.map((t) => (
            <li key={t.id} className="space-y-2 rounded-md border border-input p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="break-all font-mono text-xs">{t.id}</span>
                <Badge variant={t.modo === 'PDV' ? 'success' : 'muted'}>
                  {rotuloModo(t.modo)}
                </Badge>
              </div>
              {t.totem && (
                <p className="text-xs text-muted-foreground">
                  Usada no totem “{t.totem}” da loja — o teste vai para ela.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {t.modo === 'PDV' ? (
                  <Button size="sm" variant="primary" disabled={ocupado} onClick={() => testar(t)}>
                    Testar com {reais(valor)}
                  </Button>
                ) : (
                  <Button size="sm" variant="outline" disabled={ocupado} onClick={() => passarParaPdv(t)}>
                    Passar para o modo PDV
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {(terminais.data || terminais.isError) && (
        <Button
          variant="ghost"
          size="sm"
          disabled={terminais.isFetching}
          onClick={() => terminais.refetch()}
        >
          {terminais.isFetching && <Loader2 className="size-4 animate-spin" aria-hidden />}
          Atualizar a lista
        </Button>
      )}
    </div>
  );
}

function AcompanharCobranca({
  id,
  enviadaEm,
  onNovoTeste,
  onFechar,
}: {
  id: string;
  enviadaEm: number;
  onNovoTeste: () => void;
  onFechar: () => void;
}) {
  const qc = useQueryClient();
  const consulta = useCobrancaTeste(id);
  const cancelar = useCancelarTeste();
  const estornar = useEstornarTeste();
  const [agora, setAgora] = React.useState(() => Date.now());
  const [pegouEmS, setPegouEmS] = React.useState<number | null>(null);
  const [mensagem, setMensagem] = React.useState<string | null>(null);
  const [erro, setErro] = React.useState<string | null>(null);
  const [confirmarEstorno, setConfirmarEstorno] = React.useState(false);

  const c = consulta.data;
  const situacao = c?.situacao ?? 'created';
  const parada = cobrancaParada(situacao);

  // Relógio de "há N s" enquanto a cobrança anda.
  React.useEffect(() => {
    if (parada) return;
    const t = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(t);
  }, [parada]);

  // Em quanto tempo a maquininha pegou (primeira vez que saiu de "created").
  React.useEffect(() => {
    if (pegouEmS !== null) return;
    if (['at_terminal', 'processed', 'failed', 'action_required'].includes(situacao)) {
      setPegouEmS(Math.max(1, Math.round((Date.now() - enviadaEm) / 1000)));
    }
  }, [situacao, pegouEmS, enviadaEm]);

  const segundos = Math.max(0, Math.round((agora - enviadaEm) / 1000));

  async function fazer(acao: 'cancelar' | 'estornar') {
    setErro(null);
    setMensagem(null);
    try {
      const r = await (acao === 'cancelar' ? cancelar : estornar).mutateAsync(id);
      qc.setQueryData(['point-teste', id], r);
      if (r.mensagem) setMensagem(r.mensagem);
    } catch (e) {
      setErro(mensagemDeErro(e));
      throw e;
    }
  }

  let titulo: string;
  switch (situacao) {
    case 'created':
      titulo = `Enviada há ${segundos} s — esperando a maquininha pegar.`;
      break;
    case 'at_terminal':
      titulo = `Na maquininha${pegouEmS ? ` (pegou em ~${pegouEmS} s)` : ''}. Passe o cartão.`;
      break;
    case 'processed':
      titulo = `Paga${c?.forma ? ` no ${FORMAS[c.forma] ?? c.forma}` : ''}${c?.bandeira ? ` · ${c.bandeira}` : ''}.`;
      break;
    case 'refunded':
      titulo = 'Estornada — o valor volta ao cartão.';
      break;
    case 'canceled':
      titulo = 'Cancelada.';
      break;
    case 'expired':
      titulo = 'Expirou sem pagamento (2 minutos).';
      break;
    case 'failed':
      titulo = `Recusada${c?.detalhe ? ` (${c.detalhe})` : ''}.`;
      break;
    case 'action_required':
      titulo = 'A maquininha pede uma confirmação — confira a tela dela.';
      break;
    case 'nao_enviada':
      titulo = 'Não chegou ao Mercado Pago.';
      break;
    default:
      titulo = `Situação: ${situacao}.`;
  }

  const ok = situacao === 'processed' || situacao === 'refunded';
  const ruim = ['failed', 'expired', 'nao_enviada'].includes(situacao);
  const andando = situacao === 'created' || situacao === 'at_terminal';

  return (
    <div className="space-y-4 text-sm">
      <p className="text-xs text-muted-foreground">
        <span className="font-mono">…{(c?.terminalId ?? '').slice(-8)}</span>
        {c && ` · ${reais(c.valorCentavos)}`}
      </p>

      <div
        className={
          'rounded-md border p-3 ' +
          (ok ? 'border-success/40 bg-success/10' : ruim ? 'border-destructive/40 bg-destructive/10' : 'border-input')
        }
        role="status"
        aria-live="polite"
      >
        <p className="flex items-center gap-2 font-medium">
          {andando && <Loader2 className="size-4 animate-spin" aria-hidden />}
          {titulo}
        </p>
        {pegouEmS !== null && situacao !== 'at_terminal' && situacao !== 'created' && (
          <p className="mt-1 text-xs text-muted-foreground">
            A maquininha pegou a cobrança em ~{pegouEmS} s.
          </p>
        )}
        {situacao === 'created' && segundos >= DICA_ATUALIZAR_S && (
          <p className="mt-1 text-xs text-muted-foreground">
            Não apareceu? Toque em <strong>Atualizar</strong> na maquininha — é a
            reserva que o Mercado Pago indica quando ela não carrega sozinha.
          </p>
        )}
      </div>

      {consulta.isError && (
        <p className="text-xs text-destructive" role="alert">
          {mensagemDeErro(consulta.error)} (continua tentando)
        </p>
      )}
      {mensagem && (
        <p className="text-xs text-muted-foreground" role="status">
          {mensagem}
        </p>
      )}
      {erro && (
        <p className="rounded-md bg-destructive/10 p-3 text-xs text-destructive" role="alert">
          {erro}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {andando && (
          <Button
            variant="outline"
            size="sm"
            disabled={cancelar.isPending}
            onClick={() => fazer('cancelar').catch(() => undefined)}
          >
            {cancelar.isPending && <Loader2 className="size-4 animate-spin" aria-hidden />}
            Cancelar cobrança
          </Button>
        )}
        {situacao === 'processed' && c && (
          <Button variant="primary" size="sm" onClick={() => setConfirmarEstorno(true)}>
            Estornar {reais(c.valorCentavos)}
          </Button>
        )}
        {situacao === 'action_required' && (
          <Button variant="outline" size="sm" onClick={() => consulta.refetch()}>
            Consultar de novo
          </Button>
        )}
        {parada && situacao !== 'processed' && (
          <Button variant="outline" size="sm" onClick={onNovoTeste}>
            Novo teste
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onFechar}>
          Fechar
        </Button>
      </div>
      {andando && (
        <p className="text-xs text-muted-foreground">
          Se fechar agora, a cobrança continua na maquininha até expirar (2 minutos).
        </p>
      )}

      <ConfirmDialog
        aberto={confirmarEstorno}
        titulo={`Estornar ${c ? reais(c.valorCentavos) : ''}?`}
        descricao="O valor volta ao cartão usado no teste, no prazo do banco."
        rotuloConfirmar="Estornar"
        onConfirmar={() => fazer('estornar')}
        onFechar={() => setConfirmarEstorno(false)}
      />
    </div>
  );
}
