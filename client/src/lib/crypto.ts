// End-to-end encryption for VYRO.
// Primitives come from libsodium (reviewed, standard implementations):
//   - X25519 + XSalsa20-Poly1305 "crypto_box" for 1:1 messages and key envelopes
//   - X25519 sealed boxes ("crypto_box_seal") for group keys
//   - XSalsa20-Poly1305 "crypto_secretbox" for group messages and file contents
//   - Argon2id ("crypto_pwhash") to derive key-encryption keys from the password / recovery code
// The server stores only ciphertext and public keys. See SECURITY.md for the threat model.
import sodium from 'libsodium-wrappers-sumo';

export interface KeyPair {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
}

export interface WrappedKey {
  encPrivateKey: string;
  nonce: string;
  kdfSalt: string;
}

export interface RecoveryBundle extends WrappedKey {
  code: string;
  codeHash: string;
}

const B64 = () => sodium.base64_variants.ORIGINAL;
export const b64 = (bytes: Uint8Array): string => sodium.to_base64(bytes, B64());
export const unb64 = (s: string): Uint8Array => sodium.from_base64(s, B64());
const hex = (bytes: Uint8Array): string => sodium.to_hex(bytes);
const unhex = (s: string): Uint8Array => sodium.from_hex(s);
const random = (n: number): Uint8Array => sodium.randombytes_buf(n);
const enc = new TextEncoder();
const dec = new TextDecoder();

let initialised = false;
export async function initCrypto(): Promise<void> {
  if (initialised) return;
  await sodium.ready;
  initialised = true;
}

export function generateIdentity(): KeyPair {
  const kp = sodium.crypto_box_keypair();
  return { publicKey: kp.publicKey, privateKey: kp.privateKey };
}

export function generatePublicKeyB64(): string {
  return b64(generateIdentity().publicKey);
}

/* ---------------- key wrapping (password / recovery code) ---------------- */
function deriveKek(secret: string, saltHex: string): Uint8Array {
  return sodium.crypto_pwhash(
    32, secret, unhex(saltHex),
    sodium.crypto_pwhash_OPSLIMIT_INTERACTIVE, sodium.crypto_pwhash_MEMLIMIT_INTERACTIVE, sodium.crypto_pwhash_ALG_ARGON2ID13,
  );
}
export function wrapPrivateKey(privateKey: Uint8Array, secret: string): WrappedKey {
  const kdfSalt = hex(random(16));
  const kek = deriveKek(secret, kdfSalt);
  const nonce = random(24);
  const encPrivateKey = sodium.crypto_secretbox_easy(privateKey, nonce, kek);
  sodium.memzero(kek);
  return { encPrivateKey: b64(encPrivateKey), nonce: b64(nonce), kdfSalt };
}
export function unwrapPrivateKey(wrapped: { encPrivateKey: string; nonce: string; kdfSalt: string }, secret: string): Uint8Array {
  const kek = deriveKek(secret, wrapped.kdfSalt);
  try {
    const pk = sodium.crypto_secretbox_open_easy(unb64(wrapped.encPrivateKey), unb64(wrapped.nonce), kek);
    if (!pk) throw new Error('bad key');
    return pk;
  } catch {
    throw new Error('WRONG_SECRET');
  } finally {
    sodium.memzero(kek);
  }
}

/* ---------------- recovery codes ---------------- */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function normalizeRecoveryCode(input: string): string {
  return String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^VYRO/, '');
}
export function codeHashOf(code: string): string {
  return b64(sodium.crypto_hash_sha256(enc.encode(normalizeRecoveryCode(code))));
}
export function newRecoveryCode(): string {
  const bytes = random(20);
  let s = '';
  for (let i = 0; i < 20; i++) s += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return 'VYRO-' + s.match(/.{1,5}/g)!.join('-');
}
export function createRecoveryBundle(privateKey: Uint8Array): RecoveryBundle {
  const code = newRecoveryCode();
  const wrapped = wrapPrivateKey(privateKey, normalizeRecoveryCode(code));
  return { ...wrapped, code, codeHash: codeHashOf(code) };
}
export function recoverPrivateKey(wrappedKey: string, nonce: string, salt: string, code: string): Uint8Array {
  return unwrapPrivateKey({ encPrivateKey: wrappedKey, nonce, kdfSalt: salt }, normalizeRecoveryCode(code));
}

/* ---------------- message encryption ---------------- */
export interface DirectCipher {
  cipher: string;
  nonce: string;
  selfCipher: string;
  selfNonce: string;
}
export function encryptDirect(plaintext: string, me: KeyPair, theirPublicKey: string): DirectCipher {
  const msg = enc.encode(plaintext);
  const theirPk = unb64(theirPublicKey);
  const n1 = random(24);
  const c1 = sodium.crypto_box_easy(msg, n1, theirPk, me.privateKey);
  const n2 = random(24);
  const c2 = sodium.crypto_box_easy(msg, n2, me.publicKey, me.privateKey);
  return { cipher: b64(c1), nonce: b64(n1), selfCipher: b64(c2), selfNonce: b64(n2) };
}
/** Decrypt a 1:1 or self-copy ciphertext. Returns null if the key is missing or wrong. */
export function decryptBox(cipher: string | null, nonce: string | null, me: KeyPair, theirPublicKey: string, useSelfCopy: boolean): string | null {
  if (!cipher || !nonce) return null;
  try {
    const opened = useSelfCopy
      ? sodium.crypto_box_open_easy(unb64(cipher), unb64(nonce), me.publicKey, me.privateKey)
      : sodium.crypto_box_open_easy(unb64(cipher), unb64(nonce), unb64(theirPublicKey), me.privateKey);
    return opened ? dec.decode(opened) : null;
  } catch {
    return null;
  }
}

export function encryptGroup(plaintext: string, memberKeys: { userId: string; publicKey: string }[]): { cipher: string; nonce: string; envelopes: { userId: string; key: string }[] } {
  const key = random(32);
  const nonce = random(24);
  const cipher = sodium.crypto_secretbox_easy(enc.encode(plaintext), nonce, key);
  const envelopes = memberKeys.map((m) => ({ userId: m.userId, key: b64(sodium.crypto_box_seal(key, unb64(m.publicKey))) }));
  sodium.memzero(key);
  return { cipher: b64(cipher), nonce: b64(nonce), envelopes };
}
export function decryptGroup(cipher: string | null, nonce: string | null, envelopes: { userId: string; key: string }[] | null, me: KeyPair, myUserId: string): string | null {
  if (!cipher || !nonce || !envelopes) return null;
  try {
    const mine = envelopes.find((e) => e.userId === myUserId);
    if (!mine) return null;
    const key = sodium.crypto_box_seal_open(unb64(mine.key), me.publicKey, me.privateKey);
    if (!key) return null;
    const opened = sodium.crypto_secretbox_open_easy(unb64(cipher), unb64(nonce), key);
    return opened ? dec.decode(opened) : null;
  } catch {
    return null;
  }
}

/* ---------------- file encryption ---------------- */
export function encryptBytes(bytes: Uint8Array): { data: Uint8Array; key: string; nonce: string } {
  const key = random(32);
  const nonce = random(24);
  const data = sodium.crypto_secretbox_easy(bytes, nonce, key);
  return { data, key: b64(key), nonce: b64(nonce) };
}
export function decryptBytes(data: Uint8Array, keyB64: string, nonceB64: string): Uint8Array {
  try {
    const out = sodium.crypto_secretbox_open_easy(data, unb64(nonceB64), unb64(keyB64));
    if (!out) throw new Error('decrypt failed');
    return out;
  } catch {
    throw new Error('DECRYPT_FAILED');
  }
}
