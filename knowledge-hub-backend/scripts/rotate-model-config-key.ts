import 'reflect-metadata';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'crypto';
import dataSource from '../src/config/typeorm-data-source';

function key(value: string | undefined, name: string) {
  const normalized = value?.trim() ?? '';
  if (normalized.length < 32)
    throw new Error(`${name} must be at least 32 characters`);
  return createHash('sha256').update(normalized).digest();
}

function decrypt(value: string, encryptionKey: Buffer) {
  const [iv, tag, data] = value.split('.');
  if (!iv || !tag || !data) throw new Error('invalid encrypted model key');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    encryptionKey,
    Buffer.from(iv, 'base64'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(data, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function encrypt(value: string, encryptionKey: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv);
  const encrypted = Buffer.concat([
    cipher.update(value, 'utf8'),
    cipher.final(),
  ]);
  return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`;
}

async function main() {
  const oldKey = key(process.env.JWT_SECRET, 'JWT_SECRET');
  const newKey = key(
    process.env.MODEL_CONFIG_ENCRYPTION_KEY,
    'MODEL_CONFIG_ENCRYPTION_KEY',
  );
  await dataSource.initialize();
  try {
    const rows = (await dataSource.query(
      'SELECT purpose, api_key_cipher FROM kh_model_config WHERE api_key_cipher IS NOT NULL',
    )) as Array<{ purpose: string; api_key_cipher: string }>;
    await dataSource.transaction(async (manager) => {
      for (const row of rows) {
        const plaintext = decrypt(row.api_key_cipher, oldKey);
        await manager.query(
          'UPDATE kh_model_config SET api_key_cipher = $1, updated_at = NOW() WHERE purpose = $2',
          [encrypt(plaintext, newKey), row.purpose],
        );
      }
    });
    console.log(
      `Model configuration key rotation completed: ${rows.length} row(s).`,
    );
  } finally {
    await dataSource.destroy();
  }
}

void main().catch((error: unknown) => {
  console.error(
    `Model configuration key rotation failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
