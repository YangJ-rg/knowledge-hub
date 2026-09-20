import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

@Injectable()
export class McpSecretService {
  private readonly key: Buffer | null;

  constructor(config: ConfigService) {
    const secret = config.get<string>('MODEL_CONFIG_ENCRYPTION_KEY')?.trim();
    this.key = secret ? createHash('sha256').update(secret).digest() : null;
  }

  encrypt(value: string) {
    const key = this.requireKey();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([
      cipher.update(value, 'utf8'),
      cipher.final(),
    ]);
    return `${iv.toString('base64')}.${cipher.getAuthTag().toString('base64')}.${encrypted.toString('base64')}`;
  }

  decrypt(value: string) {
    const key = this.requireKey();
    const [iv, tag, data] = value.split('.');
    if (!iv || !tag || !data) throw new Error('MCP 密钥密文格式无效');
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

  private requireKey() {
    if (!this.key)
      throw new Error('MCP 密钥加密未配置 MODEL_CONFIG_ENCRYPTION_KEY');
    return this.key;
  }
}
