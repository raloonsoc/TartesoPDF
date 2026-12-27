import { createCipheriv, createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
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

export type SecurityFamily = 'r2' | 'r3' | 'r4-rc4' | 'r4-aes' | 'r5' | 'r6';

export type SecurityOptions = {
  readonly family: SecurityFamily;
  readonly userPassword?: string;
  readonly ownerPassword?: string;
  readonly encryptMetadata?: boolean;
  readonly streamFilter?: 'StdCF' | 'Identity';
  readonly stringFilter?: 'StdCF' | 'Identity';
  readonly modernHashLength?: 48 | 127;
  readonly withoutId?: boolean;
  readonly corruptPerms?: 'magic' | 'permissions' | 'metadata' | 'upperBits';
};

export type EncryptedStreamFixture = {
  readonly dictionary: string;
  readonly data: Uint8Array;
  readonly plaintext?: boolean;
  readonly cryptFilter?: 'StdCF' | 'Identity';
};

export type EncryptedObjectFixture = string | EncryptedStreamFixture;

export type SecurityFixture = {
  readonly encryptObjectNumber: number;
  readonly encryptDictionary: string;
  readonly trailerEntries: string;
  string(bytes: string | Uint8Array, objectNumber: number, generation?: number): string;
  encryptStream(
    data: Uint8Array,
    objectNumber: number,
    generation?: number,
    filter?: 'StdCF' | 'Identity',
  ): Uint8Array;
};

const DEFAULT_ENCRYPT_OBJECT_NUMBER = 900;

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((length, part) => length + part.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function hashData(algorithm: string, data: Uint8Array | Buffer): Uint8Array {
  return new Uint8Array(createHash(algorithm).update(data).digest());
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const cipher = createCipheriv('rc4', key, null);
  const first = cipher.update(data);
  const second = cipher.final();
  return concat(new Uint8Array(first), new Uint8Array(second));
}

function aesEncrypt(
  algorithm: string,
  key: Uint8Array,
  iv: Uint8Array | null,
  data: Uint8Array,
  padding: boolean,
): Uint8Array {
  const cipher = createCipheriv(algorithm, key, iv);
  if (!padding) cipher.setAutoPadding(false);
  const first = cipher.update(data);
  const second = cipher.final();
  return concat(new Uint8Array(first), new Uint8Array(second));
}

function padPassword(password: string): Uint8Array {
  const bytes = encoder.encode(password);
  const padded = new Uint8Array(32);
  padded.set(bytes.subarray(0, 32));
  if (bytes.length < 32) padded.set(PASSWORD_PADDING.subarray(0, 32 - bytes.length), bytes.length);
  return padded;
}

function passwordBytes(value: number): Uint8Array {
  return Uint8Array.of(
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  );
}

function xorKey(key: Uint8Array, value: number): Uint8Array {
  const result = new Uint8Array(key.length);
  for (let index = 0; index < key.length; index += 1) {
    result[index] = (key[index] ?? 0) ^ value;
  }
  return result;
}

function deriveObjectKey(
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
  const digest = hashData('md5', input);
  return digest.subarray(0, Math.min(fileKey.length + 5, 16));
}

function r6Hash(password: Uint8Array, salt: Uint8Array, userData: Uint8Array): Uint8Array {
  let key = hashData('sha256', concat(password, salt, userData));
  let rounds = 0;
  while (true) {
    const block = concat(password, key, userData);
    const k1 = new Uint8Array(block.length * 64);
    for (let repeat = 0; repeat < 64; repeat += 1) k1.set(block, repeat * block.length);
    const encrypted = aesEncrypt(
      'aes-128-cbc',
      key.subarray(0, 16),
      key.subarray(16, 32),
      k1,
      false,
    );
    let sum = 0;
    for (let index = 0; index < 16; index += 1) sum += encrypted[index] ?? 0;
    const remainder = sum % 3;
    const algorithm = remainder === 0 ? 'sha256' : remainder === 1 ? 'sha384' : 'sha512';
    key = hashData(algorithm, encrypted);
    rounds += 1;
    const last = encrypted[encrypted.length - 1] ?? 0;
    if (rounds >= 64 && last <= rounds - 32) break;
  }
  return key.subarray(0, 32);
}

function fixedBytes(label: string, length: number): Uint8Array {
  const output = new Uint8Array(length);
  let offset = 0;
  let counter = 0;
  while (offset < length) {
    const digest = hashData('sha256', encoder.encode(`${label}:${counter}`));
    const part = digest.subarray(0, Math.min(digest.length, length - offset));
    output.set(part, offset);
    offset += part.length;
    counter += 1;
  }
  return output;
}

function buildClassicSecurity(options: SecurityOptions): SecurityFixture {
  const revision = options.family === 'r2' ? 2 : options.family === 'r3' ? 3 : 4;
  const keyBits = options.family === 'r2' ? 40 : 128;
  const keyBytes = keyBits / 8;
  const encryptMetadata = options.encryptMetadata ?? true;
  const streamFilter = options.streamFilter ?? 'StdCF';
  const stringFilter = options.stringFilter ?? 'StdCF';
  const id = options.withoutId ? new Uint8Array() : fixedBytes('id', 16);
  const id2 = fixedBytes('id2', 16);
  const permissions = -3904;
  const oDigest = padPassword(options.ownerPassword ?? 'owner');
  let ownerHash = hashData('md5', oDigest);
  if (revision >= 3) {
    for (let iteration = 0; iteration < 50; iteration += 1) {
      ownerHash = hashData('md5', ownerHash);
    }
  }
  const ownerKey = ownerHash.subarray(0, keyBytes);
  const userPassword = options.userPassword ?? '';
  const paddedUser = padPassword(userPassword);
  let ownerValue = rc4(ownerKey, paddedUser);
  if (revision >= 3) {
    for (let iteration = 1; iteration < 20; iteration += 1) {
      ownerValue = rc4(xorKey(ownerKey, iteration), ownerValue);
    }
  }

  const fileKeyInput = concat(
    paddedUser,
    ownerValue,
    passwordBytes(permissions),
    id,
    revision >= 4 && !encryptMetadata ? Uint8Array.of(0xff, 0xff, 0xff, 0xff) : new Uint8Array(),
  );
  let fileHash = hashData('md5', fileKeyInput);
  if (revision >= 3) {
    for (let iteration = 0; iteration < 50; iteration += 1) {
      fileHash = hashData('md5', fileHash.subarray(0, keyBytes));
    }
  }
  const fileKey = fileHash.subarray(0, keyBytes);

  let userValue: Uint8Array;
  if (revision === 2) {
    userValue = rc4(fileKey, PASSWORD_PADDING);
  } else {
    let digest = hashData('md5', concat(PASSWORD_PADDING, id));
    for (let iteration = 0; iteration < 20; iteration += 1) {
      digest = rc4(xorKey(fileKey, iteration), digest);
    }
    userValue = concat(digest, new Uint8Array(16));
  }

  let encryptDictionary = `<< /Filter /Standard /V ${revision === 4 ? 4 : revision === 2 ? 1 : 2} /R ${revision} /Length ${keyBits} /O <${hex(ownerValue)}> /U <${hex(userValue)}> /P ${permissions}`;
  if (revision >= 4) {
    const cfm = options.family === 'r4-rc4' ? 'V2' : 'AESV2';
    encryptDictionary += ` /CF << /StdCF << /Type /CryptFilter /CFM /${cfm} /Length 16 /AuthEvent /DocOpen >> >> /StmF /${streamFilter} /StrF /${stringFilter}`;
    encryptDictionary += ` /EncryptMetadata ${encryptMetadata}`;
  }
  encryptDictionary += ' >>';

  const cryptFilterKind = (filter: 'StdCF' | 'Identity'): 'identity' | 'rc4' | 'aes128' => {
    if (filter === 'Identity') return 'identity';
    return options.family === 'r4-aes' ? 'aes128' : 'rc4';
  };

  return makeSecurityFixture({
    encryptDictionary,
    id,
    id2,
    withoutId: options.withoutId ?? false,
    encryptMetadata,
    encryptObjectNumber: DEFAULT_ENCRYPT_OBJECT_NUMBER,
    stringFilter,
    streamFilter,
    cryptFilterKind,
    encryptBytes(kind, data, objectNumber, generation) {
      if (kind === 'identity') return data;
      if (kind === 'rc4') {
        const key = deriveObjectKey(fileKey, objectNumber, generation, false);
        return rc4(key, data);
      }
      const key = deriveObjectKey(fileKey, objectNumber, generation, true);
      const iv = fixedBytes(`iv:${objectNumber}:${generation}:${data.length}`, 16);
      return concat(iv, aesEncrypt('aes-128-cbc', key, iv, data, true));
    },
  });
}

function buildAes256Security(options: SecurityOptions): SecurityFixture {
  const revision = options.family === 'r6' ? 6 : 5;
  const encryptMetadata = options.encryptMetadata ?? true;
  const streamFilter = options.streamFilter ?? 'StdCF';
  const stringFilter = options.stringFilter ?? 'StdCF';
  const fileKey = fixedBytes('filekey-aes256', 32);
  const id = fixedBytes('id', 16);
  const id2 = fixedBytes('id2', 16);
  const permissions = -3904;
  const userPassword = encoder.encode(options.userPassword ?? '');
  const ownerPassword = encoder.encode(options.ownerPassword ?? 'owner');
  const userValidationSalt = fixedBytes('u-val', 8);
  const userKeySalt = fixedBytes('u-key', 8);
  const ownerValidationSalt = fixedBytes('o-val', 8);
  const ownerKeySalt = fixedBytes('o-key', 8);
  const zeroIv = new Uint8Array(16);
  const hashPassword = (password: Uint8Array, salt: Uint8Array, userData: Uint8Array) =>
    revision === 5
      ? hashData('sha256', concat(password, salt, userData))
      : r6Hash(password, salt, userData);
  const empty = new Uint8Array();
  const userHash = hashPassword(userPassword, userValidationSalt, empty);
  const userValue = concat(userHash, userValidationSalt, userKeySalt);
  const userKey = hashPassword(userPassword, userKeySalt, empty);
  const encryptedUserKey = aesEncrypt('aes-256-cbc', userKey, zeroIv, fileKey, false);
  const ownerHash = hashPassword(ownerPassword, ownerValidationSalt, userValue);
  const ownerValue = concat(ownerHash, ownerValidationSalt, ownerKeySalt);
  const ownerKey = hashPassword(ownerPassword, ownerKeySalt, userValue);
  const encryptedOwnerKey = aesEncrypt('aes-256-cbc', ownerKey, zeroIv, fileKey, false);
  const permsPlain = new Uint8Array(16);
  permsPlain.set(passwordBytes(permissions), 0);
  permsPlain.set([0xff, 0xff, 0xff, 0xff], 4);
  permsPlain[8] = encryptMetadata ? 0x54 : 0x46;
  permsPlain.set([0x61, 0x64, 0x62], 9);
  permsPlain.set(fixedBytes('perms', 4), 12);
  if (options.corruptPerms === 'magic') permsPlain.set([0x78, 0x79, 0x7a], 9);
  if (options.corruptPerms === 'permissions') permsPlain.set(passwordBytes(permissions + 4), 0);
  if (options.corruptPerms === 'metadata') permsPlain[8] = encryptMetadata ? 0x46 : 0x54;
  if (options.corruptPerms === 'upperBits') permsPlain.set([0, 0, 0, 0], 4);
  const perms = aesEncrypt('aes-256-ecb', fileKey, null, permsPlain, false);
  const padModern = (value: Uint8Array) =>
    options.modernHashLength === 127 ? concat(value, new Uint8Array(79)) : value;
  const paddedOwnerValue = padModern(ownerValue);
  const paddedUserValue = padModern(userValue);

  const encryptDictionary =
    `<< /Filter /Standard /V 5 /R ${revision} /Length 256 ` +
    `/CF << /StdCF << /Type /CryptFilter /CFM /AESV3 /Length 32 /AuthEvent /DocOpen >> >> ` +
    `/StmF /${streamFilter} /StrF /${stringFilter} ` +
    `/O <${hex(paddedOwnerValue)}> /U <${hex(paddedUserValue)}> /OE <${hex(encryptedOwnerKey)}> ` +
    `/UE <${hex(encryptedUserKey)}> /Perms <${hex(perms)}> /P ${permissions} ` +
    `/EncryptMetadata ${encryptMetadata} >>`;

  const cryptFilterKind = (filter: 'StdCF' | 'Identity'): 'identity' | 'aes256' =>
    filter === 'Identity' ? 'identity' : 'aes256';

  return makeSecurityFixture({
    encryptDictionary,
    id,
    id2,
    withoutId: options.withoutId ?? false,
    encryptMetadata,
    encryptObjectNumber: DEFAULT_ENCRYPT_OBJECT_NUMBER,
    stringFilter,
    streamFilter,
    cryptFilterKind,
    encryptBytes(kind, data, objectNumber, generation) {
      if (kind === 'identity') return data;
      const iv = fixedBytes(`iv:${objectNumber}:${generation}:${data.length}`, 16);
      return concat(iv, aesEncrypt('aes-256-cbc', fileKey, iv, data, true));
    },
  });
}

type EncryptKind = 'identity' | 'rc4' | 'aes128' | 'aes256';

type FixtureInput = {
  readonly encryptDictionary: string;
  readonly id: Uint8Array;
  readonly id2: Uint8Array;
  readonly withoutId: boolean;
  readonly encryptMetadata: boolean;
  readonly encryptObjectNumber: number;
  readonly stringFilter: 'StdCF' | 'Identity';
  readonly streamFilter: 'StdCF' | 'Identity';
  readonly cryptFilterKind: (filter: 'StdCF' | 'Identity') => EncryptKind;
  readonly encryptBytes: (
    kind: EncryptKind,
    data: Uint8Array,
    objectNumber: number,
    generation: number,
  ) => Uint8Array;
};

function makeSecurityFixture(input: FixtureInput): SecurityFixture {
  const encryptWithKind = (
    kind: EncryptKind,
    data: Uint8Array,
    objectNumber: number,
    generation: number,
  ) => input.encryptBytes(kind, data, objectNumber, generation);
  return {
    encryptObjectNumber: input.encryptObjectNumber,
    encryptDictionary: input.encryptDictionary,
    trailerEntries: input.withoutId ? '' : `/ID [<${hex(input.id)}> <${hex(input.id2)}>]`,
    string(bytes, objectNumber, generation = 0) {
      const data = typeof bytes === 'string' ? encoder.encode(bytes) : bytes;
      const kind = input.stringFilter === 'Identity' ? 'identity' : input.cryptFilterKind('StdCF');
      return `<${hex(encryptWithKind(kind, data, objectNumber, generation))}>`;
    },
    encryptStream(data, objectNumber, generation = 0, filter) {
      const selected = filter ?? input.streamFilter;
      const kind = selected === 'Identity' ? 'identity' : input.cryptFilterKind('StdCF');
      return encryptWithKind(kind, data, objectNumber, generation);
    },
  };
}

export function createSecurityFixture(options: SecurityOptions): SecurityFixture {
  return options.family === 'r5' || options.family === 'r6'
    ? buildAes256Security(options)
    : buildClassicSecurity(options);
}

export type BuildEncryptedOptions = {
  readonly directEncryptDictionary?: boolean;
};

export function buildClassicEncryptedPdf(
  security: SecurityFixture,
  objects: ReadonlyMap<number, EncryptedObjectFixture>,
  trailerExtra = '',
  options: BuildEncryptedOptions = {},
): Uint8Array {
  if (!options.directEncryptDictionary && objects.has(security.encryptObjectNumber)) {
    throw new Error('El número de objeto de cifrado colisiona con el contenido de la prueba');
  }
  const fixtures = new Map<number, PdfFixture>();
  for (const [number, object] of objects) {
    if (typeof object === 'string') {
      fixtures.set(number, object);
    } else {
      const data =
        object.plaintext === true
          ? object.data
          : security.encryptStream(object.data, number, 0, object.cryptFilter);
      fixtures.set(number, { dictionary: object.dictionary, data });
    }
  }
  if (!options.directEncryptDictionary) {
    fixtures.set(security.encryptObjectNumber, security.encryptDictionary);
  }
  const encryptEntry = options.directEncryptDictionary
    ? security.encryptDictionary
    : `${security.encryptObjectNumber} 0 R`;
  return buildClassicPdf(
    fixtures,
    `/Root 1 0 R /Encrypt ${encryptEntry} ${security.trailerEntries} ${trailerExtra}`,
  );
}

type CompressedBuilder = {
  readonly chunks: Uint8Array[];
  readonly offsets: Map<number, number>;
  length: number;
};

function append(builder: CompressedBuilder, chunk: string | Uint8Array): void {
  const bytes = typeof chunk === 'string' ? encoder.encode(chunk) : chunk;
  builder.chunks.push(bytes);
  builder.length += bytes.length;
}

function writeObject(
  builder: CompressedBuilder,
  number: number,
  fixture: PdfFixture,
  security?: SecurityFixture,
): void {
  builder.offsets.set(number, builder.length);
  append(builder, `${number} 0 obj\n`);
  if (typeof fixture === 'string') {
    append(builder, fixture);
  } else {
    const data =
      security === undefined ? fixture.data : security.encryptStream(fixture.data, number, 0);
    append(builder, `<< /Length ${data.length} ${fixture.dictionary} >>\nstream\n`);
    append(builder, data);
    append(builder, '\nendstream');
  }
  append(builder, '\nendobj\n');
}

export function buildCompressedEncryptedPdf(
  security: SecurityFixture,
  objects: ReadonlyMap<number, EncryptedObjectFixture>,
  trailerExtra = '',
): Uint8Array {
  if (objects.has(security.encryptObjectNumber)) {
    throw new Error('El número de objeto de cifrado colisiona con el contenido de la prueba');
  }
  const builder: CompressedBuilder = { chunks: [], offsets: new Map(), length: 0 };
  append(builder, '%PDF-1.7\n');
  let highest = Math.max(security.encryptObjectNumber, ...objects.keys());
  const compressed = new Map<number, number>();
  let header = '';
  let body = '';
  let bodyLength = 0;
  for (const [number, object] of objects) {
    if (number > highest) highest = number;
    if (typeof object === 'string') {
      compressed.set(number, compressed.size);
      header += `${number} ${bodyLength} `;
      const item = `${object}\n`;
      body += item;
      bodyLength += encoder.encode(item).length;
    } else {
      writeObject(builder, number, {
        dictionary: object.dictionary,
        data:
          object.plaintext === true
            ? object.data
            : security.encryptStream(object.data, number, 0, object.cryptFilter),
      });
    }
  }
  const streamNumber = highest + 1;
  const deflated = deflateSync(encoder.encode(header + body));
  writeObject(
    builder,
    streamNumber,
    {
      dictionary: `/Type /ObjStm /N ${compressed.size} /First ${encoder.encode(header).length} /Filter /FlateDecode`,
      data: deflated,
    },
    security,
  );
  const xrefNumber = streamNumber + 1;
  writeObject(builder, security.encryptObjectNumber, security.encryptDictionary);
  const xref = builder.length;
  builder.offsets.set(xrefNumber, xref);
  const numbers = [0, ...builder.offsets.keys(), ...compressed.keys()].sort(
    (left, right) => left - right,
  );
  const widths = [1, 4, 2];
  const rowBytes = widths.reduce((total, width) => total + width, 0);
  const rows = new Uint8Array(numbers.length * (rowBytes + 1));
  let previous = new Uint8Array(rowBytes);
  let offset = 0;
  for (const number of numbers) {
    const row = new Uint8Array(rowBytes);
    const view = new DataView(row.buffer);
    const index = compressed.get(number);
    if (index !== undefined) {
      row[0] = 2;
      view.setUint32(1, streamNumber);
      view.setUint16(5, index);
    } else if (number === 0) {
      view.setUint16(5, 65_535);
    } else {
      row[0] = 1;
      view.setUint32(1, builder.offsets.get(number) ?? 0);
    }
    rows[offset++] = 2;
    for (let column = 0; column < rowBytes; column += 1) {
      rows[offset++] = (row[column] ?? 0) - (previous[column] ?? 0);
    }
    previous = row;
  }
  const index = numbers.map((number) => `${number} 1`).join(' ');
  writeObject(builder, xrefNumber, {
    dictionary:
      `/Type /XRef /Size ${xrefNumber + 1} /W [${widths.join(' ')}] /Index [${index}] ` +
      `/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns ${rowBytes} >> ` +
      `/Root 1 0 R /Encrypt ${security.encryptObjectNumber} 0 R ` +
      `${security.trailerEntries} ${trailerExtra}`,
    data: deflateSync(rows),
  });
  append(builder, `startxref\n${xref}\n%%EOF\n`);
  const bytes = new Uint8Array(builder.length);
  let position = 0;
  for (const chunk of builder.chunks) {
    bytes.set(chunk, position);
    position += chunk.length;
  }
  return bytes;
}
