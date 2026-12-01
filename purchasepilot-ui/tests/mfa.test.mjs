import assert from 'node:assert/strict';
import test from 'node:test';
import { base32, decryptSecret, encryptSecret, matchingStep, recoveryCodes, recoveryDigest } from '../mfa.mjs';

test('accepts the six-digit form of the RFC 6238 SHA-1 vector', () => {
  const secret = Buffer.from('12345678901234567890');
  assert.equal(base32(secret), 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(matchingStep(secret, '287082', 59000), 1);
  assert.equal(matchingStep(secret, '287082', 120000), undefined);
  assert.equal(matchingStep(secret, '82', 59000), undefined);
});

test('encrypts the authenticator seed and binds it to its account', () => {
  const secret = Buffer.alloc(20, 1);
  const key = Buffer.alloc(32, 2);
  const encrypted = encryptSecret(secret, key, 1);
  assert.deepEqual(decryptSecret(encrypted, key, 1), secret);
  assert.throws(() => decryptSecret(encrypted, key, 2));
  assert.throws(() => decryptSecret(encrypted, Buffer.alloc(32, 3), 1));
});

test('generates recovery codes with normalized digests', () => {
  const codes = recoveryCodes();
  assert.equal(new Set(codes.map(recoveryDigest)).size, 8);
  assert.equal(recoveryDigest(codes[0]), recoveryDigest(codes[0].toUpperCase().replaceAll('-', '')));
  assert.equal(recoveryDigest('000000'), undefined);
});
