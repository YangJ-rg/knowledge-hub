import { ChatPromptTemplate } from '@langchain/core/prompts';
import type { RunnableConfig } from '@langchain/core/runnables';
import { ChatOpenAI } from '@langchain/openai';
import { promptBudgetFor } from './token-budget';

export async function invokeStructuredPrompt<
  Output extends Record<string, unknown>,
>(
  llm: ChatOpenAI,
  prompt: ChatPromptTemplate,
  schema: Record<string, unknown>,
  name: string,
  input: Record<string, unknown>,
  options?: RunnableConfig,
): Promise<Output> {
  const budget = promptBudgetFor(llm);
  if (budget) budget.assertMessages(await prompt.formatMessages(input), schema);
  const structuredLlm = llm.withStructuredOutput<Output>(schema, { name });
  const chain = prompt.pipe(structuredLlm);

  return chain.invoke(input, options);
}
