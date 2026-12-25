-- O totem que se atualiza sozinho (25/12/2026).
-- Uma linha por totem e versao do app: de quem e a vez de sair do ar, quem ja abriu a versao e em
-- qual totem ela ja funcionou. E o que impede uma versao com defeito de parar todos os totens da
-- loja: um por vez, e os outros so depois de o primeiro vender com ela.
--   * so acrescenta: tabela nova, o codigo de antes nao a conhece;
--   * idempotente: o container aplica a cada subida e pode rodar de novo.
CREATE TABLE IF NOT EXISTS "atualizacoes_totem" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "dispositivoId" TEXT NOT NULL,
    "versionCode" INTEGER NOT NULL,
    "situacao" TEXT NOT NULL,
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "autorizadaEm" TIMESTAMP(3),
    "instaladaEm" TIMESTAMP(3),
    "aprovadaEm" TIMESTAMP(3),
    "detalhe" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "atualizacoes_totem_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "atualizacoes_totem_dispositivoId_versionCode_key" ON "atualizacoes_totem"("dispositivoId", "versionCode");

-- A vez: um totem por loja instalando cada versao. Dois que pedem no mesmo instante se decidem aqui.
CREATE UNIQUE INDEX IF NOT EXISTS "atualizacoes_totem_uma_por_vez" ON "atualizacoes_totem"("tenantId", "versionCode") WHERE "situacao" = 'instalando';

CREATE INDEX IF NOT EXISTS "atualizacoes_totem_tenantId_versionCode_idx" ON "atualizacoes_totem"("tenantId", "versionCode");

-- As regras ficam numa linha cada (os testes aplicam o arquivo comando por comando).
DO $$ BEGIN ALTER TABLE "atualizacoes_totem" ADD CONSTRAINT "atualizacoes_totem_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "atualizacoes_totem" ADD CONSTRAINT "atualizacoes_totem_dispositivoId_fkey" FOREIGN KEY ("dispositivoId") REFERENCES "dispositivos"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "atualizacoes_totem" ADD CONSTRAINT "atualizacoes_totem_situacao_check" CHECK ("situacao" IN ('instalando', 'instalada', 'falhou', 'esperando')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
