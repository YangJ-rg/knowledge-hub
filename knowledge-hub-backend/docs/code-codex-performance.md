# 代码库 Codex 问答性能策略

代码库模式采用“静态索引预筛选 → Codex 只读分析”的流程。静态索引只负责导航和缩小搜索范围，正常成功路径下所有最终答案（包括统计、清单和精确标识符问题）都由 Codex 基于源码核验后生成：

```mermaid
flowchart TD
  Q[用户问题] --> I[读取已同步代码静态索引]
  I --> H[提取最多12个高相关源码候选]
  H --> K{仓库版本+问题缓存命中?}
  K -->|是| R[直接返回缓存回答]
  K -->|否| X[Codex 在只读项目目录核验候选并回答]
  X --> S[按仓库 sourceRevision 缓存]
  S --> R
```

## 配置

项目根目录 `.env` 中的默认值如下：

```dotenv
CODEX_TIMEOUT_MS=90000
CODEX_CACHE_TTL_MS=300000
CODEX_CACHE_MAX_ENTRIES=100
```

- 缓存键由 `repositoryId + sourceRevision + commitSha + 规范化问题` 组成。同步成功后 `sourceRevision` 递增，旧答案自动失效。
- 缓存是进程内 LRU，适用于单实例部署；多实例部署时应将同样的键迁移到共享 Redis。
- `CODEX_TIMEOUT_MS` 可按网络和模型情况调整，建议 60~90 秒；超时只终止当前 Codex 子进程，不影响代码库索引。
- `CODEX_MODEL` 保持可配置，若服务商提供更快模型可直接修改环境变量，无需改代码。

## 关键实现

- `src/code/code-ask.service.ts`：调用静态检索并生成 Codex 导航候选；不直接生成最终答案。
- `src/code/code-retrieval.service.ts`：扫描当前仓库全部符号并计算精确标识符出现次数、文件数和符号数。
- `src/code/code-direct-answer.service.ts`：构造候选提示、执行只读 `codex exec`、按仓库版本缓存成功回答、处理超时和取消。
- `src/retrieval/document-ask.service.ts`：SSE 先发送阶段状态；前端同时显示“已处理 xx 秒”，因此模型尚未返回时用户也能看到进度。

## 性能边界

所有问题都调用 Codex，统计/清单问题也必须由 Codex 遍历源码并核验结果。静态索引仅提供候选路径、符号和代码片段，减少 Codex 的冷启动搜索时间；重复问题会命中缓存。缓存不会保存取消、超时或失败的回答。
