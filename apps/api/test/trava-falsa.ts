/**
 * A tabela `senha_tentativas` em memória, para os testes de unidade (o CI do GoGeM não tem
 * Postgres): responde às três instruções de `src/common/trava-da-senha.ts` (reservar, ler o prazo,
 * zerar e devolver) com a mesma regra do SQL — a reserva confere o teto e fecha a porta numa
 * operação só, e a travada não devolve linha. O SQL de verdade se prova em
 * `trava-da-senha.pg.spec.ts`, contra o Postgres.
 */
export interface LinhaDaTrava {
  erros: number;
  ultimoErroEm: Date | null;
  travadaAte: Date | null;
}

export function travaFalsa(relogio: () => number = () => Date.now()) {
  const linhas = new Map<string, LinhaDaTrava>();
  const k = (porta: unknown, chave: unknown) => `${porta}|${chave}`;
  const texto = (s: TemplateStringsArray) => s.join('?').replace(/\s+/g, ' ');

  async function $queryRaw(s: TemplateStringsArray, ...v: unknown[]) {
    const q = texto(s);
    const agora = relogio();
    if (q.includes('insert into "senha_tentativas"')) {
      const [porta, chave, teto, minutos, janela] = v as [
        string,
        string,
        number,
        number,
        number | null,
      ];
      const l = linhas.get(k(porta, chave));
      if (l && l.travadaAte && l.travadaAte.getTime() > agora) return [];
      const recomeca =
        !l ||
        (janela != null &&
          (l.ultimoErroEm?.getTime() ?? 0) < agora - janela * 60_000);
      const erros = recomeca ? 1 : l.erros + 1;
      linhas.set(k(porta, chave), {
        erros,
        ultimoErroEm: new Date(agora),
        travadaAte: erros >= teto ? new Date(agora + minutos * 60_000) : null,
      });
      return [{ erros }];
    }
    if (q.includes('select "travadaAte" from "senha_tentativas"')) {
      const l = linhas.get(k(v[0], v[1]));
      return l ? [{ travadaAte: l.travadaAte }] : [];
    }
    throw new Error(`trava falsa: consulta desconhecida: ${q}`);
  }

  async function $executeRaw(s: TemplateStringsArray, ...v: unknown[]) {
    const q = texto(s);
    if (q.includes('delete from "senha_tentativas"')) {
      return linhas.delete(k(v[0], v[1])) ? 1 : 0;
    }
    if (q.includes('update "senha_tentativas" set "erros" = "erros" - 1')) {
      const l = linhas.get(k(v[0], v[1]));
      if (!l || l.erros !== v[2]) return 0;
      l.erros -= 1;
      l.travadaAte = null;
      return 1;
    }
    throw new Error(`trava falsa: comando desconhecido: ${q}`);
  }

  return {
    $queryRaw,
    $executeRaw,
    linhas,
    linha: (porta: string, chave: string) => linhas.get(k(porta, chave)),
  };
}
