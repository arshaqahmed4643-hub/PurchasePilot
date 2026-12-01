import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import QRCode from 'qrcode';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(bytes) {
  let bits = 0;
  let value = 0;
  let encoded = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      encoded += alphabet[(value >>> bits) & 31];
    }
  }
  if (bits) encoded += alphabet[(value << (5 - bits)) & 31];
  return encoded;
}

export async function authenticatorSetup(account, secret) {
  const key = base32(secret);
  const label = encodeURIComponent('PurchasePilot:' + account.username);
  const uri = 'otpauth://totp/' + label + '?secret=' + key + '&issuer=PurchasePilot&digits=6&period=30';
  return { key, qr: await QRCode.toDataURL(uri, { width: 220 }) };
}

function codeAtStep(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac('sha1', secret).update(counter).digest();
  const offset = hash[hash.length - 1] & 15;
  const truncated = hash.readUInt32BE(offset) & 0x7fffffff;
  return String(truncated % 1000000).padStart(6, '0');
}

export function matchingStep(secret, code, now = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code.trim())) return;
  const input = Buffer.from(code.trim());
  const current = Math.floor(now / 30000);
  for (const step of [current + 1, current, current - 1]) {
    if (step >= 0 && timingSafeEqual(input, Buffer.from(codeAtStep(secret, step)))) return step;
  }
}

export function encryptSecret(secret, key, accountId) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(accountId)));
  const encrypted = Buffer.concat([cipher.update(secret), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

export function decryptSecret(encrypted, key, accountId) {
  const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12));
  decipher.setAAD(Buffer.from(String(accountId)));
  decipher.setAuthTag(encrypted.subarray(12, 28));
  return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]);
}

export function recoveryDigest(code) {
  const normalized = code?.trim().toLowerCase().replaceAll('-', '');
  if (/^[a-f\d]{20}$/.test(normalized || '')) {
    return createHash('sha256').update(normalized).digest('hex');
  }
}

export function recoveryCodes() {
  return Array.from({ length: 8 }, () => randomBytes(10).toString('hex').match(/.{5}/g).join('-'));
}
