import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { ForbiddenException } from '@nestjs/common';
import type { McpToolDefinition } from './mcp.types';
import type { AgentSecurityService } from '../security/agent-security.service';

import type { McpServiceEntity } from './entities/mcp-service.entity';

export function appOrigin(row: McpServiceEntity) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        row.transport,
        row.endpoint,
        row.command,
        row.args,
        row.cwd,
      ]),
    )
    .digest('hex');
}

export const appCapabilities = {
  extensions: {
    'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] },
  },
};
export interface AppCard {
  serviceId: string;
  toolName: string;
  ticket: string;
}
type Meta = { ui?: { resourceUri?: string }; 'ui/resourceUri'?: string };
type ToolOutput = {
  _meta?: Meta;
  content?: unknown[];
  structuredContent?: unknown;
  isError?: boolean;
};
function resource(meta?: Meta) {
  return meta?.ui?.resourceUri ?? meta?.['ui/resourceUri'];
}

// Only the server can mint an app reference. Bind it to the caller, service and tool.
export class AppTickets {
  private readonly key: Buffer;
  constructor(secret?: string) {
    this.key = createHash('sha256')
      .update('knowledge-hub/mcp-app/v1')
      .update(secret || randomBytes(32))
      .digest();
  }
  issue(
    user: string,
    tool: McpToolDefinition,
    args: object,
    output: unknown,
    security: AgentSecurityService,
  ): AppCard | undefined {
    const result = output as ToolOutput;
    const uri = resource(result?._meta) ?? resource(tool._meta);
    if (
      !user ||
      !tool.serviceId ||
      !tool.name ||
      !result ||
      result.isError ||
      typeof uri !== 'string' ||
      !/^ui:\/\/[^\s]{1,1024}$/.test(uri)
    )
      return;
    const payload = {
      origin: tool.appOrigin,
      uri,
      input: args,
      result: {
        content: Array.isArray(result.content)
          ? result.content.filter(
              (item) => (item as { type?: string })?.type === 'text',
            )
          : [],
        structuredContent: result.structuredContent,
        _meta: result._meta,
      },
    };
    const json = JSON.stringify(payload, (key, value) =>
      /^(?:authorization|cookie|api[_-]?key|password|secret|access[_-]?token|refresh[_-]?token|token)$/i.test(
        key,
      )
        ? '[REDACTED]'
        : value,
    );
    if (Buffer.byteLength(json) > 48000 || security.containsSensitiveData(json))
      return;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(
      Buffer.from(JSON.stringify([user, tool.serviceId, tool.name])),
    );
    const data = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
    return {
      serviceId: tool.serviceId,
      toolName: tool.name,
      ticket: Buffer.concat([iv, cipher.getAuthTag(), data]).toString(
        'base64url',
      ),
    };
  }
  open(user: string, card: AppCard) {
    try {
      if (
        !user ||
        typeof card.ticket !== 'string' ||
        card.ticket.length > 65000
      )
        throw Error();
      const bytes = Buffer.from(card.ticket, 'base64url');
      const cipher = createDecipheriv(
        'aes-256-gcm',
        this.key,
        bytes.subarray(0, 12),
      );
      cipher.setAuthTag(bytes.subarray(12, 28));
      cipher.setAAD(
        Buffer.from(JSON.stringify([user, card.serviceId, card.toolName])),
      );
      return JSON.parse(
        Buffer.concat([
          cipher.update(bytes.subarray(28)),
          cipher.final(),
        ]).toString(),
      ) as { origin: string; uri: string; input: object; result: ToolOutput };
    } catch {
      throw new ForbiddenException('卡片凭据无效或已失效，请重新发起查询');
    }
  }
}

// MCP reserves _meta for the host and UI. Keep it out of prompts and text previews.
export function modelToolOutput(value: unknown) {
  if (!value || typeof value !== 'object' || !('_meta' in value)) return value;
  const { _meta: _private, ...visible } = value;
  return visible;
}
