import {
  decryptSecret,
  encryptSecret,
  fingerprintApiKey,
  maskApiKey,
} from './crypto.util.js';

describe('crypto.util (AES-256-GCM Vault)', () => {
  const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('encrypts with random IV and decrypts cleanly', () => {
    const secret = 'binance_live_trade_only_secret_xyz987';
    const c1 = encryptSecret(secret, key);
    const c2 = encryptSecret(secret, key);

    expect(c1).not.toBe(c2);
    expect(decryptSecret(c1, key)).toBe(secret);
    expect(decryptSecret(c2, key)).toBe(secret);
  });

  it('rejects tampered ciphertext via GCM authentication tag', () => {
    const encrypted = encryptSecret('super-secret', key);
    const [iv, tag, body] = encrypted.split(':');
    const tampered = `${iv}:${tag}:${body.slice(0, -2)}AA`;
    expect(() => decryptSecret(tampered, key)).toThrow();
  });

  it('masks API keys and produces deterministic fingerprints', () => {
    expect(maskApiKey('ABCDEFGHIJKLMNOP')).toBe('ABCD...MNOP');
    expect(fingerprintApiKey('binance', 'KEY123')).toBe(fingerprintApiKey('BINANCE', 'KEY123'));
  });
});
