-- A etapa que deixa escolher a MESMA opcao mais de uma vez (27/12/2026), como no Regem.
--   * so acrescenta: coluna nova com padrao, o codigo de antes nao a conhece;
--   * idempotente: o container aplica a cada subida e pode rodar de novo.
ALTER TABLE "complemento_grupos" ADD COLUMN IF NOT EXISTS "permiteRepetir" BOOLEAN NOT NULL DEFAULT false;
