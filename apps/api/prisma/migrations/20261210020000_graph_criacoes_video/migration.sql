-- "Criar com IA" do carrossel, G3 (10/12/2026): o video pela IA e o video da loja.
--   * o video roda por fora no DMS Graph: a linha guarda o numero da tarefa da etapa em curso
--     ("video" ou "capa") e a ultima consulta (o GoGeM consulta no maximo a cada 15 s);
--   * cada video leva uma capa (V6): o totem antigo, o fraco e o com animacoes desligadas mostram
--     a capa no lugar do video;
--   * o indice (situacao, tipo) e o da rotina que consulta os videos em andamento de todas as
--     empresas.
-- So colunas novas e opcionais: o codigo de antes as ignora. Idempotente: pode rodar de novo.
ALTER TABLE "graph_criacoes" ADD COLUMN IF NOT EXISTS "tarefa" TEXT;
ALTER TABLE "graph_criacoes" ADD COLUMN IF NOT EXISTS "etapa" TEXT;
ALTER TABLE "graph_criacoes" ADD COLUMN IF NOT EXISTS "consultadaEm" TIMESTAMP(3);
ALTER TABLE "graph_criacoes" ADD COLUMN IF NOT EXISTS "capaUrl" TEXT;
ALTER TABLE "graph_criacoes" ADD COLUMN IF NOT EXISTS "capaChave" TEXT;
ALTER TABLE "graph_criacoes" ADD COLUMN IF NOT EXISTS "duracaoMs" INTEGER;

CREATE INDEX IF NOT EXISTS "graph_criacoes_situacao_tipo_idx" ON "graph_criacoes"("situacao", "tipo");
