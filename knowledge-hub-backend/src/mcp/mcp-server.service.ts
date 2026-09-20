import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { HybridRetrieverService } from '../retrieval/hybrid-retriever.service';
import { GraphRetrieverService } from '../retrieval/graph-retriever.service';
import { MemoryService } from '../memory/memory.service';
import { AuthorizationService } from '../rbac/authorization.service';
import { McpConfig } from '../config/mcp.config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { McpAuditLogEntity } from './entities/mcp-audit-log.entity';
import { createHash, randomUUID } from 'node:crypto';
import { AuthService } from '../auth/auth.service';

@Injectable()
export class McpServerService {
  private readonly logger = new Logger(McpServerService.name);

  constructor(
    private readonly hybrid: HybridRetrieverService,
    private readonly graph: GraphRetrieverService,
    private readonly memory: MemoryService,
    private readonly authorization: AuthorizationService,
    private readonly auth: AuthService,
    @InjectRepository(McpAuditLogEntity)
    private readonly audit: Repository<McpAuditLogEntity>,
  ) {}

  async handle(
    request: Request,
    response: Response,
    body: unknown,
    config: McpConfig,
  ) {
    this.assertOrigin(request);
    const userId = await this.resolveUserId(request, config);
    const user = userId
      ? await this.authorization.resolveRetrievalContext(userId)
      : undefined;
    const server = new McpServer({ name: 'knowledge-hub', version: '1.0.0' });

    server.registerTool(
      'knowledge_search',
      {
        description:
          'Search published Knowledge Hub documents using semantic and keyword retrieval.',
        inputSchema: {
          query: z.string().min(1).max(4000),
          topK: z.number().int().min(1).max(20).optional(),
        },
      },
      async ({ query, topK }) => {
        const result = await this.hybrid.retrieve(query, {
          topK: topK ?? 5,
          user,
        });
        const items = [...result.vector, ...result.bm25]
          .slice(0, topK ?? 5)
          .map((item) => ({
            documentId: item.documentId,
            title: item.documentTitle,
            content: item.content,
            score: item.score,
            source: item.source,
          }));
        await this.writeAudit({
          userId,
          operation: 'knowledge_search',
          input: query,
          output: items,
          status: 'success',
        });
        return {
          content: [{ type: 'text', text: JSON.stringify({ query, items }) }],
        };
      },
    );

    server.registerTool(
      'graph_search',
      {
        description:
          'Search the Knowledge Hub graph for entity and relationship evidence.',
        inputSchema: {
          query: z.string().min(1).max(4000),
          topK: z.number().int().min(1).max(20).optional(),
        },
      },
      async ({ query, topK }) => {
        const items = await this.graph.retrieve(query, {
          topK: topK ?? 5,
          user,
        });
        await this.writeAudit({
          userId,
          operation: 'graph_search',
          input: query,
          output: items,
          status: 'success',
        });
        return {
          content: [{ type: 'text', text: JSON.stringify({ query, items }) }],
        };
      },
    );

    server.registerTool(
      'recall_user_memory',
      {
        description:
          'Recall long-term memories belonging to the authenticated user.',
        inputSchema: {
          query: z.string().min(1).max(2000),
          limit: z.number().int().min(1).max(10).optional(),
        },
      },
      async ({ query, limit }) => {
        if (!userId)
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'This tool requires an authenticated user.',
              },
            ],
          };
        const items = await this.memory.retrieveForQuery({
          userId,
          query,
          limit: limit ?? 5,
        });
        const output = items.map((item) => ({
          content: item.memory.content,
          type: item.memory.memoryType,
          score: item.score,
        }));
        await this.writeAudit({
          userId,
          operation: 'recall_user_memory',
          input: query,
          output,
          status: 'success',
        });
        return { content: [{ type: 'text', text: JSON.stringify(output) }] };
      },
    );

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    await transport.handleRequest(request, response, body);
  }

  private async resolveUserId(request: Request, config: McpConfig) {
    const bearer = request
      .header('authorization')
      ?.replace(/^Bearer\s+/i, '')
      .trim();
    if (!bearer || bearer === config.serverApiKey) return undefined;
    const user = await this.auth.authenticateAccessToken(bearer);
    return user.id;
  }

  private async writeAudit(input: {
    userId?: string;
    operation: string;
    input: string;
    output: unknown;
    status: 'success' | 'failed' | 'blocked';
  }) {
    try {
      await this.audit.save(
        this.audit.create({
          id: randomUUID(),
          userId: input.userId ?? null,
          serviceId: null,
          toolName: input.operation,
          operation: 'server_tool',
          status: input.status,
          inputHash: createHash('sha256').update(input.input).digest('hex'),
          outputPreview: JSON.stringify(input.output).slice(0, 4000),
          durationMs: null,
        }),
      );
    } catch (error) {
      this.logger.warn(
        `MCP Server 审计写入失败：${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private assertOrigin(request: Request) {
    const origin = request.header('origin');
    if (!origin) return;
    const host = request.header('host');
    const allowed = new Set([
      `http://${host}`,
      `https://${host}`,
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]);
    if (!allowed.has(origin))
      throw new ForbiddenException('MCP Origin 不受信任');
  }
}
