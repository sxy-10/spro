import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto';

const prefix = 'enc:v1:';
const aad = Buffer.from('travel-agent:phone:v1');

export function fieldKey(): Buffer | null {
  const value = process.env.FIELD_ENCRYPTION_KEY?.trim();
  if (!value) return null;
  if (!/^[a-f\d]{64}$/i.test(value)) throw new Error('FIELD_ENCRYPTION_KEY 必须是 64 个十六进制字符');
  return Buffer.from(value, 'hex');
}

export function protectPhone(value: string | null): string | null {
  const key = fieldKey();
  if (value === null || !key) return value;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return prefix + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
}

export function readPhone(value: string | null | undefined): string | null {
  if (value == null || !value.startsWith(prefix)) return value ?? null;
  const key = fieldKey();
  if (!key) throw new Error('缺少字段解密密钥');
  const payload = Buffer.from(value.slice(prefix.length), 'base64');
  if (payload.length < 28) throw new Error('加密字段格式错误');
  const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12));
  decipher.setAAD(aad);
  decipher.setAuthTag(payload.subarray(12, 28));
  return Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8');
}

export function phoneIndex(value: string | null): string | null {
  const key = fieldKey();
  if (!key || value === null) return null;
  return createHmac('sha256', key).update('travel-agent:phone-index:v1\0').update(value).digest('hex');
}

export function privateUsername(username: string, phone: string | null): string {
  return username === phone && fieldKey() ? `user_${randomUUID()}` : username;
}

export function accountPhoneFields(username: string, phone: string | null) {
  const lookup = phoneIndex(phone);
  return { username: privateUsername(username, phone), phone: protectPhone(phone),
    ...(lookup === null ? {} : { phone_lookup: lookup }) };
}

type PhoneColumn = 'phone' | 'u.phone' | 'o.contact_phone';

export function matchPhone(column: PhoneColumn, value: string, partial = false) {
  const index = phoneIndex(value);
  // The plaintext arm remains available during a gradual rollout and for historical rows.
  const plain = partial ? `${column} LIKE ?` : `${column}=?`;
  const unencrypted = partial ? `%${value}%` : value;
  if (index === null) return { sql: plain, params: [unencrypted] };
  return {
    sql: `(${column}_lookup=? OR (${column}_lookup IS NULL AND ${plain}))`,
    params: [index, unencrypted]
  };
}
