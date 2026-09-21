import { Injectable, NotFoundException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { HybridRetrieverService } from '../retrieval/hybrid-retriever.service';
import { GraphRetrieverService } from '../retrieval/graph-retriever.service';
import { DocumentService } from '../document/document.service';
import { AuthorizationService } from '../rbac/authorization.service';
import { PublishedMcpAppService } from './published-mcp-app.service';
import { ConfigService } from '@nestjs/config';
import { MCP_CONFIG_NAMESPACE, type McpConfig } from '../config/mcp.config';
import { AgentSecurityService } from '../security/agent-security.service';

@Injectable()
export class PublishedMcpServerService {
  private readonly windows = new Map<string, { startedAt: number; calls: number }>();
  constructor(
    private readonly apps: PublishedMcpAppService,
    private readonly hybrid: HybridRetrieverService,
    private readonly graph: GraphRetrieverService,
    private readonly documents: DocumentService,
    private readonly authorization: AuthorizationService,
    private readonly security: AgentSecurityService,
    config: ConfigService,
  ) {
    this.config = config.get<McpConfig>(MCP_CONFIG_NAMESPACE) ?? ({} as McpConfig);
  }
  private readonly config: McpConfig;

  async handle(slug: string, request: Request, response: Response, body: unknown) {
    if (!this.config.enabled || !this.config.serverEnabled) {
      throw new NotFoundException('MCP Server 未启用');
    }
    const key = request.header('x-api-key') ?? request.header('authorization')?.replace(/^Bearer\s+/i, '').trim();
    const authenticated = await this.apps.authenticate(slug, key);
    this.assertRate(authenticated.app.id, authenticated.app.rateLimitPerMinute);
    const user = await this.authorization.resolveRetrievalContext(authenticated.app.ownerUserId);
    const allowed = new Set(authenticated.documentIds);
    const server = new McpServer({ name: `knowledge-hub-${authenticated.app.slug}`, version: '1.0.0' });
    const output = (value: unknown) => JSON.stringify(value).slice(0, authenticated.app.maxResultChars);
    const audit = async (tool: string, query: string, action: () => Promise<unknown>) => {
      const startedAt = Date.now();
      try {
        const value = await action();
        await this.apps.writeAudit({ appId: authenticated.app.id, credentialId: authenticated.credential.id, toolName: tool, status: 'success', query, output: value, durationMs: Date.now() - startedAt });
        return { content: [{ type: 'text' as const, text: output(value) }] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.apps.writeAudit({ appId: authenticated.app.id, credentialId: authenticated.credential.id, toolName: tool, status: 'failed', query, error: message, durationMs: Date.now() - startedAt });
        return { isError: true, content: [{ type: 'text' as const, text: 'MCP 应用工具调用失败' }] };
      }
    };

    server.registerTool('search_knowledge', { description: 'Search only the documents explicitly bound to this MCP application.', inputSchema: { query: z.string().min(1).max(4000), topK: z.number().int().min(1).max(20).optional() } },
      ({ query, topK }) => audit('search_knowledge', query, async () => {
        const result = await this.hybrid.retrieve(query, { topK: Math.min((topK ?? 5) * 4, 40), user });
        const items = [...result.vector, ...result.bm25]
          .filter((item) => allowed.has(String(item.documentId))).slice(0, topK ?? 5)
          .map((item) => ({ documentId: item.documentId, title: item.documentTitle, content: item.content, score: item.score, source: item.source }));
        return { query, items };
      }));

    server.registerTool('get_document_excerpt', { description: 'Read a bounded excerpt from one document bound to this MCP application.', inputSchema: { documentId: z.string().min(1), maxChars: z.number().int().min(100).max(12000).optional() } },
      ({ documentId, maxChars }) => audit('get_document_excerpt', documentId, async () => {
        if (!allowed.has(String(documentId))) throw new Error('请求的文档不属于该 MCP 应用');
        const doc = await this.documents.findOne(documentId, true, authenticated.app.ownerUserId);
        const content = String((doc as any)?.content?.content ?? (doc as any)?.content?.markdown ?? (doc as any)?.content?.text ?? '');
        return { documentId: doc.id, title: doc.title, content: content.slice(0, Math.min(maxChars ?? 4000, authenticated.app.maxResultChars)) };
      }));

    server.registerTool('list_sources', { description: 'List the documents bound to this MCP application without returning full content.', inputSchema: {} },
      () => audit('list_sources', '', async () => {
        const result = await this.documents.findManyByIds(authenticated.documentIds, authenticated.app.ownerUserId);
        return { items: result.items.map((item: any) => ({ documentId: item.id, title: item.title, summary: item.summary ?? '', updatedAt: item.updatedAt ?? null })) };
      }));

    server.registerTool('search_graph', { description: 'Search graph evidence limited to documents bound to this MCP application.', inputSchema: { query: z.string().min(1).max(4000), topK: z.number().int().min(1).max(20).optional() } },
      ({ query, topK }) => audit('search_graph', query, async () => {
        const items = await this.graph.retrieve(query, { topK: Math.min((topK ?? 5) * 4, 40), user });
        return { query, items: (items as any[]).filter((item) => allowed.has(String(item.documentId))).slice(0, topK ?? 5) };
      }));

    // External tools are not exposed by name directly. Each published name is stored as a
    // binding and the mutable source-service policy is checked again on every call.
    for (const binding of await this.apps.toolBindings(authenticated.app.id)) {
      server.registerTool(binding.publicToolName, {
        description: binding.description || `Read-only tool exposed by MCP application ${authenticated.app.slug}.`,
        inputSchema: binding.inputSchema as any,
      }, (args) => audit(binding.publicToolName, JSON.stringify(args), async () => {
        const raw = await this.apps.callBoundTool(authenticated.app.id, binding.publicToolName, args as Record<string, unknown>, authenticated.app.ownerUserId);
        const safe = this.security.sanitizeUntrustedToolOutput(raw, { maxChars: authenticated.app.maxResultChars });
        return { content: safe.discarded ? '' : safe.content, truncated: safe.truncated };
      }));
    }

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    await transport.handleRequest(request, response, body);
  }

  private assertRate(appId: string, limit: number) {
    const now = Date.now(); const current = this.windows.get(appId);
    const window = !current || now - current.startedAt >= 60_000 ? { startedAt: now, calls: 0 } : current;
    window.calls += 1; this.windows.set(appId, window);
    if (window.calls > limit) throw new Error('MCP 应用调用频率超限');
  }
}
