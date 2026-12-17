import { createHmac, randomBytes } from 'node:crypto';

// TOTP (RFC 6238) na mão, sem dependência externa — o mesmo do console do Regem. Usado pelo segundo
// fator OBRIGATÓRIO do Console da Distribuição (AG0, A22): HMAC-SHA1, passo de 30 s, 6 dígitos,
// janela de ±1 passo (tolera o relógio do celular um pouco fora).

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Uma chave aleatória em base32 (20 bytes → 32 letras), para o app autenticador. */
export function gerarSegredoBase32(): string {
  const buf = randomBytes(20);
  let bits = '';
  for (const b of buf) bits += b.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i + 5 <= bits.length; i += 5)
    out += B32[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function base32Decode(s: string): Buffer {
  const limpo = s
    .replace(/=+$/, '')
    .toUpperCase()
    .replace(/[^A-Z2-7]/g, '');
  let bits = '';
  for (const ch of limpo) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8)
    bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** O código de um passo (HOTP, RFC 4226). */
export function codigoDoPasso(secret: Buffer, passo: number): string {
  const buf = Buffer.alloc(8);
  // O passo em 64 bits big-endian (o topo cabe em 32 bits no horizonte útil).
  buf.writeUInt32BE(Math.floor(passo / 2 ** 32), 0);
  buf.writeUInt32BE(passo >>> 0, 4);
  const h = createHmac('sha1', secret).update(buf).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin =
    ((h[off] & 0x7f) << 24) |
    (h[off + 1] << 16) |
    (h[off + 2] << 8) |
    h[off + 3];
  return (bin % 1_000_000).toString().padStart(6, '0');
}

/** O código que o app mostra agora (usado nos testes). */
export function codigoAgora(segredoBase32: string, agora = Date.now()): string {
  return codigoDoPasso(
    base32Decode(segredoBase32),
    Math.floor(agora / 1000 / 30),
  );
}

/** Confere o código com janela de ±1 passo (contra o relógio fora). */
export function verificarTotp(
  segredoBase32: string,
  codigo: string,
  agora = Date.now(),
): boolean {
  const cod = String(codigo ?? '').replace(/\D/g, '');
  if (cod.length !== 6 || !segredoBase32) return false;
  const secret = base32Decode(segredoBase32);
  const passo = Math.floor(agora / 1000 / 30);
  for (let w = -1; w <= 1; w++) {
    if (codigoDoPasso(secret, passo + w) === cod) return true;
  }
  return false;
}

/** O endereço `otpauth://` que o app autenticador lê (Google Authenticator, Microsoft Authenticator, Authy…). */
export function otpauthUri(
  segredoBase32: string,
  conta: string,
  emissor = 'GoGeM Distribuicao',
): string {
  const label = encodeURIComponent(`${emissor}:${conta}`);
  const params = `secret=${segredoBase32}&issuer=${encodeURIComponent(emissor)}&digits=6&period=30`;
  return `otpauth://totp/${label}?${params}`;
}
