import {
  PromptTokenBudget,
  registerPromptBudget,
} from '../prompts/token-budget';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ChatOpenAI } from '@langchain/openai';
import {
  RETRIEVAL_CONFIG_NAMESPACE,
  type RetrievalConfig,
} from '../config/retrieval.config';
import {
  QUERY_INTENT_PROMPT,
  QUERY_INTENT_SCHEMA,
  type QueryIntentStructuredOutput,
} from '../prompts/query-intent.prompt';
import { invokeStructuredPrompt } from '../prompts/structured-output';
import {
  isNamedEntityLookup,
  isNamedRelationshipQuery,
} from './utils/named-entity-lookup';

export type QueryIntentType =
  | 'greeting'
  | 'general_qa'
  | 'writing'
  | 'translation'
  | 'summarization'
  | 'knowledge_lookup'
  | 'document_lookup'
  | 'ambiguous';

export interface QueryIntent {
  needsRetrieval: boolean;
  intent: QueryIntentType;
  reason: string;
  rewrittenQuery?: string;
}

@Injectable()
export class QueryIntentService {
  private readonly logger = new Logger(QueryIntentService.name);
  private readonly config: RetrievalConfig['answer'];
  private readonly llm: ChatOpenAI | null;
  private readonly allowedIntents = new Set<QueryIntentType>([
    'greeting',
    'general_qa',
    'writing',
    'translation',
    'summarization',
    'knowledge_lookup',
    'document_lookup',
    'ambiguous',
  ]);

  private readonly promptBudget: PromptTokenBudget;

  constructor(configService: ConfigService) {
    const retrievalConfig = configService.get<RetrievalConfig>(
      RETRIEVAL_CONFIG_NAMESPACE,
    );
    if (!retrievalConfig) {
      throw new Error('Retrieval 配置未加载');
    }

    this.config = retrievalConfig.answer;
    this.promptBudget = PromptTokenBudget.fromConfig(configService);
    this.llm = this.createLlm();
  }

  async judge(query: string, documentLookup = false): Promise<QueryIntent> {
    const rawQuery = String(query ?? '').trim();
    const normalized = this.normalize(query);
    if (!normalized) {
      return {
        needsRetrieval: false,
        intent: 'greeting',
        reason: 'empty_query',
      };
    }

    const ruleIntent = this.ruleJudge(rawQuery, normalized);
    if (ruleIntent) return ruleIntent;
    if (documentLookup) {
      return {
        needsRetrieval: true,
        intent: 'document_lookup',
        reason: 'intent_plan_document_lookup',
        rewrittenQuery: rawQuery,
      };
    }

    if (!this.llm) {
      return this.fallbackRetrievalIntent(rawQuery, 'router_llm_unavailable');
    }

    try {
      const parsed = this.normalizeStructuredIntent(
        await invokeStructuredPrompt<QueryIntentStructuredOutput>(
          this.llm,
          QUERY_INTENT_PROMPT,
          QUERY_INTENT_SCHEMA,
          'query_intent',
          { query: rawQuery },
        ),
      );
      if (parsed) return parsed;

      return this.fallbackRetrievalIntent(rawQuery, 'router_output_invalid');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Query Intent Router 调用失败，已默认进入检索：${message}`,
      );
      return this.fallbackRetrievalIntent(rawQuery, 'router_call_failed');
    }
  }

  private normalize(query: string) {
    return String(query ?? '')
      .trim()
      .toLowerCase()
      .replace(/[，。！？!?.,;；：:\s]/g, '');
  }

  private ruleJudge(rawQuery: string, normalized: string): QueryIntent | null {
    if (this.isConversational(normalized)) {
      return {
        needsRetrieval: false,
        intent: 'greeting',
        reason: 'conversational',
      };
    }

    if (this.isMemoryStatement(rawQuery)) {
      return {
        needsRetrieval: false,
        intent: 'general_qa',
        reason: 'user_memory_statement',
      };
    }

    if (this.isMemoryRecall(rawQuery)) {
      return {
        needsRetrieval: false,
        intent: 'general_qa',
        reason: 'user_memory_recall',
      };
    }

    if (this.isProvidedTextTask(rawQuery)) {
      return {
        needsRetrieval: false,
        intent: this.detectProvidedTextIntent(rawQuery),
        reason: 'provided_text_task',
      };
    }

    if (isNamedEntityLookup(rawQuery) || isNamedRelationshipQuery(rawQuery)) {
      return {
        needsRetrieval: true,
        intent: 'knowledge_lookup',
        reason: 'explicit_named_entity_lookup',
        rewrittenQuery: rawQuery,
      };
    }

    // 带有明确用户/会员标识的业务查询不能走通用回答，否则后续 MCP 工具没有机会参与。
    // 例如：`69531891632144 这个用户是不是 VIP？`
    if (this.requiresMcpLookup(rawQuery)) {
      return {
        needsRetrieval: true,
        intent: 'knowledge_lookup',
        reason: 'explicit_mcp_lookup',
        rewrittenQuery: rawQuery,
      };
    }

    if (this.requiresKnowledgeBase(rawQuery)) {
      return {
        needsRetrieval: true,
        intent: 'document_lookup',
        reason: 'explicit_knowledge_base_request',
        rewrittenQuery: rawQuery,
      };
    }

    return null;
  }

  private isConversational(query: string) {
    const exactMatches = new Set([
      '你好',
      '您好',
      'hello',
      'hi',
      'hey',
      '在吗',
      '谢谢',
      '感谢',
      '好的',
      '好',
      'ok',
      '嗯',
      '嗯嗯',
      '早上好',
      '中午好',
      '下午好',
      '晚上好',
      '你是谁',
      '你叫什么',
      '你叫什么名字',
      '你能做什么',
      '你可以做什么',
      '介绍一下你自己',
    ]);

    if (exactMatches.has(query)) return true;

    return [
      /^你(好|好呀|好啊)+$/,
      /^(hello|hi|hey)+$/,
      /^(谢谢|感谢|多谢)(你)?$/,
      /^你是(谁|什么)$/,
      /^你能(干什么|做什么|帮我做什么)$/,
    ].some((pattern) => pattern.test(query));
  }

  private isProvidedTextTask(query: string) {
    const trimmed = query.trim();

    return [
      /^(帮我)?(润色|改写|优化|扩写|缩写|翻译|总结|摘要|提炼)(一下)?[:：\s]/,
      /^把(下面|以下|这段|这句话|这些内容).*(翻译|润色|改写|优化|总结|摘要|提炼)/,
      /^请(润色|改写|优化|翻译|总结|摘要|提炼)/,
    ].some((pattern) => pattern.test(trimmed));
  }

  private isMemoryRecall(query: string) {
    return [
      /你(还)?记得.*我/,
      /我之前(说|提|告诉)过/,
      /我的(偏好|喜好|习惯|信息|目标|需求)/,
      /关于我.*记住/,
      /你知道我.*吗/,
    ].some((pattern) => pattern.test(query));
  }

  /** 用户明确要求记住或保存个人信息时，不应进入知识库检索分支。 */
  private isMemoryStatement(query: string) {
    return [
      /^(请)?(你)?(记住|记下|记录|保存)(一下)?(?:[:：，,\s]+)?(?=.+)/,
      /^我(是|叫|喜欢|不喜欢|偏好|希望|需要|想要|正在|目前|现在|负责)/,
      /^我的(偏好|目标|习惯|需求)[:：]/,
    ].some((pattern) => pattern.test(query.trim()));
  }

  private detectProvidedTextIntent(query: string): QueryIntentType {
    if (/翻译/.test(query)) return 'translation';
    if (/总结|摘要|提炼/.test(query)) return 'summarization';
    return 'writing';
  }

  private requiresKnowledgeBase(query: string) {
    return [
      /知识库/,
      /上传(的)?(文档|文件|资料)/,
      /(文档|文件|资料)(里|中|里面|内容)/,
      /(引用|证据|来源|出处)/,
      /(公司|企业|内部).*(制度|流程|政策|规范|规定)/,
      /(报销|请假|考勤|合同|项目|客户|员工).*(制度|流程|政策|规定|内容|信息)/,
    ].some((pattern) => pattern.test(query));
  }

  private requiresMcpLookup(query: string) {
    return (
      /\d{8,32}/u.test(query) &&
      /用户|会员|vip|客户|账号|user|member|customer|account/iu.test(query)
    );
  }

  private createLlm() {
    if (!this.config.enabled) return null;

    if (!this.config.apiKey) {
      this.logger.warn(
        '未配置 ANSWER_LLM_API_KEY，Query Intent Router 使用规则兜底',
      );
      return null;
    }

    return registerPromptBudget(
      new ChatOpenAI({
        apiKey: this.config.apiKey,
        model: process.env.QA_FAST_MODEL?.trim() || this.config.model,
        maxTokens: this.promptBudget.outputTokens,
        temperature: 0,
        configuration: {
          baseURL: this.config.baseUrl,
        },
      }),
      this.promptBudget,
    );
  }

  private normalizeStructuredIntent(
    parsed: QueryIntentStructuredOutput | Record<string, unknown> | null,
  ): QueryIntent | null {
    if (!parsed || typeof parsed !== 'object') return null;
    const needsRetrieval = parsed.needsRetrieval;
    const intent = parsed.intent;
    if (typeof needsRetrieval !== 'boolean') return null;
    if (typeof intent !== 'string' || !this.isAllowedIntent(intent)) {
      return null;
    }

    const reason =
      typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim()
        : needsRetrieval
          ? 'structured_router_requires_retrieval'
          : 'structured_router_direct_answer';
    const rewrittenQuery =
      typeof parsed.rewrittenQuery === 'string'
        ? parsed.rewrittenQuery.trim()
        : '';

    return {
      needsRetrieval,
      intent,
      reason,
      ...(needsRetrieval && rewrittenQuery ? { rewrittenQuery } : {}),
    };
  }

  private isAllowedIntent(intent: string): intent is QueryIntentType {
    return this.allowedIntents.has(intent as QueryIntentType);
  }

  private fallbackRetrievalIntent(query: string, reason: string): QueryIntent {
    return {
      needsRetrieval: true,
      intent: 'ambiguous',
      reason,
      rewrittenQuery: query,
    };
  }
}
