/* eslint-disable no-console */
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

/**
 * Cria (ou atualiza a senha de) o 1º usuário da ORGANIZAÇÃO (DMS) — acesso ao
 * Console da Distribuição. Não há cadastro público; a org nasce por este seed.
 * Idempotente (upsert por e-mail). Roda no container da API (tem DATABASE_URL).
 *
 * O segundo fator é OBRIGATÓRIO no console (AG0, A22): a conta nova cadastra o
 * app autenticador no primeiro acesso. Perdeu o celular? Rode de novo com
 * `ORG_ADMIN_ZERAR_2FA=sim`: a senha nova vale e o app volta a ser cadastrado no
 * próximo acesso (a trava de senhas erradas da conta também sai).
 *
 * Uso:
 *   node dist/scripts/seed-org-admin.js <email> <senha> [nome]
 *   ORG_ADMIN_EMAIL=... ORG_ADMIN_SENHA=... node dist/scripts/seed-org-admin.js
 *   ORG_ADMIN_ZERAR_2FA=sim node dist/scripts/seed-org-admin.js <email> <senha>
 * (ou em dev: npm run seed:org-admin -- <email> <senha> [nome])
 */
async function main(): Promise<void> {
  const email = (process.argv[2] || process.env.ORG_ADMIN_EMAIL || '').trim();
  const senha = process.argv[3] || process.env.ORG_ADMIN_SENHA || '';
  const nome = process.argv[4] || process.env.ORG_ADMIN_NOME || 'DMS';
  const zerar2fa = process.env.ORG_ADMIN_ZERAR_2FA === 'sim';

  if (!email || senha.length < 8) {
    console.error(
      'Uso: seed-org-admin <email> <senha(>=8)> [nome]  (ou via ORG_ADMIN_EMAIL/ORG_ADMIN_SENHA; ORG_ADMIN_ZERAR_2FA=sim cadastra o app de novo)',
    );
    process.exit(1);
  }

  const prisma = new PrismaClient();
  const senhaHash = await bcrypt.hash(senha, 10);
  const u = await prisma.orgUsuario.upsert({
    where: { email },
    update: {
      senhaHash,
      nome,
      ativo: true,
      ...(zerar2fa ? { totpAtivo: false, totpSecret: null } : {}),
    },
    create: { email, senhaHash, nome, papel: 'admin' },
  });
  if (zerar2fa) {
    await prisma.senhaTentativa.deleteMany({
      where: { porta: 'console', chave: u.id },
    });
    await prisma.orgAuditoria.create({
      data: {
        orgUsuarioId: u.id,
        acao: 'mfa_zerado',
        detalhe: { origem: 'seed-org-admin' },
      },
    });
  }
  console.log(
    `[seed-org-admin] OK — org admin '${u.email}' (id ${u.id})${zerar2fa ? ' — o app autenticador será cadastrado de novo no próximo acesso' : ''}`,
  );
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error('[seed-org-admin] erro:', e);
  process.exit(1);
});
