-- "DMS Graph" (plano "Criar com IA" do carrossel, G1, 10/12/2026): o presidente liga a EMPRESA ao
-- DMS Graph pelo clique do DMS ID, e o GoGeM guarda a LIGACAO (o segredo dms_lg_graph_, CIFRADO).
--   * tenants.cnpj: os 14 digitos do CNPJ da empresa. Coluna nova e nula: o codigo de antes a
--     ignora. A conta da empresa no DMS Graph nasce e e achada por ele;
--   * graph_ligacoes: a ligacao da empresa. Uma viva por empresa (indice unico parcial); as
--     desligadas ficam, para dizer quem desligou e quando;
--   * graph_clique_pedidos: o pedido em andamento (o resumo do state e o verificador do PKCE
--     cifrado, presos a quem comecou; 10 minutos, uma vez).
-- Idempotente: pode rodar de novo.
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "cnpj" TEXT;

CREATE TABLE IF NOT EXISTS "graph_ligacoes" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "segredoCifrado" TEXT NOT NULL,
    "prefixo" TEXT NOT NULL,
    "contaGraph" TEXT,
    "contaNome" TEXT,
    "permissoes" JSONB NOT NULL DEFAULT '[]',
    "criadaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "criadaPorId" TEXT,
    "criadaPorNome" TEXT,
    "ultimoUsoEm" TIMESTAMP(3),
    "revogadaEm" TIMESTAMP(3),
    "revogadaOrigem" TEXT,
    "revogadaPorId" TEXT,

    CONSTRAINT "graph_ligacoes_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "graph_ligacoes_tenantId_idx" ON "graph_ligacoes"("tenantId");

-- Uma ligacao viva por empresa: duas voltas ao mesmo tempo nunca deixam duas.
CREATE UNIQUE INDEX IF NOT EXISTS "graph_ligacoes_uma_viva" ON "graph_ligacoes"("tenantId") WHERE "revogadaEm" IS NULL;

CREATE TABLE IF NOT EXISTS "graph_clique_pedidos" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "usuarioId" TEXT NOT NULL,
    "estadoHash" TEXT NOT NULL,
    "verificadorCifrado" TEXT NOT NULL,
    "permissoes" JSONB NOT NULL DEFAULT '[]',
    "criadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "venceEm" TIMESTAMP(3) NOT NULL,
    "usadoEm" TIMESTAMP(3),
    "resultado" TEXT,

    CONSTRAINT "graph_clique_pedidos_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "graph_clique_pedidos_estadoHash_key" ON "graph_clique_pedidos"("estadoHash");

CREATE INDEX IF NOT EXISTS "graph_clique_pedidos_venceEm_idx" ON "graph_clique_pedidos"("venceEm");
