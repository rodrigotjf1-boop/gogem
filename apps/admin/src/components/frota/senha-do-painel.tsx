import * as React from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  usaSenhaDaLoja,
  useDefinirSenhaDoPainel,
  useSenhaDoPainel,
  type Dispositivo,
} from '@/lib/frota';
import { mensagemDeErro } from '@/lib/publicacao';

/** A senha que abre o painel do totem: uma por loja, conferida no próprio aparelho. */
export function SenhaDoPainel({ totens }: { totens: Dispositivo[] }) {
  const senha = useSenhaDoPainel();
  const [aberto, setAberto] = React.useState(false);

  // Sem versão informada não dá para dizer nada do totem: fica de fora do aviso.
  const comADeFabrica = totens.filter(
    (d) =>
      d.ativo &&
      d.pareado &&
      d.ultimoStatus?.appVersao &&
      !usaSenhaDaLoja(d.ultimoStatus.appVersao),
  );

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card p-4">
      <div className="flex min-w-0 grow basis-64 items-start gap-3">
        <KeyRound className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 space-y-1 text-sm">
          <p className="font-medium">
            Senha do painel do totem{' '}
            {senha.data && !senha.data.definida && (
              <Badge variant="outline">De fábrica</Badge>
            )}
          </p>
          <p className="text-muted-foreground">
            {senha.isError
              ? 'Não foi possível carregar.'
              : !senha.data
                ? 'Carregando…'
                : senha.data.em
                  ? `Definida em ${new Date(senha.data.em).toLocaleString(
                      'pt-BR',
                      { dateStyle: 'short', timeStyle: 'short' },
                    )}. O totem ligado recebe em até 1 minuto.`
                  : 'Os totens ainda abrem com a senha de fábrica. Defina a da sua loja.'}
          </p>
          {senha.data?.definida && comADeFabrica.length > 0 && (
            <p className="text-amber-300">
              Ainda com a de fábrica, até atualizar o app para a 0.6.15:{' '}
              {comADeFabrica.map((d) => d.nome).join(', ')}.
            </p>
          )}
        </div>
      </div>
      {senha.isError ? (
        <Button variant="outline" size="sm" onClick={() => senha.refetch()}>
          Tentar novamente
        </Button>
      ) : (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setAberto(true)}
          disabled={!senha.data}
        >
          {senha.data?.definida ? 'Trocar senha' : 'Definir senha'}
        </Button>
      )}
      {aberto && <DefinirSenhaDialog onFechar={() => setAberto(false)} />}
    </div>
  );
}

function DefinirSenhaDialog({ onFechar }: { onFechar: () => void }) {
  const definir = useDefinirSenhaDoPainel();
  const [senha, setSenha] = React.useState('');
  const [erro, setErro] = React.useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (senha.length !== 6) {
      setErro('A senha tem 6 números.');
      return;
    }
    setErro(null);
    try {
      await definir.mutateAsync(senha);
      onFechar();
    } catch (err) {
      setErro(mensagemDeErro(err));
    }
  }

  return (
    <Dialog
      aberto
      onFechar={onFechar}
      titulo="Senha do painel do totem"
      descricao="A mesma para todos os totens da loja. Anote antes de salvar: ela não aparece de novo."
      larguraClasse="max-w-md"
    >
      <form className="space-y-4" onSubmit={onSubmit} noValidate>
        <div className="space-y-2">
          <Label htmlFor="senha-do-painel">Senha nova (6 números)</Label>
          <Input
            id="senha-do-painel"
            className="font-mono text-lg tracking-[0.3em]"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={senha}
            onChange={(e) => setSenha(e.target.value.replace(/\D/g, ''))}
            disabled={definir.isPending}
            autoFocus
          />
          {erro && (
            <p className="text-xs text-destructive" role="alert">
              {erro}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            onClick={onFechar}
            disabled={definir.isPending}
          >
            Cancelar
          </Button>
          <Button type="submit" variant="primary" disabled={definir.isPending}>
            {definir.isPending && (
              <Loader2 className="animate-spin" aria-hidden />
            )}
            Salvar
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
