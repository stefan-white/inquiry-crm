import { randomBytes, createCipheriv, createDecipheriv } from "crypto";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;
const ENCRYPTED_PREFIX = "enc:v1:";
const MIN_ENCRYPTED_BYTES = IV_LENGTH + AUTH_TAG_LENGTH + 1;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

function getKey(): Buffer {
  const hex = process.env.MAIL_ENCRYPTION_KEY;
  if (!hex || hex.length !== 64) {
    throw new Error("MAIL_ENCRYPTION_KEY 环境变量未配置或长度不正确（需要64位hex）");
  }
  return Buffer.from(hex, "hex");
}

export function encrypt(plaintext: string): string {
  const key = getKey();
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}${Buffer.concat([iv, authTag, encrypted]).toString("base64")}`;
}

function decryptCiphertext(ciphertext: string): string {
  const key = getKey();
  const buf = Buffer.from(ciphertext, "base64");
  if (buf.length < MIN_ENCRYPTED_BYTES) {
    throw new Error("Ciphertext too short");
  }
  const iv = buf.subarray(0, IV_LENGTH);
  const authTag = buf.subarray(IV_LENGTH, IV_LENGTH + AUTH_TAG_LENGTH);
  const encrypted = buf.subarray(IV_LENGTH + AUTH_TAG_LENGTH);
  const decipher = createDecipheriv(ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(authTag);
  return decipher.update(encrypted) + decipher.final("utf8");
}

function isLikelyLegacyCiphertext(value: string) {
  if (value.length < 44 || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    return false;
  }

  try {
    return Buffer.from(value, "base64").length >= MIN_ENCRYPTED_BYTES;
  } catch {
    return false;
  }
}

function toDecryptError() {
  return new Error("邮箱密码无法解密，请重新填写邮箱密码后重试");
}

export function decryptWithMetadata(ciphertext: string) {
  if (ciphertext.startsWith(ENCRYPTED_PREFIX)) {
    try {
      return {
        plaintext: decryptCiphertext(ciphertext.slice(ENCRYPTED_PREFIX.length)),
        shouldReencrypt: false,
      };
    } catch {
      throw toDecryptError();
    }
  }

  if (isLikelyLegacyCiphertext(ciphertext)) {
    try {
      return {
        plaintext: decryptCiphertext(ciphertext),
        shouldReencrypt: false,
      };
    } catch {
      throw toDecryptError();
    }
  }

  return {
    plaintext: ciphertext,
    shouldReencrypt: true,
  };
}

export function decrypt(ciphertext: string): string {
  return decryptWithMetadata(ciphertext).plaintext;
}
