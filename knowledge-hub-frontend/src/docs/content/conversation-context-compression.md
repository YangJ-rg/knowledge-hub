# 会话上下文与按需压缩

## 上下文组成 {#context-parts}

最终输入包括系统提示词、Skill 约束、当前问题、会话摘要与历史消息、短时和长期记忆，以及本轮已生成的检索证据和工具结果。

## 请求流程 {#request-flow}

加载历史 → 独立问题改写 → 意图解析与检索、工具执行 → 组装实际回答消息 → 统一检查输入预算 → 未超限直接调用；超限先压缩历史并复算，仍超限则减少可选记忆及完整的低优先级证据条目，必要内容仍超限时返回拆分任务提示。

不再区分软阈值和硬阈值，回答保存后不触发会话压缩。正常最终回答仅执行一次完整输入检查；压缩后必须复算。改写、意图解析、Planner、Judge 和摘要等前置模型调用分别检查自己的实际输入，不能等最终回答时才检查。

## Token 预算 {#token-budget}

```text
实际输入 Token + 输出上限 + 安全余量 <= 模型窗口
```

| 配置 | 默认值 | 作用 |
| --- | --- | --- |
| CHAT_CONTEXT_ENABLED | true | 加载会话历史及按需压缩 |
| CHAT_CONTEXT_MODEL_WINDOW_TOKENS | 32768 | 模型窗口，多个调用模型不同时按最小适用窗口配置 |
| CHAT_CONTEXT_OUTPUT_RESERVE_TOKENS | 4096 | 输出预留，同时设置模型实际输出上限 |
| CHAT_CONTEXT_SAFETY_MARGIN_TOKENS | 2048 | tokenizer 和协议差异余量 |
| CHAT_CONTEXT_RECENT_TURNS | 6 | 摘要时保留的最近原文轮数 |

系统提示词、检索资料按实际消息计数，不再使用固定预留。旧的 SYSTEM_RESERVE、RAG_RESERVE、SOFT_THRESHOLD_RATIO、HARD_THRESHOLD_RATIO、TARGET_RATIO 配置不再使用。配置须至少留下 256 Token 输入空间。

使用 cl100k_base 估算序列化消息、结构化输出 schema 及消息开销，并非供应商精确计费 Token。模型窗口和输出配置必须与实际模型匹配。

## 消息顺序 {#message-order}

使用 sequenceNo 排序，以 coveredThroughSequence 区分已摘要与未摘要消息。保留系统规则、当前问题和 Skill 约束，不对工具 JSON 进行任意字符截断；单条必要证据过大时拒绝生成。

## 摘要快照 {#snapshot}

只有最终输入超限且旧消息超过最近保留轮数时才尝试生成摘要。历史按摘要模型输入预算分批处理，全部成功后保存快照版本和覆盖序号。模型不可用或摘要失败时，缩减本轮可选历史后复算；数据库原始消息保留。摘要属于有损上下文，不能代替企业事实证据。

## 问题改写 {#query-rewrite}

加载阶段保留完整回答历史，改写器仅使用其自身预算能容纳的历史部分。改写和最终回答分别检查输入，二者不是重复的同一次检查。

## SSE 与观测 {#sse-observability}

压缩过程发送 context_compressing/context_ready 状态，compression.phase 为 started/completed/failed，reason 统一为 prompt_budget。回答保存后不再发送摘要压缩事件。加载阶段 stats.budgetChecked=false 表示尚未检查最终回答输入，estimatedTokens=0 不代表实际输入为零。最终生成日志记录输入估算、输出上限、安全余量、模型窗口等数值，不记录提示词正文。
