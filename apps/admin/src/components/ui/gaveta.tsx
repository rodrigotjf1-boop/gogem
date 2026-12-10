import * as React from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Gaveta lateral acessível (a primeira do painel: o "Criar com IA" do carrossel). Abre pela direita
 * (embaixo, a tela inteira no celular), com o corpo que rola e o rodapé fixo.
 *
 * - `role="dialog"` + `aria-modal` + rótulo pelo título.
 * - Esc fecha só quando o foco está nela: um diálogo aberto POR CIMA (confirmação) fecha primeiro —
 *   por isso a confirmação é desenhada fora do painel.
 * - Trava a rolagem da página e devolve o foco a quem abriu.
 */
interface GavetaProps {
  aberta: boolean;
  onFechar: () => void;
  titulo: string;
  subtitulo?: string;
  rodape?: React.ReactNode;
  children: React.ReactNode;
}

export function Gaveta({
  aberta,
  onFechar,
  titulo,
  subtitulo,
  rodape,
  children,
}: GavetaProps) {
  const painelRef = React.useRef<HTMLDivElement>(null);
  const tituloId = React.useId();
  const subtituloId = React.useId();
  const fechar = React.useRef(onFechar);
  fechar.current = onFechar;

  React.useEffect(() => {
    if (!aberta) return;
    const antes = document.activeElement as HTMLElement | null;
    const overflowAntes = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    painelRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (!painelRef.current?.contains(document.activeElement)) return;
      fechar.current();
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflowAntes;
      if (antes && document.contains(antes)) antes.focus();
    };
  }, [aberta]);

  if (!aberta) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-black/50"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onFechar();
      }}
    >
      <div
        ref={painelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={tituloId}
        aria-describedby={subtitulo ? subtituloId : undefined}
        tabIndex={-1}
        className={cn(
          'flex h-full w-full max-w-xl flex-col border-l border-border bg-card text-card-foreground shadow-lg outline-none',
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-border p-4">
          <div className="min-w-0 space-y-1">
            <h2
              id={tituloId}
              className="font-display text-lg font-semibold leading-tight"
            >
              {titulo}
            </h2>
            {subtitulo && (
              <p id={subtituloId} className="text-sm text-muted-foreground">
                {subtitulo}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onFechar}
            aria-label="Fechar"
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="size-5" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
          {children}
        </div>
        {rodape && (
          <div className="border-t border-border bg-card p-4">{rodape}</div>
        )}
      </div>
    </div>
  );
}
