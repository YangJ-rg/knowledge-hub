import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { InjectEntityManager } from '@nestjs/typeorm';
import { EntityManager } from 'typeorm';

export type ModelPurpose =
  'answer' | 'embedding' | 'graph' | 'ocr' | 'rerank' | 'code';
const MODEL_PURPOSES: readonly ModelPurpose[] = [
  'answer',
  'embedding',
  'graph',
  'ocr',
  'rerank',
  'code',
];

@Injectable()
export class ModelConfigService {
  private readonly key: Buffer | null;
  constructor(
    @InjectEntityManager() private readonly em: EntityManager,
    config: ConfigService,
  ) {
    const secret =
      config.get<string>('MODEL_CONFIG_ENCRYPTION_KEY')?.trim() || '';
    this.key = secret ? createHash('sha256').update(secret).digest() : null;
  }
  async list() {
    const rows = await this.em.query(
      `SELECT purpose, provider, base_url, model, enabled, updated_at, api_key_cipher FROM kh_model_config ORDER BY purpose`,
    );
    return rows.map((row: any) => ({
      purpose: row.purpose,
      provider: row.provider,
      baseUrl: row.base_url,
      model: row.model,
      enabled: row.enabled,
      updatedAt: row.updated_at,
      apiKeyConfigured: Boolean(row.api_key_cipher),
    }));
  }
  async save(
    purpose: ModelPurpose,
    input: {
      provider?: string;
      apiKey?: string;
      baseUrl?: string;
      model?: string;
      enabled?: boolean;
    },
  ) {
    if (!MODEL_PURPOSES.includes(purpose) || !input.model?.trim()) {
      throw new BadRequestException('不支持的模型用途或模型名称为空');
    }
    const encrypted = input.apiKey?.trim()
      ? this.encrypt(input.apiKey.trim())
      : null;
    await this.em.query(
      `
      INSERT INTO kh_model_config(purpose, provider, api_key_cipher, base_url, model, enabled, updated_at)
      VALUES (
        $1::varchar, $2::varchar,
        COALESCE($3::text, (SELECT api_key_cipher FROM kh_model_config WHERE purpose = $1::varchar)),
        $4::text, $5::varchar, $6::boolean, NOW()
      )
      ON CONFLICT (purpose) DO UPDATE SET provider=EXCLUDED.provider, api_key_cipher=EXCLUDED.api_key_cipher, base_url=EXCLUDED.base_url, model=EXCLUDED.model, enabled=EXCLUDED.enabled, updated_at=NOW()
    `,
      [
        purpose,
        input.provider || 'openai-compatible',
        encrypted,
        input.baseUrl || null,
        input.model,
        input.enabled !== false,
      ],
    );
    return { success: true };
  }
  async getRuntime(purpose: ModelPurpose) {
    const rows = await this.em.query(
      `SELECT provider, api_key_cipher, base_url, model, enabled FROM kh_model_config WHERE purpose=$1 LIMIT 1`,
      [purpose],
    );
    const row = rows[0];
    return row
      ? {
          provider: row.provider,
          apiKey: row.api_key_cipher ? this.decrypt(row.api_key_cipher) : '',
          baseUrl: row.base_url || undefined,
          model: row.model,
          enabled: row.enabled,
        }
      : null;
  }
  private encrypt(value: string) {
    const key = this.requireEncryptionKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);
    return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`;
  }

  private decrypt(value: string) {
    const key = this.requireEncryptionKey();
    const [iv, tag, data] = value.split('.');
    if (!iv || !tag || !data) {
      throw new ServiceUnavailableException('模型密钥密文格式无效');
    }
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(data, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  }

  private requireEncryptionKey() {
    if (!this.key) {
      throw new ServiceUnavailableException(
        '模型密钥加密未配置，请设置 MODEL_CONFIG_ENCRYPTION_KEY（至少 32 位）',
      );
    }
    return this.key;
  }
}
