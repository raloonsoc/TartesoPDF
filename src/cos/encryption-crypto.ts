import { createCipheriv, createDecipheriv, createHash, timingSafeEqual } from 'node:crypto';
import { PdfError } from './pdf-error.ts';

const PASSWORD_PADDING = Uint8Array.of(
  0x28,
  0xbf,
  0x4e,
  0x5e,
  0x4e,
  0x75,
  0x8a,
  0x41,
  0x64,
  0x00,
  0x4e,
  0x56,
  0xff,
  0xfa,
  0x01,
  0x08,
  0x2e,
  0x2e,
  0x00,
  0xb6,
  0xd0,
  0x68,
  0x3e,
  0x80,
  0x2f,
  0x0c,
  0xa9,
  0xfe,
  0x64,
  0x53,
  0x69,
  0x7a,
);
export const AES_BLOCK_BYTES = 16;
const MIN_AES_CIPHERTEXT_BYTES = AES_BLOCK_BYTES * 2;
const AES128_KEY_BYTES = 16;
const AES256_KEY_BYTES = 32;
const MAX_R6_ROUNDS = 288;
const EMPTY_BYTES = new Uint8Array();

export type ClassicAuthentication = {
  readonly password: Uint8Array;
  readonly ownerValue: Uint8Array;
  readonly userValue: Uint8Array;
  readonly permissions: number;
  readonly id: Uint8Array;
  readonly revision: number;
  readonly keyBits: number;
  readonly encryptMetadata: boolean;
};

export type ModernAuthentication = {
  readonly password: Uint8Array;
  readonly revision: number;
  readonly userValue: Uint8Array;
  readonly encryptedUserKey: Uint8Array;
};

function concatenate(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((length, part) => length + part.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function hash(algorithm: string, ...parts: readonly Uint8Array[]): Uint8Array {
  const digest = createHash(algorithm);
  for (const part of parts) digest.update(part);
  return new Uint8Array(digest.digest());
}

function paddedPassword(password: Uint8Array): Uint8Array {
  const padded = new Uint8Array(PASSWORD_PADDING.length);
  padded.set(password.subarray(0, PASSWORD_PADDING.length));
  if (password.length < PASSWORD_PADDING.length) {
    padded.set(
      PASSWORD_PADDING.subarray(0, PASSWORD_PADDING.length - password.length),
      password.length,
    );
  }
  return padded;
}

function permissionsBytes(permissions: number): Uint8Array {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setInt32(0, permissions, true);
  return new Uint8Array(buffer);
}

function xorKey(key: Uint8Array, value: number): Uint8Array {
  const result = new Uint8Array(key.length);
  for (let index = 0; index < key.length; index += 1) {
    result[index] = (key[index] ?? 0) ^ value;
  }
  return result;
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export function decryptRc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  try {
    const decipher = createDecipheriv('rc4', key, null);
    const first = decipher.update(data);
    const second = decipher.final();
    return concatenate(new Uint8Array(first), new Uint8Array(second));
  } catch (cause) {
    throw new PdfError('No se pudo descifrar con RC4', undefined, { cause });
  }
}

function aesCipher(algorithm: string, key: Uint8Array, iv: Uint8Array, data: Uint8Array) {
  try {
    const cipher = createCipheriv(algorithm, key, iv);
    cipher.setAutoPadding(false);
    return concatenate(new Uint8Array(cipher.update(data)), new Uint8Array(cipher.final()));
  } catch (cause) {
    throw new PdfError('No se pudo calcular el hash AES de la revisión 6', undefined, { cause });
  }
}

export function decryptAesCbc(key: Uint8Array, data: Uint8Array): Uint8Array {
  const algorithm =
    key.length === AES128_KEY_BYTES
      ? 'aes-128-cbc'
      : key.length === AES256_KEY_BYTES
        ? 'aes-256-cbc'
        : undefined;
  if (algorithm === undefined) {
    throw new PdfError('Longitud de clave AES inválida');
  }
  if (
    data.length < MIN_AES_CIPHERTEXT_BYTES ||
    (data.length - AES_BLOCK_BYTES) % AES_BLOCK_BYTES !== 0
  ) {
    throw new PdfError('Longitud de datos AES cifrados inválida');
  }
  const iv = data.subarray(0, AES_BLOCK_BYTES);
  const ciphertext = data.subarray(AES_BLOCK_BYTES);
  try {
    const decipher = createDecipheriv(algorithm, key, iv);
    return concatenate(
      new Uint8Array(decipher.update(ciphertext)),
      new Uint8Array(decipher.final()),
    );
  } catch (cause) {
    throw new PdfError('No se pudo descifrar con AES', undefined, { cause });
  }
}

function decryptAes256CbcNoPadding(key: Uint8Array, data: Uint8Array): Uint8Array {
  if (key.length !== AES256_KEY_BYTES || data.length !== AES256_KEY_BYTES) {
    throw new PdfError('Longitud inválida en la clave cifrada del documento');
  }
  try {
    const decipher = createDecipheriv('aes-256-cbc', key, new Uint8Array(AES_BLOCK_BYTES));
    decipher.setAutoPadding(false);
    return concatenate(new Uint8Array(decipher.update(data)), new Uint8Array(decipher.final()));
  } catch (cause) {
    throw new PdfError('No se pudo descifrar la clave del documento', undefined, { cause });
  }
}

export function deriveObjectKey(
  fileKey: Uint8Array,
  objectNumber: number,
  generation: number,
  aes: boolean,
): Uint8Array {
  const input = new Uint8Array(fileKey.length + 5 + (aes ? 4 : 0));
  input.set(fileKey);
  let offset = fileKey.length;
  input[offset++] = objectNumber & 0xff;
  input[offset++] = (objectNumber >>> 8) & 0xff;
  input[offset++] = (objectNumber >>> 16) & 0xff;
  input[offset++] = generation & 0xff;
  input[offset++] = (generation >>> 8) & 0xff;
  if (aes) input.set([0x73, 0x41, 0x6c, 0x54], offset);
  const digest = hash('md5', input);
  return digest.subarray(0, Math.min(fileKey.length + 5, AES_BLOCK_BYTES));
}

export function authenticateClassic(input: ClassicAuthentication): Uint8Array | undefined {
  if (input.keyBits % 8 !== 0) return undefined;
  const keyBytes = input.keyBits / 8;
  const padded = paddedPassword(input.password);
  const parts: Uint8Array[] = [
    padded,
    input.ownerValue,
    permissionsBytes(input.permissions),
    input.id,
  ];
  if (input.revision >= 4 && !input.encryptMetadata) {
    parts.push(Uint8Array.of(0xff, 0xff, 0xff, 0xff));
  }
  let digest = hash('md5', ...parts);
  if (input.revision >= 3) {
    for (let iteration = 0; iteration < 50; iteration += 1) {
      digest = hash('md5', digest.subarray(0, keyBytes));
    }
  }
  const fileKey = new Uint8Array(digest.subarray(0, keyBytes));

  if (input.revision === 2) {
    const expected = decryptRc4(fileKey, PASSWORD_PADDING);
    return equalBytes(expected, input.userValue) ? fileKey : undefined;
  }

  let expected = hash('md5', PASSWORD_PADDING, input.id);
  for (let iteration = 0; iteration < 20; iteration += 1) {
    expected = decryptRc4(xorKey(fileKey, iteration), expected);
  }
  return equalBytes(expected, input.userValue.subarray(0, 16)) ? fileKey : undefined;
}

function revision6Hash(password: Uint8Array, salt: Uint8Array, userData: Uint8Array): Uint8Array {
  let key = hash('sha256', password, salt, userData);
  for (let round = 1; round <= MAX_R6_ROUNDS; round += 1) {
    const block = concatenate(password, key, userData);
    const expanded = new Uint8Array(block.length * 64);
    for (let repeat = 0; repeat < 64; repeat += 1) {
      expanded.set(block, repeat * block.length);
    }
    const encrypted = aesCipher(
      'aes-128-cbc',
      key.subarray(0, AES128_KEY_BYTES),
      key.subarray(AES128_KEY_BYTES, AES128_KEY_BYTES * 2),
      expanded,
    );
    let sum = 0;
    for (let index = 0; index < AES_BLOCK_BYTES; index += 1) {
      sum += encrypted[index] ?? 0;
    }
    const remainder = sum % 3;
    const algorithm = remainder === 0 ? 'sha256' : remainder === 1 ? 'sha384' : 'sha512';
    key = hash(algorithm, encrypted);
    if (round >= 64 && (encrypted[encrypted.length - 1] ?? 0) <= round - 32) {
      return new Uint8Array(key.subarray(0, 32));
    }
  }
  throw new PdfError('El hash de la revisión 6 no converge');
}

export function validateModernPermissions(
  fileKey: Uint8Array,
  encryptedPermissions: Uint8Array,
  permissions: number,
  encryptMetadata: boolean,
): boolean {
  if (fileKey.length !== AES256_KEY_BYTES || encryptedPermissions.length !== 16) return false;
  let plaintext: Uint8Array;
  try {
    const decipher = createDecipheriv('aes-256-ecb', fileKey, null);
    decipher.setAutoPadding(false);
    plaintext = concatenate(
      new Uint8Array(decipher.update(encryptedPermissions)),
      new Uint8Array(decipher.final()),
    );
  } catch (cause) {
    throw new PdfError('No se pudo descifrar /Perms del documento cifrado', undefined, {
      cause,
    });
  }
  if (plaintext.length !== 16) return false;
  if (!equalBytes(plaintext.subarray(0, 4), permissionsBytes(permissions))) return false;
  if (
    plaintext[4] !== 0xff ||
    plaintext[5] !== 0xff ||
    plaintext[6] !== 0xff ||
    plaintext[7] !== 0xff
  ) {
    return false;
  }
  if (plaintext[8] !== (encryptMetadata ? 0x54 : 0x46)) return false;
  return plaintext[9] === 0x61 && plaintext[10] === 0x64 && plaintext[11] === 0x62;
}

export function authenticateModern(input: ModernAuthentication): Uint8Array | undefined {
  if (input.userValue.length !== 48 || input.encryptedUserKey.length !== AES256_KEY_BYTES) {
    return undefined;
  }
  const validationSalt = input.userValue.subarray(32, 40);
  const keySalt = input.userValue.subarray(40, 48);
  const validationHash =
    input.revision === 5
      ? hash('sha256', input.password, validationSalt)
      : revision6Hash(input.password, validationSalt, EMPTY_BYTES);
  if (!equalBytes(validationHash, input.userValue.subarray(0, 32))) return undefined;
  const intermediate =
    input.revision === 5
      ? hash('sha256', input.password, keySalt)
      : revision6Hash(input.password, keySalt, EMPTY_BYTES);
  return decryptAes256CbcNoPadding(intermediate, input.encryptedUserKey);
}
