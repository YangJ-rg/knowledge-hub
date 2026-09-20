const { createHash } = require('node:crypto');
const { DEFAULT_DATASET, readGoldenDataset } = require('./evaluation-utils');

/**
 * `pnpm eval:sync` 的入口。
 *
 * 本地 `evals/rag-golden.jsonl` 才是黄金用例的可审查、可随代码版本管理的来源；
 * Langfuse Dataset 是供 Experiment 读取和展示结果的远端副本。此脚本只做“本地
 * 用例 -> Langfuse Dataset Item”的同步，不调用 RAG，不修改文档索引或线上问答数据。
 */
async function main() {
  // @langfuse/client 使用 ESM 包，因此在 CommonJS 脚本中通过动态 import 加载。
  // 客户端从环境变量读取 Langfuse 的地址和鉴权信息。
  const { LangfuseClient } = await import('@langfuse/client');
  const client = new LangfuseClient();
  // 支持为不同环境/业务线指定不同 Dataset；未设置时使用项目统一默认名称。
  const datasetName = process.env.LANGFUSE_EVAL_DATASET || DEFAULT_DATASET;
  // 默认从当前工作目录的 evals/rag-golden.jsonl 读取，也允许 RAG_EVAL_DATASET_FILE
  // 指向另一份数据集，便于在 CI 或专项回归中复用同一同步逻辑。
  const items = readGoldenDataset();

  try {
    // 只取很小的一页用于“Dataset 是否存在”的探测，避免同步时下载全部远端样本。
    await client.dataset.get(datasetName, { fetchItemsPageSize: 1 });
  } catch {
    // Dataset 不存在时才创建。schemaVersion 表示本项目写入的 Item 元数据结构版本，
    // 以后若字段结构发生不兼容变更，可以据此识别和迁移。
    await client.api.datasets.create({
      name: datasetName,
      description:
        'Knowledge Hub RAG golden dataset used by release evaluation.',
      metadata: { owner: 'knowledge-hub', schemaVersion: 1 },
    });
  }

  for (const item of items) {
    // Langfuse Item ID 不使用随机值，而由“Dataset 名 + 本地用例 id”稳定推导。
    // 因此同一个业务用例在重复同步时保持同一远端身份；改题干或期望值后，历史
    // Experiment 仍可通过 sourceId 关联到同一类问题。
    // 截取 SHA-256 前 32 位只是在 UUID 长度附近得到紧凑且冲突概率极低的 ID，
    // 不是业务安全或加密用途。
    const stableId = createHash('sha256')
      .update(`${datasetName}:${item.id}`)
      .digest('hex')
      .slice(0, 32);
    await client.dataset.createItem({
      id: stableId,
      datasetName,
      // input 会在 `eval:run` 中原样传给 DocumentAskService.ask()；通常包含
      // query、mode、topK 等真实问答入参。
      input: item.input,
      // expectedOutput 不参与回答生成，只供后续确定性 Evaluator 和可选 LLM Judge 判卷。
      expectedOutput: item.expectedOutput,
      // sourceId 保留人类可读的 JSONL id；Langfuse 控制台过滤、定位单题和排查
      // 稳定哈希 ID 时都依赖它。其余 metadata（category、risk 等）透传保存。
      metadata: { ...item.metadata, sourceId: item.id },
    });
  }

  // createItem 等操作可能被客户端缓冲；flush 确保进程退出前请求已经发送完成。
  await client.flush();
  await client.shutdown();
  console.log(
    `Synced ${items.length} items to Langfuse dataset "${datasetName}".`,
  );
}

main().catch((error) => {
  // 只设置 exitCode 而非立即 process.exit()，让已开始的日志输出有机会写完。
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
