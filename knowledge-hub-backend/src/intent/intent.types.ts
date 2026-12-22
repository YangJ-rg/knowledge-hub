import { documentPlanSchema } from '../retrieval/agentic/document-plan';
import { z } from 'zod';
import type {
  AskDocumentResponse,
  AnswerCitation,
} from '../retrieval/types/answer.types';

const common = {
  id: z.string().regex(/^t[1-9][0-9]?$/),
  instruction: z.string().min(1).max(4000),
  sourceText: z.string().min(1).max(4000),
  input: z
    .object({
      text: z.string().max(12000).optional(),
      fromTaskIds: z.array(z.string()).max(5).optional(),
    })
    .strict(),
  dependsOn: z.array(z.string()).max(5),
  includeInFinal: z.boolean(),
};
export const taskSchema = z.discriminatedUnion('type', [
  z
    .object({
      ...common,
      type: z.literal('knowledge_query'),
      retrievalPlan: documentPlanSchema.optional(),
      parameters: z
        .object({ scope: z.enum(['document', 'code']).optional() })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal('business_query'),
      parameters: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal('summarize'),
      parameters: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal('translate'),
      parameters: z
        .object({ targetLanguage: z.string().min(1).max(40) })
        .strict(),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal('write'),
      parameters: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal('general_qa'),
      parameters: z.object({}).strict(),
    })
    .strict(),
  z
    .object({
      ...common,
      type: z.literal('memory_update'),
      parameters: z
        .object({
          scope: z.enum(['session', 'long_term']),
          action: z.enum(['upsert', 'delete', 'clear']),
          key: z.string().max(120).optional(),
        })
        .strict(),
    })
    .strict(),
]);
export const modelPlanSchema = z
  .object({
    tasks: z.array(taskSchema).min(1).max(5),
    outputRequirements: z
      .object({
        language: z.string().max(40).optional(),
        style: z.enum(['brief', 'normal', 'detailed']).optional(),
        format: z.enum(['text', 'list', 'table', 'json']).optional(),
        maxLength: z.number().int().min(1).max(100000).optional(),
        sort: z.enum(['time_asc', 'time_desc']).optional(),
      })
      .strict(),
    clarification: z
      .object({
        question: z.string().min(1).max(1000),
        relatedTaskIds: z.array(z.string()).max(5),
      })
      .strict()
      .nullish(),
  })
  .strict();

// 模型可能显式返回 null。进入校验、补充解析和编排前统一成省略字段。
export const planSchema = modelPlanSchema.transform(
  ({ clarification, ...plan }) => ({
    ...plan,
    ...(clarification ? { clarification } : {}),
  }),
);
export type IntentPlan = z.infer<typeof planSchema>;
export type IntentTask = z.infer<typeof taskSchema>;
export type TaskStatus =
  | 'succeeded'
  | 'failed'
  | 'skipped'
  | 'waiting_input'
  | 'insufficient_evidence';
export interface IntentResult {
  taskId: string;
  status: TaskStatus;
  text: string;
  citations: AnswerCitation[];
  requestId?: string;
  error?: string;
  failureReason?: 'context_budget_exceeded';
  response?: AskDocumentResponse;
  code?: AskDocumentResponse['code'];
  durationMs?: number;
}
export interface IntentBudget {
  toolCalls: number;
  mcpCalls: number;
  maxToolCalls: number;
}
export interface IntentEvent {
  runId: string;
  taskId?: string;
  type?: IntentTask['type'];
  status: string;
  message: string;
}
export interface IntentSummary {
  runId: string;
  status: string;
  plan: IntentPlan;
  results: IntentResult[];
  budget?: IntentBudget;
}
