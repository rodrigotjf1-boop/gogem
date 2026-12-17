-- AG0 (16/12/2026), A21 e A22: a trava por conta das senhas e o segundo fator obrigatorio no
-- Console da Distribuicao.
--   * senha_tentativas: uma linha por porta e conta. A tentativa e RESERVADA aqui antes de conferir
--     a senha, na mesma instrucao que confere o teto (src/common/trava-da-senha.ts). Reguas da
--     familia DMS: entrada (o login da loja) 10 erradas seguidas travam 15 minutos; console 5
--     (senha e codigo do app no mesmo contador) travam 15 minutos. O acerto apaga a linha. Sem
--     tenantId: e estado de seguranca, lido so pela chave (o id da conta);
--   * org_usuarios.totpSecret e totpAtivo: o app autenticador do console. Nasce desligado: quem
--     ainda nao tem cadastra no proximo acesso (a senha certa abre so o cadastro);
--   * org_auditorias: a trilha do console (entrada, senha ou codigo errado, segundo fator ativado).
-- Idempotente (o container aplica a cada subida) e so acrescenta: o codigo de antes ignora tudo isto.
CREATE TABLE IF NOT EXISTS "senha_tentativas" (
    "porta" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "erros" INTEGER NOT NULL DEFAULT 0,
    "ultimoErroEm" TIMESTAMPTZ(3),
    "travadaAte" TIMESTAMPTZ(3),

    CONSTRAINT "senha_tentativas_pkey" PRIMARY KEY ("porta","chave")
);

-- As regras ficam numa linha cada (os testes aplicam o arquivo comando por comando).
DO $$ BEGIN ALTER TABLE "senha_tentativas" ADD CONSTRAINT "senha_tentativas_porta_check" CHECK ("porta" IN ('entrada', 'console', 'confirmacao')); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "senha_tentativas" ADD CONSTRAINT "senha_tentativas_erros_check" CHECK ("erros" >= 0); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "org_usuarios" ADD COLUMN IF NOT EXISTS "totpSecret" TEXT;

ALTER TABLE "org_usuarios" ADD COLUMN IF NOT EXISTS "totpAtivo" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "org_auditorias" (
    "id" TEXT NOT NULL,
    "orgUsuarioId" TEXT,
    "acao" TEXT NOT NULL,
    "detalhe" JSONB,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "org_auditorias_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "org_auditorias_orgUsuarioId_createdAt_idx" ON "org_auditorias"("orgUsuarioId", "createdAt");
