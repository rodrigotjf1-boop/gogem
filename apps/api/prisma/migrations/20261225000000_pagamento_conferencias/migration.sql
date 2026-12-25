-- O dinheiro do totem conferido ate o fim (24/12/2026).
-- Cada cobranca do totem (cartao na maquininha ou PIX) ganha uma linha aqui e so se encerra quando
-- o destino do dinheiro e conhecido: virou venda, nao houve cobranca, foi devolvido ou ficou com uma
-- pessoa. Sem isto, o cliente que pagava DEPOIS de o totem desistir (120 s no cartao, 300 s no PIX)
-- ficava sem pedido e sem o dinheiro, e ninguem era avisado; e o estorno "solicitado" nunca era
-- conferido.
--   * so acrescenta: tabela nova, o codigo de antes nao a conhece;
--   * idempotente: o container aplica a cada subida e pode rodar de novo.
CREATE TABLE IF NOT EXISTS "pagamento_conferencias" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "meio" TEXT NOT NULL,
    "dispositivoId" TEXT,
    "amountCents" INTEGER NOT NULL,
    "avisadoEm" TIMESTAMP(3),
    "desistiuEm" TIMESTAMP(3),
    "desistiuMotivo" TEXT,
    "aprovadoEm" TIMESTAMP(3),
    "alertadoEm" TIMESTAMP(3),
    "estornoStatus" TEXT,
    "estornoId" TEXT,
    "estornoPedidoEm" TIMESTAMP(3),
    "estornoTentativas" INTEGER NOT NULL DEFAULT 0,
    "tentativas" INTEGER NOT NULL DEFAULT 0,
    "proximaEm" TIMESTAMP(3) NOT NULL,
    "desfecho" TEXT,
    "encerradoEm" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pagamento_conferencias_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "pagamento_conferencias_tenantId_orderId_key" ON "pagamento_conferencias"("tenantId", "orderId");

CREATE INDEX IF NOT EXISTS "pagamento_conferencias_desfecho_proximaEm_idx" ON "pagamento_conferencias"("desfecho", "proximaEm");

-- As regras ficam numa linha cada (os testes aplicam o arquivo comando por comando).
DO $$ BEGIN ALTER TABLE "pagamento_conferencias" ADD CONSTRAINT "pagamento_conferencias_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE; EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "pagamento_conferencias" ADD CONSTRAINT "pagamento_conferencias_meio_check" CHECK ("meio" IN ('point', 'pix')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "pagamento_conferencias" ADD CONSTRAINT "pagamento_conferencias_estorno_check" CHECK ("estornoStatus" IS NULL OR "estornoStatus" IN ('pedir', 'pedido', 'feito', 'negado')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "pagamento_conferencias" ADD CONSTRAINT "pagamento_conferencias_desfecho_check" CHECK ("desfecho" IS NULL OR "desfecho" IN ('vendido', 'sem_cobranca', 'estornado', 'com_a_loja', 'manual')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- O passado, parte 1: os estornos pedidos nos ultimos 90 dias. "Pedido" nao e "o dinheiro voltou":
-- a rotina consulta cada um no Mercado Pago e o relatorio passa a dizer se foi confirmado.
INSERT INTO "pagamento_conferencias" ("id", "tenantId", "orderId", "meio", "amountCents", "avisadoEm", "aprovadoEm", "estornoStatus", "estornoPedidoEm", "proximaEm", "createdAt", "updatedAt") SELECT gen_random_uuid()::text, p."tenantId", p."orderId", 'point', p."amountCents", p."createdAt", p."createdAt", 'pedido', p."updatedAt", CURRENT_TIMESTAMP, p."createdAt", CURRENT_TIMESTAMP FROM "point_payments" p WHERE p."status" = 'refunded' AND p."paymentId" IS NOT NULL AND p."createdAt" > CURRENT_TIMESTAMP - INTERVAL '90 days' ON CONFLICT DO NOTHING;

INSERT INTO "pagamento_conferencias" ("id", "tenantId", "orderId", "meio", "amountCents", "avisadoEm", "aprovadoEm", "estornoStatus", "estornoPedidoEm", "proximaEm", "createdAt", "updatedAt") SELECT gen_random_uuid()::text, c."tenantId", c."orderId", 'pix', c."amountCents", c."createdAt", c."createdAt", 'pedido', c."updatedAt", CURRENT_TIMESTAMP, c."createdAt", CURRENT_TIMESTAMP FROM "pix_charges" c WHERE c."status" = 'refunded' AND c."psp" <> 'sandbox' AND c."pspRef" IS NOT NULL AND c."createdAt" > CURRENT_TIMESTAMP - INTERVAL '90 days' ON CONFLICT DO NOTHING;

-- O passado, parte 2: as cobrancas dos ultimos 30 dias que o GoGeM deu por nao pagas. O Mercado Pago
-- diz se alguma foi paga depois. "avisadoEm" preenchido = SO AVISA (nada e devolvido sozinho: a loja
-- pode ja ter resolvido no balcao). A cobranca de teste do painel ("teste-...") fica de fora: ela e da
-- Orders API e tem o proprio acompanhamento.
INSERT INTO "pagamento_conferencias" ("id", "tenantId", "orderId", "meio", "amountCents", "avisadoEm", "proximaEm", "createdAt", "updatedAt") SELECT gen_random_uuid()::text, p."tenantId", p."orderId", 'point', p."amountCents", p."createdAt", CURRENT_TIMESTAMP, p."createdAt", CURRENT_TIMESTAMP FROM "point_payments" p WHERE p."status" IN ('pending', 'cancelled', 'error') AND p."intentId" IS NOT NULL AND p."orderId" NOT LIKE 'teste-%' AND p."createdAt" > CURRENT_TIMESTAMP - INTERVAL '30 days' ON CONFLICT DO NOTHING;

INSERT INTO "pagamento_conferencias" ("id", "tenantId", "orderId", "meio", "amountCents", "avisadoEm", "proximaEm", "createdAt", "updatedAt") SELECT gen_random_uuid()::text, c."tenantId", c."orderId", 'pix', c."amountCents", c."createdAt", CURRENT_TIMESTAMP, c."createdAt", CURRENT_TIMESTAMP FROM "pix_charges" c WHERE c."status" IN ('pending', 'expired', 'cancelled', 'error') AND c."psp" <> 'sandbox' AND c."pspRef" IS NOT NULL AND c."createdAt" > CURRENT_TIMESTAMP - INTERVAL '30 days' ON CONFLICT DO NOTHING;
