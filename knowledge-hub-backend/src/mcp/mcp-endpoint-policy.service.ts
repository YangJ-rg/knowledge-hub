import { BadRequestException, Injectable } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ConfigService } from '@nestjs/config';

/** Prevent MCP endpoints from becoming an unrestricted server-side request primitive. */
@Injectable()
export class McpEndpointPolicyService {
  private readonly allowlist: Set<string>;

  constructor(config: ConfigService) {
    this.allowlist = new Set(
      config.get<string[]>('mcp.endpointHostAllowlist') ?? [],
    );
  }

  async assertAllowed(endpoint: string) {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new BadRequestException('MCP Endpoint 格式无效');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new BadRequestException('MCP Endpoint 只允许 HTTP 或 HTTPS');
    }
    if (url.username || url.password)
      throw new BadRequestException('MCP Endpoint 不允许在 URL 中携带凭据');

    const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (this.allowlist.has(hostname)) return;
    if (hostname === 'localhost' || hostname.endsWith('.localhost'))
      throw new BadRequestException('MCP Endpoint 不允许访问本机地址');

    let addresses: string[];
    try {
      addresses = isIP(hostname)
        ? [hostname]
        : (await lookup(hostname, { all: true, verbatim: true })).map(
            (item) => item.address,
          );
    } catch {
      throw new BadRequestException('MCP Endpoint 域名无法解析');
    }
    if (
      !addresses.length ||
      addresses.some((address) => this.isPrivate(address))
    )
      throw new BadRequestException(
        'MCP Endpoint 不允许访问内网、回环或链路本地地址',
      );
  }

  private isPrivate(address: string) {
    const normalized = address.toLowerCase();
    if (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fe80:')
    )
      return true;
    if (
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('::ffff:')
    ) {
      const mapped = normalized.replace(/^::ffff:/, '');
      return isIP(mapped) === 0 || this.isPrivate(mapped);
    }
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((value) => !Number.isInteger(value)))
      return false;
    const [a, b] = parts;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
}
