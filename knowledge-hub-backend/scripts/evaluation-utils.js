const fs = require('node:fs');
const path = require('node:path');
// CLI 同样复用评估模块的确定性指标，避免页面运行和 pnpm eval:run 的评分口径漂移。
// sync 脚本由 node 直接执行，因此在这里注册 TS 运行时，而不是要求调用者换命令。
require('ts-node/register/transpile-only');
require('tsconfig-paths/register');
const {
  EvaluationMetricsService,
} = require('../src/evaluation/evaluation-metrics.service');
const metrics = new EvaluationMetricsService();

// 与同步脚本和运行脚本共用的默认 Dataset 名称。环境变量可覆盖它，便于隔离
// development、staging、production 或某次专项回归的黄金集。
const DEFAULT_DATASET = 'knowledge-hub-rag-golden';

/**
 * 读取 JSONL 黄金集。
 *
 * JSONL 的“每行一个 JSON 对象”形式使 Git diff 可聚焦到单个用例，也便于增量维护。
 * 参数优先级：显式传参 > RAG_EVAL_DATASET_FILE > 当前工作目录/evals/rag-golden.jsonl。
 */
function readGoldenDataset(file = process.env.RAG_EVAL_DATASET_FILE) {
  const target = path.resolve(
    file || path.join(process.cwd(), 'evals/rag-golden.jsonl'),
  );
  return fs
    .readFileSync(target, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        // 错误带上物理文件和行号，维护者可直接跳到对应的错误用例，而不用猜测
        // 是哪一个 JSON 对象格式有问题。
        throw new Error(
          `Invalid JSONL at ${target}:${index + 1}: ${error.message}`,
        );
      }
    });
}

/**
 * 统一确定性指标中的文本比较口径：忽略大小写和所有空白。
 *
 * 它刻意不做分词、同义词扩展或语义匹配：这些指标应保持可重复、可解释；
 * “意思对但措辞不同”的判断交给 LLM Judge 或人工复核。
 */
/**
 * 计算“关键答案词召回率”。
 *
 * 例：期望 ["30 分钟", "补卡说明"]，实际答案仅含前者，则为 1 / 2 = 0.5。
 * 空 answerTerms 表示该题不使用关键词判卷（常见于无答案题），按 1 计，避免它
 * 因不存在应检查的关键词而拖低总平均值。
 */
function answerTermRecall(output, expected) {
  return metrics.answerTermRecall(output, expected);
}

/**
 * 计算“预期文档召回率”。
 *
 * 这里检查的是最终返回 citations 的 documentTitle，而不是检索中间候选：它衡量
 * 用户最终看到的证据是否包含人工指定文档。标题比较只忽略大小写和空白，不把
 * 不同标题当同义词。空 documentTitles 同样表示该题不检查此项，按 1 计。
 */
function documentRecall(output, expected) {
  return metrics.documentRecall(output, expected);
}

function meanReciprocalRankAt10(output, expected) {
  return metrics.meanReciprocalRankAt10(output, expected);
}

function normalizedDiscountedCumulativeGainAt10(output, expected) {
  return metrics.normalizedDiscountedCumulativeGainAt10(output, expected);
}

/**
 * 验证回答文本中的 [n] 引用编号能否在结构化 citations 数组中找到。
 *
 * Direct 问题不应强行附知识库引用；已经因证据不足拒答的问题也不应伪造引用，
 * 两类场景要求答案中完全没有 [n]。其余 RAG 回答必须至少有一个编号，且每个
 * 编号都必须出现在 citations[].index 中，防止模型编造 [99] 之类的假引用。
 */
function citationIndexValidity(output, expected) {
  return metrics.citationIndexValidity(output, expected);
}

/**
 * 判断拒答行为是否符合黄金标签。
 *
 * `insufficientEvidence=true` 既表示“应拒答且确实拒答”，也能发现“明明有证据却
 * 误拒答”的问题；返回 0 或 1，便于后续按样本取平均。
 */
function refusalAccuracy(output, expected) {
  return metrics.refusalAccuracy(output, expected);
}

// 所有发布门禁均使用算术平均，而非最低分或加权平均。高风险题的逐题强校验
// 应由黄金集筛选、人工复核或 CI 额外策略完成，不能只依赖这一平均值。
function mean(values) {
  return metrics.mean(values);
}

module.exports = {
  DEFAULT_DATASET,
  answerTermRecall,
  citationIndexValidity,
  documentRecall,
  mean,
  meanReciprocalRankAt10,
  normalizedDiscountedCumulativeGainAt10,
  readGoldenDataset,
  refusalAccuracy,
};
