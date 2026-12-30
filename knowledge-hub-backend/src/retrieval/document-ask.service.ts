import { presentAgent, presentAnswer } from './answer-presentation';
import { directDocumentPlan } from '../intent/read-only-lookup';
import { documentLinkLookup } from './utils/document-link-lookup';
import type { DocumentPlan } from './agentic/document-plan';
import { timedTurn, type ToolRun, type StageTiming } from '../observability/stage-timing';
import { orderedIntentPreview } from '../intent/intent-preview';
import { isStandaloneLookup } from './utils/named-entity-lookup';
import { MultiIntentService } from '../intent/multi-intent.service';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { SkillService } from '../skill/skill.service';
import type { UIMessage } from 'ai';
import type { Response } from 'express';
import {
  ConversationContextService,
  type ConversationContextCompressionStatus,
} from '../conversation-context/conversation-context.service';
import { MemoryService } from '../memory/memory.service';
import { ShortTermMemoryService } from '../memory/short-term-memory.service';
import { CodeAskService } from '../code/code-ask.service';
import { LangfuseService } from '../observability/langfuse.service';
import { AskDocumentDto } from './dto/ask-document.dto';
import { AnswerContextBuilderService } from './answer-context-builder.service';
import { AnswerGenerationService } from './answer-generation.service';
import type {
  AnswerStreamChunk,
  GeneratedAnswer,
  GenerationTelemetry,
  ModelPromptObserver,
} from './answer-generation.service';
import { QueryIntentService } from './query-intent.service';
import { RetrievalService } from './retrieval.service';
import type {
  AnswerConfidence,
  AskDocumentResponse,
} from './types/answer.types';
import { AgentSecurityService } from '../security/agent-security.service';
import type { McpInputRequiredEvent } from './agentic/agentic.types';

@Injectable()
export class DocumentAskService {
  private readonly logger = new Logger(DocumentAskService.name);

  constructor(
    private readonly retrievalService: RetrievalService,
    private readonly contextBuilder: AnswerContextBuilderService,
    private readonly answerGeneration: AnswerGenerationService,
    private readonly queryIntent: QueryIntentService,
    private readonly memoryService: MemoryService,
    private readonly langfuse: LangfuseService,
    private readonly conversationContext: ConversationContextService,
    private readonly shortTermMemory: ShortTermMemoryService,
    private readonly codeAsk: CodeAskService,
    @Optional() private readonly security?: AgentSecurityService,
    private readonly moduleRef?: ModuleRef,
    @Optional() private readonly multiIntent?: MultiIntentService,
  ) {}

  /** 问答总入口：先复用现有检索链路，再把证据上下文交给生成服务。 */
  async ask(
    dto: AskDocumentDto,
    execution: { readOnly?: boolean } = {},
  ): Promise<AskDocumentResponse> {
    await this.applySkill(dto);
    const startedAt = Date.now();
    const inspection = this.security?.inspectAndAssertInput(
      String(dto.query ?? ''),
      dto.userId,
    ) ?? {
      normalized: String(dto.query ?? '').trim(),
      level: 'none' as const,
      signals: [],
    };
    dto.query = inspection.normalized;
    const originalQuery = inspection.normalized;
    const auditId = this.security
      ? await this.security.startAudit({
          userId: dto.userId,
          requestType: 'json_ask',
          query: originalQuery,
          knowledgeScope: dto.knowledgeScope,
          inspection,
        })
      : null;
    const tools: ToolRun[] = [];
    const timings: StageTiming[] = [];
    const operation = timedTurn(startedAt, timings, () => this.langfuse.trace(
      'document.ask',
      {
        input: this.traceInput(dto, originalQuery),
        metadata: this.traceMetadata(dto, 'json'),
        captureOutput: false,
      },
      async () => {
        const directDocument = documentLinkLookup(dto) ?? directDocumentPlan(dto);
        let documentPlan = directDocument;
        let internalOnly = Boolean(directDocument);
        const multi = !directDocument && this.multiIntent
          ? await this.multiIntent.tryRun(dto, {
              readOnly: execution.readOnly,
              rewrittenQuery: originalQuery,
              context: '',
              signal: AbortSignal.timeout(120000),
            }, (hint, internal) => {
              if (!dto.skillId) documentPlan = hint;
              internalOnly = Boolean(internal);
            })
          : null;
        const response =
          multi ??
          (this.shouldUseCodeQuestion(dto, originalQuery)
            ? await this.codeAsk.ask(
                originalQuery,
                dto.codeRepositoryId,
                dto.userId,
              )
            : await this.askInternal(dto, originalQuery, execution.readOnly, documentPlan, internalOnly));
        this.attachActiveTrace(response);
        this.recordAskScores(response, startedAt);
        this.security?.secureResponse(response);
        if (auditId) {
          await this.security?.finishAudit(auditId, {
            tools, timings,
            status: 'completed',
            startedAt,
            response,
          });
        }
        this.langfuse.update({
          output: {
            answer: response.answer,
            confidence: response.confidence,
            insufficientEvidence: response.insufficientEvidence,
            retrieval: response.retrieval,
            citationCount: response.citations.length,
          },
        });
        return response;
      },
      this.traceContext(dto),
    ), tools);
    return Promise.resolve(operation).catch(async (error) => {
      if (auditId) {
        await this.security?.finishAudit(auditId, {
            tools, timings,
          status: 'failed',
          startedAt,
          error,
        });
      }
      throw error;
    });
  }

  private async askInternal(
    dto: AskDocumentDto,
    originalQuery: string,
    readOnly = false,
    documentPlan?: DocumentPlan,
    internalOnly = false,
  ): Promise<AskDocumentResponse> {
    const memoryContext = await this.langfuse.span(
      'memory.retrieve',
      {
        input: { query: originalQuery, userId: dto.userId ?? null },
        metadata: { limit: 5 },
      },
      () => this.buildMemoryContext(dto, originalQuery),
      'retriever',
    );
    const intent = await this.langfuse.span(
      'query.intent',
      { input: { query: dto.query } },
      () => this.queryIntent.judge(dto.query, internalOnly || Boolean(documentPlan)),
      'chain',
    );
    if (!intent.needsRetrieval) {
      const generated = await this.observeGeneration(
        'answer.generate_general',
        {
          input: {
            query: originalQuery,
            hasMemoryContext: Boolean(memoryContext),
          },
          metadata: {
            model: this.answerGeneration.modelName,
            enabled: this.answerGeneration.isEnabled,
          },
        },
        () =>
          this.answerGeneration.generateGeneralDetailed(originalQuery, {
            memoryContext,
            skillInstructions: dto.skillInstructions,
          }),
      );
      return this.directResponse(
        originalQuery,
        generated.text,
        intent.reason,
        generated.telemetry,
      );
    }

    const retrieval = await this.langfuse.span(
      'retrieval.search',
      {
        input: {
          query: intent.rewrittenQuery || dto.query,
          mode: dto.mode ?? 'auto',
          topK: dto.topK,
          userId: dto.userId ?? null,
        },
        metadata: { originalQuery },
      },
      () =>
        this.retrievalService.search(
          this.withRetrievalQuery(dto, intent.rewrittenQuery),
          ...(readOnly || internalOnly || documentPlan ? [{ documentPlan, toolScope: readOnly || internalOnly ? 'internal' as const : undefined }] : []),
        ),
      'retriever',
    );
    const answerRetrieval = this.withAnswerQuery({
      ...retrieval,
      results: await this.retrievalService.filterCurrentEvidence(retrieval.results, dto),
    }, originalQuery);
    const context = this.langfuse.span(
      'answer.context_build',
      {
        input: {
          resultCount: answerRetrieval.results.length,
          maxCitations: dto.maxCitations,
        },
      },
      () =>
        this.contextBuilder.build(answerRetrieval, {
          maxCitations: dto.maxCitations,
        }),
    );
    const generated = await this.observeGeneration(
      'answer.generate',
      {
        input: {
          query: answerRetrieval.query,
          citationCount: context.citations.length,
          insufficient: context.insufficient,
          hasMemoryContext: Boolean(memoryContext),
        },
        metadata: {
          model: this.answerGeneration.modelName,
          enabled: this.answerGeneration.isEnabled,
        },
      },
      () =>
        this.answerGeneration.generateDetailed(answerRetrieval.query, context, {
          checkDocumentEvidence: (items) => this.retrievalService.mayUseEvidence(items, dto),
          memoryContext,
          skillInstructions: dto.skillInstructions,
        }),
    );
    const evidenceCurrent = await this.retrievalService.mayUseEvidence(context.citations, dto);
    const answer = evidenceCurrent ? generated.text : '当前知识库证据不足，无法可靠回答该问题。';
    const answerInsufficient = this.answerIndicatesInsufficient(answer);
    const citations = answerInsufficient ? [] : context.citations;

    return {
      query: originalQuery || retrieval.query,
      answer,
      citations,
      confidence: this.confidence({
        insufficient: context.insufficient || answerInsufficient,
        citations,
      }),
      insufficientEvidence: context.insufficient || answerInsufficient,
      retrieval: {
        mode: retrieval.mode,
        plan: retrieval.plan,
        ...retrieval.pipeline,
        ...(retrieval.agent ? { agent: retrieval.agent } : {}),
      },
      llm: this.llmInfo(generated.telemetry),
    };
  }

  /**
   * AI SDK UI message stream 版问答入口。
   *
   * 输出协议由 AI SDK 的 `pipeUIMessageStreamToResponse` 负责：
   * - 响应头包含 `x-vercel-ai-ui-message-stream: v1`；
   * - 答案文本使用 `text-start` / `text-delta` / `text-end`；
   * - 检索、引用和最终结构化响应通过 `data-*` chunks 透传给前端。
   */
  async pipeAskUiMessageStream(
    dto: AskDocumentDto,
    response: Response,
    options: AskUiMessageStreamOptions = {},
  ) {
    await this.applySkill(dto);
    const { createUIMessageStream, pipeUIMessageStreamToResponse } =
      await this.loadAiSdk();
    const inspection = this.security?.inspectAndAssertInput(
      String(dto.query ?? ''),
      dto.userId,
    ) ?? {
      normalized: String(dto.query ?? '').trim(),
      level: 'none' as const,
      signals: [],
    };
    dto.query = inspection.normalized;
    const apps: NonNullable<AskDocumentResponse['apps']> = [];
    const streamStartedAt = Date.now();
    const timings: StageTiming[] = [];
    const tools: ToolRun[] = [];
    const stages: Record<string, number> = {};
    const mark = (stage: string) => {
      const elapsed = Date.now() - streamStartedAt;
      stages[stage] ??= elapsed;
      if (stage === 'firstText') stages.lastText = elapsed;
    };
    const managedAbort = this.security?.createRequestAbortSignal(
      options.abortSignal,
    );
    const auditId = this.security
      ? await this.security.startAudit({
          userId: dto.userId,
          sessionId: options.sessionId,
          requestType: 'sse_ask',
          query: inspection.normalized,
          knowledgeScope: dto.knowledgeScope,
          inspection,
        })
      : null;
    const originalOnFinish = options.onFinish;
    options = {
      ...options,
      abortSignal: managedAbort?.signal ?? options.abortSignal,
      onFinish: async (response, lifecycle) => {
        if (stages.firstText != null) response.firstTextMs = stages.firstText;
        if (apps.length) response.apps = apps;
        if (auditId) response.observability = {...response.observability, auditId};
        response.stages = timings.slice();
        this.langfuse.update({ metadata: { stages: response.stages } });
        response.durationMs = Math.max(0, Date.now() - streamStartedAt);
        this.logger.log(
          `问答耗时(ms) ${JSON.stringify({ ...stages, total: response.durationMs, over10s: response.durationMs > 10000 })}`,
        );
        const secured = this.security?.secureResponse(response) ?? response;
        try {
          const persisted = await originalOnFinish?.(secured, lifecycle);
          if (auditId) {
            await this.security?.finishAudit(auditId, {
              status: 'completed',
              startedAt: streamStartedAt,
              tools, timings, lastTextMs: stages.lastText,
              response: secured,
            });
          }
          return persisted;
        } catch (error) {
          if (auditId) {
            await this.security?.finishAudit(auditId, {
              status: 'failed',
              startedAt: streamStartedAt,
              tools, timings, lastTextMs: stages.lastText,
              response: secured,
              error,
            });
          }
          throw error;
        } finally {
          managedAbort?.dispose();
        }
      },
    };
    const textId = `answer-${Date.now()}`;
    const stream = createUIMessageStream<KnowledgeAskUiMessage>({
      execute: async ({ writer }) =>
        timedTurn(streamStartedAt, timings, () => this.langfuse.trace(
          'document.ask.stream',
          {
            input: this.traceInput(dto, String(dto.query ?? '').trim()),
            metadata: this.traceMetadata(dto, 'stream'),
            captureOutput: false,
          },
          async () => {
            const startedAt = Date.now();
            const onApp = (app: NonNullable<AskDocumentResponse['apps']>[number]) => {
              if (options.abortSignal?.aborted) return;
              apps.push(app);
              writer.write({ type: 'data-mcp-app', id: 'app-' + apps.length, data: app });
            };
            writer.write({
              type: 'start',
              messageMetadata: {
                query: dto.query,
                mode: dto.mode ?? 'auto',
              },
            });
            if (options.pendingQuestionId && options.sessionId) {
              writer.write({
                type: 'data-pending-question',
                id: 'pending-question',
                data: {
                  sessionId: options.sessionId,
                  messageId: options.pendingQuestionId,
                },
              });
            }
            writer.write({
              type: 'data-status',
              id: 'status',
              data: {
                stage: 'start',
                message: '正在思考',
              },
              transient: true,
            });

            const originalQuery = String(dto.query ?? '').trim();
            const onContextCompressionStatus = (
              compression: ConversationContextCompressionStatus,
            ) => {
              writer.write({
                type: 'data-status',
                id: 'context-compression',
                data: this.contextCompressionStatusData(compression),
                transient: true,
              });
            };
            const shortTermMemoryContext = await this.langfuse.span(
              'memory.short_term.retrieve',
              {
                input: {
                  sessionId: options.sessionId ?? null,
                  query: originalQuery,
                },
                metadata: { limit: 8 },
                captureOutput: false,
              },
              () =>
                this.buildShortTermMemoryContext(
                  options.sessionId,
                  originalQuery,
                ),
              'retriever',
            );
            const directDocument = documentLinkLookup(dto) ?? directDocumentPlan(dto);
            const directPlan = directDocument ? null : this.multiIntent?.directPlan?.(dto);
            const skipRewrite = Boolean(directDocument || directPlan) || isStandaloneLookup(originalQuery);
            const conversation = await this.conversationContext.prepareForTurn(
              options.sessionId,
              originalQuery,
              {
                onCompressionStatus: onContextCompressionStatus,
                user: dto,
                additionalQueryContext: shortTermMemoryContext,
                skipRewrite,
              },
            );
            if (!(await conversation.checkDocumentEvidence?.() ?? true)) {
              conversation.text = '';
              conversation.standaloneQuery = originalQuery;
            }
            const routingQuery = skipRewrite
              ? originalQuery
              : conversation.standaloneQuery || originalQuery;
            const mcpInputRequests: Array<
              Record<string, unknown> & { requestId: string }
            > = [];
            mark('contextReady');
            const intentInput = {
              rewrittenQuery: routingQuery,
              context: [conversation.text, shortTermMemoryContext]
                .filter(Boolean)
                .join('\n'),
              signal: options.abortSignal,
            };
            // 解析器只读取对话和短时记忆，长时记忆在实际执行前汇合。
            let internalOnly = Boolean(directDocument);
            let documentLookup = internalOnly;
            let documentPlan = directDocument;
            const [memoryContext, plan] = await Promise.all([
              this.langfuse.span(
                'memory.retrieve',
                {
                  input: { query: originalQuery, userId: dto.userId ?? null },
                  metadata: { limit: 5 },
                },
                () => this.buildMemoryContext(dto, routingQuery),
                'retriever',
              ),
              directDocument ? null : directPlan ?? this.multiIntent?.parsePlan(dto, intentInput, (hint, internal) => {
                internalOnly = Boolean(internal);
                if (!dto.skillId) documentPlan = hint;
                documentLookup = true;
              }),
            ]);
            this.throwIfAborted(options.abortSignal);
            mark('planReady');
            if (this.multiIntent && plan) {
              const independentDocuments = !plan.outputRequirements.language && !plan.outputRequirements.format &&
                !plan.outputRequirements.maxLength && !dto.skillId && dto.knowledgeScope !== 'code' && !dto.codeRepositoryId &&
                !plan.clarification && plan.tasks.length > 1 &&
                plan.tasks.every(task => task.type === 'knowledge_query' && task.parameters.scope === 'document' &&
                  task.includeInFinal && !task.dependsOn.length && !task.input.fromTaskIds?.length);
              const onPreview = independentDocuments && this.security
                ? orderedIntentPreview(plan, this.security, (preview) => {
                    if (options.abortSignal?.aborted) return;
                    mark('firstText');
                    writer.write({ type: 'data-intent-preview', id: 'intent-preview', data: preview });
                  })
                : undefined;
              const multiResponse = await this.multiIntent.runPlan(dto, plan, {
                ...intentInput,
                checkHistory: conversation.checkDocumentEvidence,
                onPreview,
                sessionId: options.sessionId,
                pendingQuestionId: options.pendingQuestionId,
                memoryContext,
                compactConversation: options.sessionId
                  ? (target) =>
                      this.conversationContext.compactForPrompt(
                        options.sessionId!,
                        target,
                        {
                          onCompressionStatus: onContextCompressionStatus,
                          user: dto,
                          signal: options.abortSignal,
                        },
                      )
                  : undefined,
                signal: options.abortSignal,
                onEvent: (event) =>
                  writer.write({
                    type: 'data-intent-task',
                    id: `intent-${event.taskId ?? 'run'}`,
                    data: event,
                  }),
                onApp,
                onMcpToolCall: (event) =>
                  writer.write({
                    type: 'data-mcp-call',
                    id: `mcp-call-${event.id}`,
                    data: event,
                  }),
                onMcpInputRequired: async (request) => {
                  const created = await options.onMcpInputRequired?.(request);
                  if (created) {
                    mcpInputRequests.push(created);
                    writer.write({
                      type: 'data-mcp-input-request',
                      id: created.requestId,
                      data: created,
                    });
                  }
                  return created;
                },
              });
              if (multiResponse) {
                this.security?.secureResponse(multiResponse);
                this.throwIfAborted(options.abortSignal);
                this.attachActiveTrace(multiResponse);
                this.recordAskScores(multiResponse, startedAt);
                writer.write({
                  type: 'data-citations',
                  id: 'citations',
                  data: {
                    citations: [],
                    insufficient: multiResponse.insufficientEvidence,
                    insufficientReason: null,
                  },
                });
                writer.write({ type: 'text-start', id: textId });
                if (multiResponse.answer) mark('firstText');
                writer.write({
                  type: 'text-delta',
                  id: textId,
                  delta: multiResponse.answer,
                });
                writer.write({ type: 'text-end', id: textId });
                const persisted = await options.onFinish?.(multiResponse, {
                  onContextCompressionStatus,
                });
                if (persisted?.qaRecordId)
                  multiResponse.observability = {
                    ...multiResponse.observability,
                    qaRecordId: persisted.qaRecordId,
                  };
                writer.write({
                  type: 'data-done',
                  id: 'done',
                  data: presentAnswer(multiResponse),
                });
                writer.write({ type: 'finish', finishReason: 'stop' });
                return;
              }
            }
            // 代码问答是独立证据域：不进入文档 Router，也不把源码片段混入知识库引用。
            if (this.shouldUseCodeQuestion(dto, originalQuery)) {
              writer.write({
                type: 'data-status',
                id: 'status',
                data: {
                  stage: 'code_indexing',
                  message: this.codeAsk.usesDirectAnswer
                    ? '正在准备 Codex 项目分析'
                    : '正在检索已同步的代码并生成静态调用链',
                },
                transient: true,
              });
              let codeContext = this.codeAsk.usesDirectAnswer
                ? await this.codeAsk.prepareDirect(
                    originalQuery,
                    dto.codeRepositoryId,
                    dto.userId,
                  )
                : await this.codeAsk.prepare(
                    originalQuery,
                    dto.codeRepositoryId,
                    dto.userId,
                  );
              if (this.codeAsk.usesDirectAnswer) {
                try {
                  writer.write({
                    type: 'data-status',
                    id: 'status',
                    data: {
                      stage: 'code_direct_analysis',
                      message: '正在分析已导入项目并回答问题',
                    },
                    transient: true,
                  });
                  const doneData = await this.codeAsk.answerDirect(
                    originalQuery,
                    codeContext,
                    options.abortSignal,
                  );
                  if (!doneData)
                    throw new Error('直接 Codex 项目问答未返回结果');
                  this.security?.secureResponse(doneData);
                  this.throwIfAborted(options.abortSignal);
                  writer.write({
                    type: 'data-retrieval',
                    id: 'retrieval',
                    data: {
                      query: originalQuery,
                      mode: 'code',
                      plan: 'codex_direct',
                      pipeline: { rrfCandidates: 0, returned: 0 },
                      agent: null,
                      resultCount: 0,
                      context: this.emptyConversationContext(),
                    },
                  });
                  writer.write({
                    type: 'data-citations',
                    id: 'citations',
                    data: {
                      citations: [],
                      insufficient: doneData.insufficientEvidence,
                      insufficientReason: doneData.insufficientEvidence
                        ? 'Codex 未在当前项目中找到足够可验证证据'
                        : null,
                    },
                  });
                  writer.write({ type: 'text-start', id: textId });
                  if (doneData.answer) mark('firstText');
                  writer.write({
                    type: 'text-delta',
                    id: textId,
                    delta: doneData.answer,
                  });
                  writer.write({ type: 'text-end', id: textId });
                  this.attachActiveTrace(doneData);
                  this.recordAskScores(doneData, startedAt);
                  this.langfuse.update({
                    output: {
                      answer: doneData.answer,
                      confidence: doneData.confidence,
                      insufficientEvidence: doneData.insufficientEvidence,
                      code: doneData.code,
                    },
                  });
                  this.throwIfAborted(options.abortSignal);
                  const persisted = await options.onFinish?.(doneData, {
                    onContextCompressionStatus: () => undefined,
                  });
                  if (persisted?.qaRecordId) {
                    doneData.observability = {
                      ...doneData.observability,
                      qaRecordId: persisted.qaRecordId,
                    };
                  }
                  writer.write({
                    type: 'data-done',
                    id: 'done',
                    data: presentAnswer(doneData),
                  });
                  writer.write({
                    type: 'finish',
                    finishReason: 'stop',
                    messageMetadata: {
                      query: originalQuery,
                      confidence: doneData.confidence,
                      insufficientEvidence: doneData.insufficientEvidence,
                    },
                  });
                  return;
                } catch (error) {
                  this.logger.warn(
                    `直接 Codex 项目问答失败，回退代码索引问答：${error instanceof Error ? error.message : String(error)}`,
                  );
                  this.throwIfAborted(options.abortSignal);
                  codeContext = await this.codeAsk.prepare(
                    originalQuery,
                    dto.codeRepositoryId,
                    dto.userId,
                  );
                  writer.write({
                    type: 'data-status',
                    id: 'status',
                    data: {
                      stage: 'code_index_fallback',
                      message: 'Codex 不可用，回退已同步代码索引',
                    },
                    transient: true,
                  });
                }
              }
              writer.write({
                type: 'data-retrieval',
                id: 'retrieval',
                data: {
                  query: originalQuery,
                  mode: 'code',
                  plan: 'static_code',
                  pipeline: {
                    rrfCandidates: codeContext.citations.length,
                    returned: codeContext.citations.length,
                  },
                  agent: null,
                  resultCount: codeContext.citations.length,
                  context: this.emptyConversationContext(),
                },
              });
              const codeEvidence = this.codeAsk.evidenceText(
                codeContext.citations,
              );
              const codeChain = this.codeAsk.callChainText(
                codeContext.callChain,
              );
              // 不提前推送 data-code：此时只是候选源码，还没有经过回答生成和引用校验。
              // 回答持久化后，前端凭问答记录 ID 按当前权限单独查询代码证据。
              writer.write({
                type: 'data-citations',
                id: 'citations',
                data: {
                  citations: [],
                  insufficient: codeContext.citations.length === 0,
                  insufficientReason:
                    codeContext.citations.length === 0
                      ? '未找到可验证的代码证据'
                      : null,
                },
              });
              writer.write({ type: 'text-start', id: textId });
              const generated = await this.consumeGenerationStream(
                'answer.generate_code_stream',
                {
                  input: {
                    query: originalQuery,
                    citationCount: codeContext.citations.length,
                    callChainLength: codeContext.callChain.length,
                  },
                  metadata: {
                    model: this.answerGeneration.modelName,
                    enabled: this.answerGeneration.isEnabled,
                  },
                },
                (onModelPrompt) =>
                  this.answerGeneration.generateCodeStream(originalQuery, {
                    onModelPrompt,
                    evidenceText: codeEvidence,
                    callChainText: codeChain,
                    fallbackText: codeContext.fallbackText,
                    deterministicAnswer: codeContext.diagnostics.countQuery
                      ? codeContext.fallbackText
                      : undefined,
                    abortSignal: options.abortSignal,
                  }),
                (delta) => {
                  if (delta) mark('firstText');
                  writer.write({ type: 'text-delta', id: textId, delta });
                },
                options.abortSignal,
              );
              this.throwIfAborted(options.abortSignal);
              const doneData = this.codeAsk.toResponse(codeContext, generated);
              writer.write({ type: 'text-end', id: textId });
              this.attachActiveTrace(doneData);
              this.recordAskScores(doneData, startedAt);
              this.langfuse.update({
                output: {
                  answer: doneData.answer,
                  confidence: doneData.confidence,
                  insufficientEvidence: doneData.insufficientEvidence,
                  code: doneData.code,
                },
              });
              this.throwIfAborted(options.abortSignal);
              const persisted = await options.onFinish?.(doneData, {
                onContextCompressionStatus: () => undefined,
              });
              if (persisted?.qaRecordId) {
                doneData.observability = {
                  ...doneData.observability,
                  qaRecordId: persisted.qaRecordId,
                };
              }
              writer.write({ type: 'data-done', id: 'done', data: presentAnswer(doneData) });
              writer.write({
                type: 'finish',
                finishReason: 'stop',
                messageMetadata: {
                  query: originalQuery,
                  confidence: doneData.confidence,
                  insufficientEvidence: doneData.insufficientEvidence,
                },
              });
              return;
            }
            const intent = await this.langfuse.span(
              'query.intent',
              {
                input: {
                  query: routingQuery,
                  originalQuery,
                  queryRewritten: conversation.stats.queryRewritten,
                },
              },
              () =>
                documentLookup
                  ? this.queryIntent.judge(routingQuery, true)
                  : this.queryIntent.judge(routingQuery),
              'chain',
            );
            mark('routeReady');
            if (!intent.needsRetrieval) {
              const retrieval = this.directRetrieval(intent.reason);
              writer.write({
                type: 'data-retrieval',
                id: 'retrieval',
                data: {
                  query: originalQuery,
                  mode: retrieval.mode,
                  plan: retrieval.plan,
                  pipeline: this.emptyPipeline(),
                  agent: presentAgent(retrieval.agent) ?? null,
                  resultCount: 0,
                  context: conversation.stats,
                },
              });
              writer.write({
                type: 'data-citations',
                id: 'citations',
                data: {
                  citations: [],
                  insufficient: false,
                  insufficientReason: null,
                },
              });

              let answer = '';
              writer.write({ type: 'text-start', id: textId });
              const generated = await this.consumeGenerationStream(
                'answer.generate_general_stream',
                {
                  input: {
                    query: originalQuery,
                    hasMemoryContext: Boolean(memoryContext),
                    hasShortTermMemoryContext: Boolean(shortTermMemoryContext),
                  },
                  metadata: {
                    model: this.answerGeneration.modelName,
                    enabled: this.answerGeneration.isEnabled,
                  },
                },
                (onModelPrompt) =>
                  this.answerGeneration.generateGeneralStream(originalQuery, {
                    onModelPrompt,
                    checkDocumentEvidence: conversation.checkDocumentEvidence,
                    memoryContext,
                    shortTermMemoryContext,
                    conversationContext: conversation.text,
                    compactConversation: options.sessionId
                      ? (target) =>
                          this.conversationContext.compactForPrompt(
                            options.sessionId!,
                            target,
                            {
                              onCompressionStatus: onContextCompressionStatus,
                              user: dto,
                              signal: options.abortSignal,
                            },
                          )
                      : undefined,
                    abortSignal: options.abortSignal,
                  }),
                (delta) => {
                  if (conversation.text) return;
                  if (delta) mark('firstText');
                  answer += delta;
                  writer.write({
                    type: 'text-delta',
                    id: textId,
                    delta,
                  });
                },
                options.abortSignal,
              );
              this.throwIfAborted(options.abortSignal);
              answer = (await conversation.checkDocumentEvidence?.() ?? true)
                ? generated.text : '当前知识库证据不足，无法可靠回答该问题。';
              if (conversation.text) writer.write({ type: 'text-delta', id: textId, delta: answer });
              writer.write({ type: 'text-end', id: textId });

              const doneData = this.directResponse(
                originalQuery,
                answer,
                intent.reason,
                generated.telemetry,
              );
              this.attachActiveTrace(doneData);
              this.recordAskScores(doneData, startedAt);
              this.langfuse.update({
                output: {
                  answer,
                  confidence: doneData.confidence,
                  insufficientEvidence: doneData.insufficientEvidence,
                  retrieval: doneData.retrieval,
                  citationCount: doneData.citations.length,
                  conversationContext: conversation.stats,
                },
              });
              this.throwIfAborted(options.abortSignal);
              const persisted = await options.onFinish?.(doneData, {
                onContextCompressionStatus,
              });
              if (persisted?.qaRecordId) {
                doneData.observability = {
                  ...doneData.observability,
                  qaRecordId: persisted.qaRecordId,
                };
              }
              writer.write({
                type: 'data-done',
                id: 'done',
                data: presentAnswer(doneData),
              });
              writer.write({
                type: 'finish',
                finishReason: 'stop',
                messageMetadata: {
                  query: originalQuery,
                  confidence: doneData.confidence,
                  insufficientEvidence: false,
                },
              });
              return;
            }

            const retrieval = await this.langfuse.span(
              'retrieval.search',
              {
                input: {
                  query: intent.rewrittenQuery || routingQuery,
                  mode: dto.mode ?? 'auto',
                  topK: dto.topK,
                  userId: dto.userId ?? null,
                },
                metadata: { originalQuery },
              },
              () =>
                this.retrievalService.search(
                  this.withRetrievalQuery(
                    dto,
                    intent.rewrittenQuery || routingQuery,
                  ),
                  {
                    documentPlan,
                    ...(internalOnly ? { toolScope: 'internal' as const } : {}),
                    documentIntent: documentLookup && !dto.skillId,
                    onApp,
                    onMcpToolCall: (event) => {
                      writer.write({
                        type: 'data-mcp-call',
                        id: `mcp-call-${event.id}`,
                        data: event,
                      });
                    },
                    onMcpInputRequired: async (request) => {
                      const created =
                        await options.onMcpInputRequired?.(request);
                      if (
                        created &&
                        !mcpInputRequests.some(
                          (item) => item.requestId === created.requestId,
                        )
                      ) {
                        mcpInputRequests.push(created);
                      }
                      return created;
                    },
                  },
                ),
              'retriever',
            );
            mark('retrievalReady');
            if (mcpInputRequests.length) {
              const toolNames = [
                ...new Set(
                  mcpInputRequests.map((request) =>
                    String(request.tool || 'MCP 工具'),
                  ),
                ),
              ];
              const answer = `为继续调用 ${toolNames.join('、')}，请在下方补充并确认参数。`;
              const answerRetrieval = this.withAnswerQuery(
                retrieval,
                routingQuery,
              );
              writer.write({
                type: 'data-retrieval',
                id: 'retrieval',
                data: {
                  query: retrieval.query,
                  mode: retrieval.mode,
                  plan: retrieval.plan,
                  pipeline: retrieval.pipeline,
                  agent: presentAgent(retrieval.agent) ?? null,
                  resultCount: retrieval.results.length,
                  context: conversation.stats,
                },
              });
              writer.write({
                type: 'data-citations',
                id: 'citations',
                data: {
                  citations: [],
                  insufficient: true,
                  insufficientReason: '等待补充 MCP 工具调用参数',
                },
              });
              writer.write({ type: 'text-start', id: textId });
              if (answer) mark('firstText');
              writer.write({ type: 'text-delta', id: textId, delta: answer });
              writer.write({ type: 'text-end', id: textId });
              for (const request of mcpInputRequests) {
                writer.write({
                  type: 'data-mcp-input-request',
                  id: `mcp-input-${request.requestId}`,
                  data: request,
                });
              }

              const doneData: AskDocumentResponse = {
                query: originalQuery,
                answer,
                citations: [],
                confidence: 'low',
                insufficientEvidence: true,
                retrieval: {
                  mode: answerRetrieval.mode,
                  plan: answerRetrieval.plan,
                  ...answerRetrieval.pipeline,
                  ...(answerRetrieval.agent
                    ? { agent: answerRetrieval.agent }
                    : {}),
                },
                llm: this.llmInfo(),
              };
              this.attachActiveTrace(doneData);
              writer.write({ type: 'data-done', id: 'done', data: presentAnswer(doneData) });
              writer.write({
                type: 'finish',
                finishReason: 'stop',
                messageMetadata: {
                  query: originalQuery,
                  confidence: doneData.confidence,
                  insufficientEvidence: true,
                },
              });
              // createUIMessageStream 只有在 execute 返回后才会真正关闭 HTTP 流。
              // 补参卡已经可用，持久化与审计放到后台，不能继续占用前端的
              // streaming 状态。
              const persistMcpInputPrompt = options.onFinish?.(doneData, {
                onContextCompressionStatus,
              });
              void Promise.resolve(persistMcpInputPrompt).catch((error) => {
                const message =
                  error instanceof Error ? error.message : String(error);
                this.logger.warn(`MCP 补参提示持久化失败：${message}`);
              });
              return;
            }
            const answerRetrieval = this.withAnswerQuery(
              {
                ...retrieval,
                results: await this.retrievalService.filterCurrentEvidence(retrieval.results, dto),
              },
              routingQuery,
            );
            writer.write({
              type: 'data-retrieval',
              id: 'retrieval',
              data: {
                query: retrieval.query,
                mode: retrieval.mode,
                plan: retrieval.plan,
                pipeline: retrieval.pipeline,
                agent: presentAgent(retrieval.agent) ?? null,
                resultCount: retrieval.results.length,
                context: conversation.stats,
              },
            });

            const context = this.langfuse.span(
              'answer.context_build',
              {
                input: {
                  resultCount: answerRetrieval.results.length,
                  maxCitations: dto.maxCitations,
                },
              },
              () =>
                this.contextBuilder.build(answerRetrieval, {
                  maxCitations: dto.maxCitations,
                }),
            );
            writer.write({
              type: 'data-citations',
              id: 'citations',
              data: {
                citations: [],
                insufficient: context.insufficient,
                insufficientReason: context.insufficientReason ?? null,
              },
            });

            let answer = '';
            const holdForAuthorization = context.citations.length > 0 || Boolean(conversation.text);
            writer.write({ type: 'text-start', id: textId });

            const generated = await this.consumeGenerationStream(
              'answer.generate_stream',
              {
                input: {
                  query: originalQuery,
                  citationCount: context.citations.length,
                  insufficient: context.insufficient,
                  hasMemoryContext: Boolean(memoryContext),
                  hasShortTermMemoryContext: Boolean(shortTermMemoryContext),
                },
                metadata: {
                  model: this.answerGeneration.modelName,
                  enabled: this.answerGeneration.isEnabled,
                },
              },
              (onModelPrompt) =>
                this.answerGeneration.generateStream(originalQuery, context, {
                  checkDocumentEvidence: async (items) =>
                    (await conversation.checkDocumentEvidence?.() ?? true) &&
                    this.retrievalService.mayUseEvidence(items, dto),
                  onModelPrompt,
                  memoryContext,
                  shortTermMemoryContext,
                  conversationContext: conversation.text,
                  compactConversation: options.sessionId
                    ? (target) =>
                        this.conversationContext.compactForPrompt(
                          options.sessionId!,
                          target,
                          {
                            onCompressionStatus: onContextCompressionStatus,
                          user: dto,
                            signal: options.abortSignal,
                          },
                        )
                    : undefined,
                  abortSignal: options.abortSignal,
                }),
              (delta) => {
                if (holdForAuthorization) return;
                if (delta) mark('firstText');
                answer += delta;
                writer.write({
                  type: 'text-delta',
                  id: textId,
                  delta,
                });
              },
              options.abortSignal,
            );
            this.throwIfAborted(options.abortSignal);
            const evidenceCurrent = (await conversation.checkDocumentEvidence?.() ?? true) &&
              await this.retrievalService.mayUseEvidence(context.citations, dto);
            answer = evidenceCurrent ? generated.text : '当前知识库证据不足，无法可靠回答该问题。';
            if (holdForAuthorization) {
              mark('firstText');
              writer.write({ type: 'text-delta', id: textId, delta: answer });
            }

            writer.write({ type: 'text-end', id: textId });
            const answerInsufficient = this.answerIndicatesInsufficient(answer);
            const citations = answerInsufficient ? [] : context.citations;
            const insufficientEvidence =
              context.insufficient || answerInsufficient;

            const doneData: AskDocumentResponse = {
              query: originalQuery,
              answer,
              citations,
              confidence: this.confidence({
                insufficient: insufficientEvidence,
                citations,
              }),
              insufficientEvidence,
              retrieval: {
                mode: retrieval.mode,
                plan: retrieval.plan,
                ...retrieval.pipeline,
                ...(retrieval.agent ? { agent: retrieval.agent } : {}),
              },
              llm: this.llmInfo(generated.telemetry),
            };
            this.attachActiveTrace(doneData);
            this.recordAskScores(doneData, startedAt);
            this.langfuse.update({
              output: {
                answer,
                confidence: doneData.confidence,
                insufficientEvidence: doneData.insufficientEvidence,
                retrieval: doneData.retrieval,
                citationCount: doneData.citations.length,
                conversationContext: conversation.stats,
              },
            });

            this.throwIfAborted(options.abortSignal);
            const persisted = await options.onFinish?.(doneData, {
              onContextCompressionStatus,
            });
            if (persisted?.qaRecordId) {
              doneData.observability = {
                ...doneData.observability,
                qaRecordId: persisted.qaRecordId,
              };
            }
            writer.write({
              type: 'data-done',
              id: 'done',
              data: presentAnswer(doneData),
            });
            writer.write({
              type: 'finish',
              finishReason: 'stop',
              messageMetadata: {
                query: originalQuery,
                confidence: doneData.confidence,
                insufficientEvidence: doneData.insufficientEvidence,
              },
            });
          },
          this.traceContext(dto, options.sessionId),
        ), tools),
      onError: (error) => {
        managedAbort?.dispose();
        if (auditId) {
          void this.security?.finishAudit(auditId, {
            status: options.abortSignal?.aborted ? 'aborted' : 'failed',
            startedAt: streamStartedAt,
              tools, timings, lastTextMs: stages.lastText,
            error,
          });
        }
        return error instanceof Error ? error.message : '问答流式响应失败';
      },
    });

    return pipeUIMessageStreamToResponse({
      response,
      stream,
    });
  }

  private async loadAiSdk() {
    /*
     * AI SDK v7 发布为 ESM。运行时按需加载，避免 Jest/CJS 环境在导入
     * service 文件时直接解析 ESM 依赖。
     */
    const { createUIMessageStream, pipeUIMessageStreamToResponse } =
      await import('ai');

    return { createUIMessageStream, pipeUIMessageStreamToResponse };
  }

  private traceInput(dto: AskDocumentDto, query: string) {
    return {
      query,
      mode: dto.mode ?? 'auto',
      topK: dto.topK,
      maxCitations: dto.maxCitations,
      userId: dto.userId ?? null,
      teamCount: dto.teamIds?.length ?? 0,
      role: dto.role ?? null,
    };
  }

  private shouldUseCodeQuestion(dto: AskDocumentDto, query: string) {
    if (dto.knowledgeScope === 'knowledge') return false;
    if (dto.knowledgeScope === 'code') return true;
    // 兼容旧测试替身和未启用代码模块的部署：没有自动路由器时按普通知识问答处理。
    return this.codeAsk?.isCodeQuestion?.(query) ?? false;
  }

  private traceMetadata(dto: AskDocumentDto, channel: 'json' | 'stream') {
    return {
      channel,
      mode: dto.mode ?? 'auto',
      hasUserContext: Boolean(dto.userId || dto.teamIds?.length || dto.role),
      llmEnabled: this.answerGeneration.isEnabled,
      answerModel: this.answerGeneration.modelName,
    };
  }

  private traceContext(dto: AskDocumentDto, sessionId?: string) {
    return {
      userId: this.langfuse.toTraceUserId(dto.userId),
      sessionId,
      tags: [
        dto.knowledgeScope === 'code' ? 'code-qa' : 'knowledge-qa',
        dto.mode ?? 'auto',
      ],
      metadata: {
        channel: sessionId ? 'chat' : 'document',
      },
    };
  }

  private recordAskScores(response: AskDocumentResponse, startedAt: number) {
    const latencyMs = Date.now() - startedAt;
    if (response.code) {
      this.langfuse.scoreActiveTrace([
        { name: 'ops.latency_ms', value: latencyMs, metadata: { unit: 'ms' } },
        {
          name: 'ops.code_evidence_count',
          value: response.code.citations.length,
        },
        {
          name: 'ops.call_chain_depth',
          value: Math.max(
            0,
            ...response.code.callChain.map((node) => node.depth),
          ),
        },
        {
          name: 'quality.code_evidence_state',
          value: response.insufficientEvidence ? 'insufficient' : 'sufficient',
        },
        {
          name: 'quality.code_citation_validity',
          value: response.code.validation.valid ? 'pass' : 'fail',
        },
      ]);
      return;
    }
    const isDirect = response.retrieval.plan === 'direct';
    const citationValidation = this.validateCitations(response);
    this.langfuse.scoreActiveTrace([
      {
        name: 'ops.latency_ms',
        value: latencyMs,
        metadata: { unit: 'ms' },
      },
      {
        name: 'ops.used_retrieval',
        value: isDirect ? 'no' : 'yes',
      },
      {
        name: 'ops.retrieval_result_count',
        value: response.retrieval.returned,
      },
      {
        name: 'behavior.evidence_state',
        value: response.insufficientEvidence ? 'insufficient' : 'sufficient',
      },
      {
        name: 'quality.citation_presence',
        value:
          isDirect || response.insufficientEvidence
            ? 'not_applicable'
            : response.citations.length > 0
              ? 'pass'
              : 'fail',
        comment: isDirect
          ? 'Direct answer does not require citations.'
          : undefined,
      },
      {
        name: 'quality.citation_index_validity',
        value: citationValidation.applicable
          ? citationValidation.valid
            ? 'pass'
            : 'fail'
          : 'not_applicable',
        comment: citationValidation.comment,
      },
    ]);
  }

  private validateCitations(response: AskDocumentResponse) {
    const answerIndexes = Array.from(response.answer.matchAll(/\[(\d+)]/g)).map(
      (match) => Number(match[1]),
    );
    if (
      (response.retrieval.plan === 'direct' || response.insufficientEvidence) &&
      !answerIndexes.length
    ) {
      return {
        applicable: false,
        valid: true,
        comment: 'No citation validation required.',
      };
    }

    const citationIndexes = new Set(
      response.citations
        .map((citation) => citation.index)
        .filter((index) => Number.isInteger(index) && index > 0),
    );
    if (!answerIndexes.length) {
      return {
        applicable: true,
        valid: false,
        comment: 'Answer did not include citation markers.',
      };
    }

    const invalidIndexes = answerIndexes.filter(
      (index) => !citationIndexes.has(index),
    );

    return {
      applicable: true,
      valid: invalidIndexes.length === 0,
      comment: invalidIndexes.length
        ? `Invalid citation indexes: ${invalidIndexes.join(', ')}`
        : undefined,
    };
  }

  private async buildMemoryContext(dto: AskDocumentDto, query: string) {
    try {
      const memories = await this.memoryService.retrieveForQuery({
        userId: dto.userId,
        query,
        limit: 5,
        manualOnly: true,
      });

      return this.memoryService.formatForPrompt(memories);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`用户记忆召回失败，已跳过：${message}`);
      return '';
    }
  }

  private async buildShortTermMemoryContext(
    sessionId: string | undefined,
    query: string,
  ) {
    try {
      const memories = await this.shortTermMemory.retrieveForQuery({
        sessionId,
        query,
      });
      return this.shortTermMemory.formatForPrompt(memories.filter((item) => item.memory.explicit === true));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(`短时记忆召回失败，已跳过：${message}`);
      return '';
    }
  }

  private confidence(context: {
    insufficient: boolean;
    citations: unknown[];
  }): AnswerConfidence {
    if (context.insufficient || !context.citations.length) return 'low';

    if (context.citations.length >= 2) return 'high';

    return 'medium';
  }

  private observeGeneration(
    name: string,
    attributes: {
      input?: unknown;
      metadata?: Record<string, unknown>;
    },
    generate: () => Promise<GeneratedAnswer>,
  ) {
    const prompt = this.generationPrompt(name);
    return this.langfuse.span(
      name,
      {
        ...attributes,
        metadata: {
          ...attributes.metadata,
          promptName: prompt.name,
          promptVersion: prompt.version,
        },
        model: this.answerGeneration.modelName ?? undefined,
        version: `${prompt.name}@${prompt.version}`,
        captureOutput: false,
      },
      async () => {
        const result = await generate();
        const generated: GeneratedAnswer = {
          ...result,
          telemetry: { ...result.telemetry, prompt },
        };
        this.updateGenerationObservation(generated);
        return generated;
      },
      'generation',
    );
  }

  private consumeGenerationStream(
    name: string,
    attributes: {
      input?: unknown;
      metadata?: Record<string, unknown>;
    },
    createStream: (
      onModelPrompt: ModelPromptObserver,
    ) => AsyncGenerator<AnswerStreamChunk>,
    onDelta: (delta: string) => void,
    abortSignal?: AbortSignal,
  ) {
    const prompt = this.generationPrompt(name);
    return this.langfuse.span(
      name,
      {
        ...attributes,
        metadata: {
          ...attributes.metadata,
          promptName: prompt.name,
          promptVersion: prompt.version,
        },
        model: this.answerGeneration.modelName ?? undefined,
        version: `${prompt.name}@${prompt.version}`,
        captureOutput: false,
      },
      async () => {
        let text = '';
        let telemetry: GenerationTelemetry | undefined;
        for await (const chunk of createStream((prompt) => {
          this.langfuse.recordLocalModelPrompt(prompt);
        })) {
          this.throwIfAborted(abortSignal);
          if (chunk.type === 'delta') {
            onDelta(chunk.text);
            text += chunk.text;
            continue;
          }
          text = chunk.text;
          telemetry = chunk.telemetry;
        }

        const generated: GeneratedAnswer = {
          text,
          telemetry: {
            ...(telemetry ?? {
              model: this.answerGeneration.modelName,
              fallback: true,
              fallbackReason: 'empty_response',
            }),
            prompt,
          },
        };
        this.updateGenerationObservation(generated);
        return generated;
      },
      'generation',
    );
  }

  private throwIfAborted(abortSignal?: AbortSignal) {
    if (!abortSignal?.aborted) return;
    const error = new Error('问答请求已停止');
    error.name = 'AbortError';
    throw error;
  }

  private updateGenerationObservation(generated: GeneratedAnswer) {
    const telemetry = generated.telemetry;
    this.langfuse.update({
      output: generated.text,
      model: telemetry.model ?? undefined,
      usageDetails: telemetry.usageDetails,
      completionStartTime: telemetry.completionStartTime,
      metadata: {
        fallback: telemetry.fallback,
        fallbackReason: telemetry.fallbackReason ?? null,
        finishReason: telemetry.finishReason ?? null,
        promptName: telemetry.prompt?.name ?? null,
        promptVersion: telemetry.prompt?.version ?? null,
      },
      level:
        telemetry.fallbackReason === 'provider_error' ? 'WARNING' : undefined,
      statusMessage: telemetry.errorMessage,
    });
  }

  private llmInfo(telemetry?: GenerationTelemetry) {
    return {
      enabled: this.answerGeneration.isEnabled,
      model: telemetry?.model ?? this.answerGeneration.modelName,
      ...(telemetry
        ? {
            fallback: telemetry.fallback,
            ...(telemetry.fallbackReason
              ? { fallbackReason: telemetry.fallbackReason }
              : {}),
            ...(telemetry.finishReason
              ? { finishReason: telemetry.finishReason }
              : {}),
            ...(telemetry.usageDetails
              ? { usage: telemetry.usageDetails }
              : {}),
            ...(telemetry.prompt ? { prompt: telemetry.prompt } : {}),
          }
        : {}),
    };
  }

  private attachActiveTrace(response: AskDocumentResponse) {
    const traceId = this.langfuse.activeTraceId;
    if (!traceId) return;
    response.observability = { ...response.observability, traceId };
  }

  private generationPrompt(name: string) {
    return name.includes('general')
      ? { name: 'general-answer', version: 1 }
      : { name: 'rag-answer', version: 1 };
  }

  private directResponse(
    query: string,
    answer: string,
    reason: string,
    telemetry?: GenerationTelemetry,
  ): AskDocumentResponse {
    return {
      query,
      answer,
      citations: [],
      confidence: 'medium',
      insufficientEvidence: false,
      retrieval: this.directRetrieval(reason),
      llm: this.llmInfo(telemetry),
    };
  }

  private withRetrievalQuery(dto: AskDocumentDto, rewrittenQuery?: string) {
    const query = String(rewrittenQuery ?? '').trim();
    if (!query) return dto;

    return {
      ...dto,
      query,
    };
  }

  async assertMultiIntentResumeAccess(requestId: string, userId: string) {
    await this.multiIntent?.assertCanResume(requestId, userId, (dto) =>
      this.applySkill(dto),
    );
  }

  /** @description 补参后重新解析 Skill 范围并继续原多意图任务。 */
  async resumeMultiIntent(
    requestId: string,
    userId: string,
    completed: { text: string; valid: boolean },
  ) {
    const resumed = await this.multiIntent?.resumeConfirmed(
      requestId,
      userId,
      completed,
      (dto) => this.applySkill(dto),
    );
    if (resumed) this.security?.secureResponse(resumed.response);
    return resumed ?? null;
  }

  private async applySkill(dto: AskDocumentDto) {
    // 请求体中的运行时范围字段一律清除；只有 resolve() 的结果可以写回。
    dto.documentIds = undefined;
    dto.skillInstructions = undefined;
    dto.mcpToolBindings = undefined;
    if (!dto.skillId) return;
    if (!dto.userId) throw new Error('调用 Skill 需要登录用户身份');
    const skills = this.moduleRef?.get(SkillService, { strict: false });
    if (!skills) throw new Error('Skill 服务未加载');
    const skill = await skills.resolve(dto.skillId, dto.userId);
    dto.documentIds = skill.documentIds;
    dto.skillInstructions = skill.instructions;
    dto.mcpToolBindings = skill.mcpTools;
  }

  private withAnswerQuery<T extends { query: string }>(
    retrieval: T,
    originalQuery: string,
  ): T {
    const query = originalQuery.trim();
    if (!query || query === retrieval.query) return retrieval;

    return {
      ...retrieval,
      query,
    };
  }

  private directRetrieval(reason: string) {
    return {
      mode: 'auto' as const,
      plan: 'direct' as const,
      ...this.emptyPipeline(),
      agent: {
        rounds: [
          {
            round: 1,
            steps: [],
            sufficient: true,
            reason: `无需调用知识库检索：${reason}`,
          },
        ],
      },
    };
  }

  private emptyPipeline() {
    return {
      vectorHits: 0,
      bm25Hits: 0,
      graphHits: 0,
      rrfCandidates: 0,
      reranked: 0,
      returned: 0,
      crossEncoderEnabled: false,
    };
  }

  private emptyConversationContext() {
    return {
      enabled: false,
      snapshotVersion: 0,
      coveredThroughSequence: 0,
      recentMessageCount: 0,
      estimatedTokens: 0,
      budgetTokens: 0,
      compacted: false,
      truncated: false,
      queryRewritten: false,
    };
  }

  private contextCompressionStatusData(
    compression: ConversationContextCompressionStatus,
  ): KnowledgeAskStatusData {
    if (compression.phase === 'started') {
      return {
        stage: 'context_compressing',
        message: '本次模型输入较长，正在压缩上下文',
        compression,
      };
    }

    return {
      stage: 'context_ready',
      message:
        compression.phase === 'completed'
          ? '上下文压缩完成'
          : '上下文压缩未完成，已保留最近对话',
      compression,
    };
  }

  private answerIndicatesInsufficient(answer: string) {
    return /(?:当前知识库)?证据不足|无法可靠回答|未包含|没有(?:命中|提供|包含).*证据/.test(
      answer,
    );
  }
}

interface KnowledgeAskStatusData {
  stage:
    | 'start'
    | 'context_compressing'
    | 'context_ready'
    | 'code_indexing'
    | 'code_direct_analysis'
    | 'code_index_fallback';
  message: string;
  compression?: ConversationContextCompressionStatus;
}

type KnowledgeAskUiMessage = UIMessage<
  {
    query?: string;
    mode?: string;
    confidence?: AnswerConfidence;
    insufficientEvidence?: boolean;
  },
  {
    status: KnowledgeAskStatusData;
    retrieval: {
      query: string;
      mode: string;
      plan: string;
      pipeline: unknown;
      agent: unknown;
      resultCount: number;
      context: {
        enabled: boolean;
        snapshotVersion: number;
        coveredThroughSequence: number;
        recentMessageCount: number;
        estimatedTokens: number;
        budgetTokens: number;
        compacted: boolean;
        truncated: boolean;
        queryRewritten: boolean;
      };
    };
    citations: {
      citations: AskDocumentResponse['citations'];
      insufficient: boolean;
      insufficientReason: string | null;
    };
    code: AskDocumentResponse['code'] | null;
    done: AskDocumentResponse;
    'mcp-app': import('../mcp/mcp-app').AppCard;
    'intent-preview': string;
    'intent-task': import('../intent/intent.types').IntentEvent;
    'mcp-call': import('./agentic/agentic.types').McpToolCallEvent;
    'mcp-input-request': Record<string, unknown> & { requestId: string };
    'pending-question': { sessionId: string; messageId: string };
  }
>;

interface AskUiMessageStreamOptions {
  sessionId?: string;
  pendingQuestionId?: string;
  abortSignal?: AbortSignal;
  onMcpInputRequired?: (
    request: McpInputRequiredEvent,
  ) => Promise<Record<string, unknown> & { requestId: string }>;
  onFinish?: (
    response: AskDocumentResponse,
    lifecycle: {
      onContextCompressionStatus: (
        status: ConversationContextCompressionStatus,
      ) => void;
    },
  ) => void | { qaRecordId?: string } | Promise<void | { qaRecordId?: string }>;
}
