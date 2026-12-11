-- "Criar com IA" do carrossel (plano graph-carrossel, G2, 10/12/2026): cada imagem ou GIF pedido ao
-- DMS Graph pelo painel.
--   * guarda quem pediu o que (D9) e a midia copiada para o armazenamento do GoGeM (D8);
--   * (tenantId, chave) unico: a mesma tentativa repetida nao cria outra linha nem cobra de novo;
--   * as nao usadas aparecem por 7 dias; a descartada ou vencida, fora do carrossel, sai.
-- Tabela nova: o codigo de antes nao a conhece. Idempotente: pode rodar de novo.
CREATE TABLE IF NOT EXISTS "graph_criacoes" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "tipo" TEXT NOT NULL,
    "ferramenta" TEXT NOT NULL,
    "situacao" TEXT NOT NULL,
    "pedido" TEXT,
    "pedidoHash" TEXT NOT NULL,
    "formato" TEXT,
    "url" TEXT,
    "chaveArmazenamento" TEXT,
    "mimeType" TEXT,
    "bytes" INTEGER,
    "erro" TEXT,
    "criadaPorId" TEXT,
    "criadaPorNome" TEXT,
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "atualizadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "descartadaEm" TIMESTAMP(3),
    "conferidaEm" TIMESTAMP(3),

    CONSTRAINT "graph_criacoes_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "graph_criacoes_tenantId_chave_key" ON "graph_criacoes"("tenantId", "chave");

CREATE INDEX IF NOT EXISTS "graph_criacoes_tenantId_criadaEm_idx" ON "graph_criacoes"("tenantId", "criadaEm");
