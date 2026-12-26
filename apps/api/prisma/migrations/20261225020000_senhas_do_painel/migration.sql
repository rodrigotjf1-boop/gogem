-- A senha do painel do totem, definida por loja (25/12/2026).
-- Quem confere e o totem, sem internet: aqui fica so o resumo da senha (PBKDF2 com sal), que ele
-- recebe na sincronizacao. Uma linha por empresa.
--   * so acrescenta: tabela nova, o codigo de antes nao a conhece;
--   * idempotente: o container aplica a cada subida e pode rodar de novo.
CREATE TABLE IF NOT EXISTS "senhas_do_painel" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "sal" TEXT NOT NULL,
    "iteracoes" INTEGER NOT NULL,
    "resumo" TEXT NOT NULL,
    "definidaEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "senhas_do_painel_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "senhas_do_painel_tenantId_key" ON "senhas_do_painel"("tenantId");

-- A regra fica numa linha so (os testes aplicam o arquivo comando por comando).
DO $$ BEGIN ALTER TABLE "senhas_do_painel" ADD CONSTRAINT "senhas_do_painel_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
