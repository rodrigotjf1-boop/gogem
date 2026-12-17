import { describe, expect, it } from 'vitest';
import {
  codigoAgora,
  gerarSegredoBase32,
  otpauthUri,
  verificarTotp,
} from './totp';

// A chave do exemplo da RFC 6238 ("12345678901234567890" em ASCII), em base32.
const RFC = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('TOTP do console (RFC 6238, SHA-1, 6 números, 30 s)', () => {
  it('os valores de teste da RFC 6238 (os 6 últimos números)', () => {
    const casos: [number, string][] = [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ];
    for (const [segundos, codigo] of casos) {
      expect(codigoAgora(RFC, segundos * 1000)).toBe(codigo);
      expect(verificarTotp(RFC, codigo, segundos * 1000)).toBe(true);
    }
  });

  it('aceita o passo de antes e o de depois; dois passos longe, não', () => {
    const t = 1_700_000_000_000;
    expect(verificarTotp(RFC, codigoAgora(RFC, t - 30_000), t)).toBe(true);
    expect(verificarTotp(RFC, codigoAgora(RFC, t + 30_000), t)).toBe(true);
    const longe = codigoAgora(RFC, t - 90_000);
    const perto = [-1, 0, 1].map((w) => codigoAgora(RFC, t + w * 30_000));
    if (!perto.includes(longe)) {
      expect(verificarTotp(RFC, longe, t)).toBe(false);
    }
  });

  it('recusa código vazio, curto ou sem chave', () => {
    expect(verificarTotp(RFC, '')).toBe(false);
    expect(verificarTotp(RFC, '12345')).toBe(false);
    expect(verificarTotp('', '123456')).toBe(false);
  });

  it('a chave nova: 32 letras de base32, uma diferente a cada vez', () => {
    const a = gerarSegredoBase32();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(gerarSegredoBase32()).not.toBe(a);
  });

  it('o otpauth:// com o emissor do GoGeM e a conta', () => {
    expect(otpauthUri('ABC', 'dms@gogem.com.br')).toBe(
      'otpauth://totp/GoGeM%20Distribuicao%3Adms%40gogem.com.br?secret=ABC&issuer=GoGeM%20Distribuicao&digits=6&period=30',
    );
  });
});
