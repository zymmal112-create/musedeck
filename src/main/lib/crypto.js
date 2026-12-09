'use strict';

const crypto = require('node:crypto');

const MAGIC = Buffer.from('MUSEDECK1', 'ascii');
const SALT_LEN = 16;
const IV_LEN = 12;
const TAG_LEN = 16;
const KEY_LEN = 32;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 1024;
const SCRYPT_OPTS = { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 };

function assertPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) {
    throw new Error(`密码至少需要 ${MIN_PASSWORD} 个字符`);
  }
  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD * 4) {
    throw new Error('密码过长');
  }
}

function deriveKey(password, salt) {
  return crypto.scryptSync(Buffer.from(password, 'utf8'), salt, KEY_LEN, SCRYPT_OPTS);
}

/**
 * AES-256-GCM encrypted container:
 * MAGIC(9) | salt(16) | iv(12) | tag(16) | ciphertext
 */
function encryptBuffer(data, password) {
  assertPassword(password);
  const plain = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveKey(password, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, salt, iv, tag, body]);
}

function decryptBuffer(file, password) {
  assertPassword(password);
  const buf = Buffer.isBuffer(file) ? file : Buffer.from(file);
  const header = MAGIC.length + SALT_LEN + IV_LEN + TAG_LEN;
  if (buf.length < header + 1) throw new Error('备份文件无效或已损坏');
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('不是 MuseDeck 备份文件');

  let offset = MAGIC.length;
  const salt = buf.subarray(offset, offset + SALT_LEN);
  offset += SALT_LEN;
  const iv = buf.subarray(offset, offset + IV_LEN);
  offset += IV_LEN;
  const tag = buf.subarray(offset, offset + TAG_LEN);
  offset += TAG_LEN;
  const body = buf.subarray(offset);

  const key = deriveKey(password, salt);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]);
  } catch {
    throw new Error('密码错误或备份文件已损坏');
  }
}

function encryptJson(value, password) {
  return encryptBuffer(Buffer.from(JSON.stringify(value), 'utf8'), password);
}

function decryptJson(file, password) {
  return JSON.parse(decryptBuffer(file, password).toString('utf8'));
}

function sha256(file) {
  return crypto.createHash('sha256').update(file).digest('hex');
}

module.exports = {
  MAGIC,
  MIN_PASSWORD,
  assertPassword,
  encryptBuffer,
  decryptBuffer,
  encryptJson,
  decryptJson,
  sha256,
};
