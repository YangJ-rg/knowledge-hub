<script setup>
import { MessagesSquare, Zap, Timer, CircleCheck, Info } from '@lucide/vue';
import AgentOutput from './AgentOutput.vue';
import { outputMetrics, findTurn, timingSummary, latencyClass } from '../lib/logReport';
import { ref, shallowRef, computed, onMounted, watch } from 'vue';
import { Refresh, Search, CopyDocument } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus';
import { useLatestRequest, requestJson } from '../lib/requests';
import { stageNames } from '../lib/stageNames';

function auditStatusLabel(status) {
  return (
    {
      started: '处理中',
      completed: '已完成',
      blocked: '已拦截',
      failed: '失败',
      aborted: '已中止',
    }[status] || status
  );
}

function auditStatusType(status) {
  return status === 'completed'
    ? 'success'
    : status === 'started'
      ? 'primary'
      : status === 'aborted'
        ? 'info'
        : 'danger';
}

function formatDateTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '-'
    : new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(date);
}

const defaults = () => ({
  requestId: '',
  sessionId: '',
  keyword: '',
  date: new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date()),
});
const filters = ref(defaults());
const applied = ref({ ...filters.value });
const page = ref(1);
const size = ref(10);
const logs = ref([]);
const total = ref(0);
const summary = ref(null);
const p95 = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(2) + ' 秒');
const performanceCards = computed(() => {
  const data = summary.value;
  if (!data) return [];
  const samples = (count) => (count ? count + ' 条有效样本' : '暂无有效样本');
  return [
    { label: '问答请求数', icon: MessagesSquare, tone: 'blue', value: data.count, note: '筛选范围内的流式问答' },
    { label: '首字耗时 P95', icon: Zap, tone: 'purple', value: p95(data.firstTextP95Ms), note: samples(data.firstTextCount) },
    { label: '总耗时 P95', icon: Timer, tone: 'orange', value: p95(data.p95Ms), note: samples(data.timedCount) },
    {
      label: '10 秒内完成率', icon: CircleCheck, tone: 'green',
      value: data.within10s == null ? '—' : (data.within10s * 100).toFixed(1) + '%',
      note: samples(data.timedCount),
    },
  ];
});
const loading = ref(false);
const error = ref('');
const selected = shallowRef(null);
const slowOnly = ref(false);
let summaryScope;
let summaryVersion;
const open = ref(false);
const latest = useLatestRequest();
const seconds = (ms) => (ms == null ? '—' : (ms / 1000).toFixed(3));
const stages = computed(() =>
  [...(selected.value?.metadata?.stages ?? [])].sort((a, b) => a.offsetMs - b.offsetMs),
);
const duration = computed(() =>
  Math.max(1, selected.value?.latencyMs ?? 0, ...stages.value.map((s) => s.offsetMs + s.durationMs)),
);
const pct = (ms) => (ms / duration.value) * 100 + '%';

async function load(reuse = false) {
  const signal = latest();
  loading.value = true;
  error.value = '';
  const params = new URLSearchParams({ page: page.value, pageSize: size.value });
  for (const [key, value] of Object.entries(applied.value)) {
    if (value?.trim()) params.set(key, value.trim());
  }
  if (slowOnly.value) params.set('slowOnly', 'true');
  const scope = applied.value;
  const canReuse = reuse && summary.value && summaryScope === scope;
  if (canReuse && summaryVersion) params.set('summaryVersion', summaryVersion);
  try {
    const data = await requestJson('/api/security/agent-audit-logs?' + params, { signal });
    if (signal.aborted) return;
    if (!canReuse || data.summary) summary.value = data.summary ?? null;
    summaryScope = scope;
    summaryVersion = data.summaryVersion;
    const lastPage = Math.max(1, Math.ceil(data.total / size.value));
    if (page.value > lastPage) page.value = lastPage;
    logs.value = data.items;
    total.value = data.total;
  } catch (e) {
    if (signal.aborted) return;
    summary.value = null;
    logs.value = [];
    total.value = 0;
    error.value = e.message;
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}
function query() {
  applied.value = { ...filters.value };
  page.value = 1;
}
function toggleSlow(value) {
  slowOnly.value = value;
  applied.value = { ...applied.value };
  page.value = 1;
}
function reset() {
  slowOnly.value = false;
  filters.value = defaults();
  query();
}
const detailRequest = useLatestRequest();
const history = ref([]);
const historyError = ref('');
const historyOpen = ref(false);
const traceUrl = ref('');
// 导出仅使用服务端日志，避免把会话历史补全的正文写入下载文件。
const original = shallowRef(null);
const rawOpen = ref(false);
const raw = computed(() => JSON.stringify(
  original.value,
  (key, value) =>
    /^(ticket|authorization|cookie|password|api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|secret)$/i.test(key)
      ? '[REDACTED]' : value,
  2,
));
const meta = computed(() => selected.value?.metadata ?? {});
const calls = computed(() => (meta.value.calls?.length ? meta.value.calls : (meta.value.mcpCalls ?? [])));
const timing = computed(() =>
  timingSummary(calls.value, meta.value, selected.value?.latencyMs, selected.value?.toolCallCount),
);
const toolStages = new Set(['keyword_search', 'semantic_search', 'graph_search', 'mcp.call']);
const onlyErrors = ref(false);
const visibleSteps = computed(() =>
  timing.value.steps.filter((step) => {
    if (onlyErrors.value) return ['blocked', 'aborted', 'failed'].includes(step.call?.status ?? step.status);
    if (!Number.isFinite(step.ms) || step.ms <= 0) return false;
    if (step.gap && step.label === '未记录区间') return false;
    return Boolean(step.call) || toolStages.has(step.name) || step.ms > 2000;
  }),
);
const longest = computed(() => visibleSteps.value.reduce((best, step) =>
  !step.gap && step.ms > 2000 && (!best || step.ms > best.ms) ? step : best, null));
const intentStage = computed(() => timing.value.steps.find(step => step.intentCoverage));
const intentStats = computed(() => {
  const data = intentStage.value?.intentCoverage;
  if (!data) return null;
  return {
    '修复前覆盖率': data.intent_coverage == null ? '无可核对要求' : (data.intent_coverage * 100).toFixed(1) + '%',
    '遗漏动作 / 对象 / 输出约束': [data.missing_action_count, data.missing_entity_count, data.missing_constraint_count].join(' / '),
    '本地修复': data.intent_rule_repair ? '是' : '否',
    '模型补充解析': data.intent_llm_repair ? '已尝试' : '未调用',
    '校验耗时': data.intent_validation_ms + ' ms',
    '模型修复耗时': data.intent_repair_ms + ' ms',
    '检查结果': data.intent_complete ? '已覆盖明确要求' : '需确认或沿用原问题',
  };
});
const textTime = computed(() => timing.value.text);
const outputStats = computed(() => outputMetrics(meta.value, textTime.value));
const historyRequest = useLatestRequest();
const historyBusy = ref(false);
const moreHistory = ref(true);
const detailBusy = ref(false);
const detailError = ref('');
const auditPath = '/api/security/agent-audit-logs/';
watch(open, (value) => {
  if (!value) {
    detailRequest();
    historyRequest();
    historyOpen.value = false;
  }
});
async function view(item) {
  const signal = detailRequest();
  historyRequest();
  history.value = [];
  historyBusy.value = false;
  moreHistory.value = true;
  historyOpen.value = false;
  historyError.value = '';
  detailError.value = '';
  onlyErrors.value = false;
  traceUrl.value = '';
  selected.value = null;
  original.value = null;
  rawOpen.value = false;
  open.value = true;
  detailBusy.value = true;
  try {
    const row = await requestJson(auditPath + encodeURIComponent(item.id), { signal });
    if (signal.aborted) return;
    original.value = row;
    selected.value = row;
    void loadTrace(signal);
  } catch (e) {
    if (!signal.aborted) detailError.value = e.message;
  } finally {
    if (!signal.aborted) detailBusy.value = false;
  }
}

async function loadHistory() {
  const row = selected.value;
  if (!row?.sessionId || historyBusy.value || !moreHistory.value) return;
  const signal = historyRequest();
  const params = new URLSearchParams({ limit: '30' });
  if (history.value.length) params.set('beforeSequence', history.value[0].sequenceNo);
  historyBusy.value = true;
  historyError.value = '';
  try {
    const messages = await requestJson(
      '/api/chat/sessions/' + encodeURIComponent(row.sessionId) + '/messages?' + params,
      { signal },
    );
    if (signal.aborted) return;
    moreHistory.value = messages.length === 30 && messages[0].sequenceNo > 1;
    history.value = [...messages, ...history.value];
    const { answer, question } = findTurn(row, history.value);
    if (answer) {
      const m = answer.metadata ?? {};
      selected.value = {
        ...row,
        queryPreview: question?.content ?? row.queryPreview,
        metadata: {
          stages: m.stages,
          firstTextMs: m.firstTextMs,
          traceId: m.langfuseTraceId,
          finalOutput: answer.content,
          outputChars: typeof answer.content === 'string' ? Array.from(answer.content).length : undefined,
          usage: m.llm?.usage,
          multiIntent: Boolean(m.multiIntent),
          ...row.metadata,
          ...(row.metadata?.outputTruncated && typeof answer.content === 'string'
            ? { finalOutput: answer.content, outputTruncated: false }
            : {}),
          calls: row.metadata?.calls?.length
            ? row.metadata.calls
            : answer.retrieval?.agent?.rounds?.flatMap((r) =>
                r.steps.map((step) => ({
                  tool: step.tool,
                  input: JSON.stringify(step.arguments ?? step.query, null, 2),
                  output: step.error ?? step.output ?? step.topSnippet ?? JSON.stringify(step.topDocuments),
                  status: step.error ? 'failed' : step.inputRequestId ? 'pending' : 'completed',
                })),
              ),
        },
      };
    }
    if (!row.metadata?.traceId && meta.value.traceId) void loadTrace(signal);
  } catch (e) {
    if (!signal.aborted) historyError.value = e.message;
  } finally {
    if (!signal.aborted) historyBusy.value = false;
  }
}
async function loadTrace(signal) {
  const trace = meta.value.traceId;
  if (trace) {
    try {
      const data = await requestJson('/api/security/agent-audit-logs/trace/' + encodeURIComponent(trace), {
        signal,
      });
      if (!signal.aborted && /^https?:\/\//i.test(data.url)) traceUrl.value = data.url;
    } catch {
      /* Trace ID remains available for manual lookup. */
    }
  }
}
function download() {
  const url = URL.createObjectURL(new Blob([raw.value], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'agent-' + selected.value.id + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function compactId(id) {
  const text = String(id);
  return text.length > 18 ? text.slice(0, 8) + '…' + text.slice(-6) : text;
}

function session(sessionId) {
  slowOnly.value = false;
  filters.value = { ...defaults(), date: '', sessionId };
  query();
}
async function copy(value) {
  try {
    await navigator.clipboard.writeText(value);
    ElMessage.success('已复制');
  } catch {
    ElMessage.warning('复制失败，请手动选择文本');
  }
}
watch([applied, page, size], ([scope], [previous]) => load(scope === previous));
onMounted(() => load());
</script>

<template>
  <section class="system-list-page monitor">
    <header>
      <h2 class="system-list-page-title">Agent 日志监控</h2>
      <el-button :icon="Refresh" :loading="loading" @click="load()">刷新列表</el-button>
    </header>
    <section class="performance" aria-label="问答性能统计">
      <div v-if="summary" v-loading="loading" class="performance-cards">
        <div v-for="card in performanceCards" :key="card.label" class="performance-card" :class="card.tone">
          <div class="performance-icon"><component :is="card.icon" :size="21" aria-hidden="true" /></div>
          <span>{{ card.label }}</span>
          <strong>{{ card.value }}</strong>
          <small>{{ card.note }}</small>
        </div>
      </div>
      <div class="monitor-options">
        <div class="slow-filter">
          <el-switch
            :model-value="slowOnly"
            aria-label="仅看超过 10 秒的已完成问答"
            active-text="仅看慢请求"
            @change="toggleSlow"
          />
          <span>{{ slowOnly ? '按总耗时降序' : '已完成且耗时超过 10 秒' }}</span>
        </div>
        <el-tooltip placement="bottom-end" :show-after="150">
          <template #content>
            耗时和完成率仅统计已完成且有对应计时的问答。<br />
            P95 表示至少 95% 的样本耗时不超过该值。<br />
            样本不足 20 条时，P95 等于该组最大值，仅供参考。
          </template>
          <button type="button" class="stat-help">
            <Info :size="15" aria-hidden="true" />
            <span v-if="summary && [summary.firstTextCount, summary.timedCount].some(n => n > 0 && n < 20)">
              样本不足 20 条，P95 仅供参考
            </span>
            <span v-else>统计说明</span>
          </button>
        </el-tooltip>
      </div>
    </section>
    <form class="filters" @submit.prevent="query">
      <el-input
        v-model="filters.keyword"
        clearable
        :prefix-icon="Search"
        placeholder="问题摘要或用户 ID"
        aria-label="问题摘要或用户 ID"
      />
      <el-input v-model="filters.requestId" clearable placeholder="请求 ID" aria-label="请求 ID" />
      <el-input v-model="filters.sessionId" clearable placeholder="会话 ID" aria-label="会话 ID" />
      <el-date-picker
        v-model="filters.date"
        type="date"
        value-format="YYYY-MM-DD"
        placeholder="全部日期"
        aria-label="请求日期（北京时间）"
      />
      <div class="filter-buttons">
        <el-button type="primary" native-type="submit">查询</el-button>
        <el-button @click="reset">重置</el-button>
      </div>
    </form>
    <el-alert v-if="error" type="error" :title="error" :closable="false" />
    <el-table
      v-loading="loading"
      :data="logs"
      class="system-data-table monitor-table"
      row-key="id"
      empty-text="暂无匹配日志"
    >
      <el-table-column label="请求时间（北京时间）" width="183">
        <template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template>
      </el-table-column>
      <el-table-column label="本轮提问" min-width="240" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="query-text">{{ row.queryPreview || '—' }}</span>
        </template>
      </el-table-column>
      <el-table-column label="请求 ID" width="180">
        <template #default="{ row }">
          <div class="id-cell">
            <el-tooltip :content="String(row.id)" placement="top">
              <button class="id-link" @click="view(row)">{{ compactId(row.id) }}</button>
            </el-tooltip>
            <button class="copy-id" aria-label="复制请求 ID" title="复制请求 ID" @click="copy(String(row.id))">
              <el-icon><CopyDocument /></el-icon>
            </button>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="会话 ID" width="210">
        <template #default="{ row }">
          <div v-if="row.sessionId" class="id-cell">
            <el-tooltip :content="String(row.sessionId)" placement="top">
              <button class="id-link" @click="session(row.sessionId)">{{ compactId(row.sessionId) }}</button>
            </el-tooltip>
            <button class="copy-id" aria-label="复制会话 ID" title="复制会话 ID" @click="copy(String(row.sessionId))">
              <el-icon><CopyDocument /></el-icon>
            </button>
          </div>
          <span v-else>—</span>
        </template>
      </el-table-column>
      <el-table-column label="总耗时（秒）" width="118" align="right">
        <template #default="{ row }">
          <span :class="{ 'very-slow': row.latencyMs > 10000 }">{{ seconds(row.latencyMs) }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="toolCallCount" label="工具数" width="78" align="center" />
      <el-table-column label="报告" fixed="right" width="100" align="center">
        <template #default="{ row }"
          ><el-button link type="primary" @click="view(row)">查看详情</el-button></template
        >
      </el-table-column>
    </el-table>
    <div class="system-pagination">
      <span>共 {{ total }} 条</span>
      <el-pagination
        v-model:current-page="page"
        v-model:page-size="size"
        :page-sizes="[10, 20, 50]"
        :total="total"
        layout="sizes, prev, pager, next, jumper"
        @size-change="page = 1"
      />
    </div>
    <el-drawer v-model="open" title="请求详情" size="min(1050px, 100%)" append-to-body>
      <p v-if="detailBusy">正在加载请求详情…</p>
      <p v-if="detailError" role="alert">{{ detailError }}</p>
      <article v-if="selected" class="report">
        <el-button type="primary" link @click="open = false">← 返回运行列表</el-button>
        <header>
          <h3>请求 {{ selected.id }}</h3>
          <el-tag :type="auditStatusType(selected.status)">{{ auditStatusLabel(selected.status) }}</el-tag>
        </header>
        <p>
          {{ formatDateTime(selected.createdAt) }} · {{ selected.modelName || '模型未记录' }} ·
          {{ selected.toolCallCount }} 次工具调用 · {{ selected.mcpToolCallCount }} 次 MCP 调用
        </p>
        <div class="metrics">
          <div
            v-for="(ms, label) in {
              总耗时: selected.latencyMs,
              发出工具前等待: timing.before,
              '工具执行（去重）': timing.wait,
              首字耗时: meta.firstTextMs,
              首字至末字: textTime,
            }"
            :key="label"
          >
            {{ label }}<strong>{{ seconds(ms) }}{{ ms == null ? '' : ' 秒' }}</strong>
          </div>
        </div>
        <nav class="actions">
          <el-button link type="primary" @click="download">下载原始 JSON</el-button>
          <a v-if="traceUrl" :href="traceUrl" target="_blank" rel="noopener noreferrer"
            >在 Langfuse 查看本次 Trace</a
          >
          <span v-else>暂无 Trace 链接</span>
          <el-button
            link
            type="primary"
            :disabled="!selected.sessionId"
            @click="
              historyOpen = true;
              if (!history.length) loadHistory();
            "
            >会话历史记录</el-button
          >
        </nav>

        <details :key="selected.id" @toggle="rawOpen = $event.target.open">
          <summary>展开原始 JSON</summary>
          <pre v-if="rawOpen">{{ raw }}</pre>
        </details>
        <h3>运行明细</h3>
        <b>本轮提问</b>
        <p class="question">{{ selected.queryPreview || '暂无提问摘要' }}</p>
        <p class="timing-note">
          <el-checkbox v-model="onlyErrors">仅查看异常</el-checkbox>
          <span v-if="!onlyErrors">除工具调用外，仅显示步骤耗时超过 2 秒的记录。</span>
        </p>
        <table class="steps">
          <thead>
            <tr>
              <th>日志步骤</th>
              <th>实际动作</th>
              <th>执行状态</th>
              <th>步骤耗时</th>
              <th>调用到回执</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(step, i) in visibleSteps" :key="selected.id + '-' + onlyErrors + '-' + i">
              <td>{{ i + 1 }}</td>
              <td>
                {{ step.label }}
                <el-tag v-if="step === longest" size="small" type="warning" title="当前可见步骤中扣除重叠后耗时最长，排除收尾空档">耗时最长</el-tag>
                <span v-if="step.final && step.label !== '最终输出'"> · 最终输出</span>
                <p v-if="step.overlap">与前序步骤重叠 {{ seconds(step.overlap) }} 秒</p>
                <details v-if="step.intentCoverage">
                  <summary>查看意图覆盖情况</summary>
                  <dl>
                    <template v-for="(value, label) in intentStats" :key="label">
                      <dt>{{ label }}</dt><dd>{{ value }}</dd>
                    </template>
                  </dl>
                </details>
                <details v-if="step.call">
                  <summary>输入 / 输出</summary>
                  输入
                  <pre>{{ step.call.input ?? '未记录' }}</pre>
                  输出
                  <pre>{{ step.call.output ?? step.call.error ?? '未记录' }}</pre>
                </details>
                <AgentOutput
                  v-if="step.final"
                  :output-stats="outputStats"
                  :meta="meta"
                  :selected="selected"
                />
              </td>
              <td>
                {{
                  step.call
                    ? step.call.status === 'completed'
                      ? '已收到回执'
                      : step.call.status === 'pending'
                        ? '待补充参数'
                        : auditStatusLabel(step.call.status)
                    : step.gap
                      ? '—'
                      : step.status
                        ? auditStatusLabel(step.status)
                        : step.final && meta.finalOutput
                          ? '文本事件'
                          : '已记录'
                }}
              </td>
              <td :class="latencyClass(step.ms)">{{ seconds(step.ms) }}{{ step.ms == null ? '' : ' 秒' }}</td>
              <td>{{ seconds(step.call?.receiptMs) }}{{ step.call?.receiptMs == null ? '' : ' 秒' }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!onlyErrors && !visibleSteps.length" class="question">暂无符合显示条件的计时步骤</p>
        <p v-if="onlyErrors && !visibleSteps.length">{{ selected.errorMessage || '暂无异常步骤' }}</p>
        <AgentOutput
          v-if="!onlyErrors && !visibleSteps.some((step) => step.final)"
          :key="selected.id"
          :output-stats="outputStats"
          :meta="meta"
          :selected="selected"
        />
        <details v-if="!onlyErrors && intentStats && !visibleSteps.includes(intentStage)">
          <summary>查看意图覆盖情况</summary>
          <dl>
            <template v-for="(value, label) in intentStats" :key="label">
              <dt>{{ label }}</dt><dd>{{ value }}</dd>
            </template>
          </dl>
        </details>
        <details>
          <summary>请求信息与风险信号</summary>
          <dl>
            <template
              v-for="(id, label) in {
                '请求 ID': selected.id,
                '会话 ID': selected.sessionId,
                '用户 ID': selected.userId,
                'Trace ID': selected.metadata?.traceId,
              }"
              :key="label"
            >
              <dt v-if="id">{{ label }}</dt>
              <dd v-if="id">
                {{ id }}
                <el-button
                  link
                  type="primary"
                  :icon="CopyDocument"
                  :aria-label="'复制' + label"
                  @click="copy(id)"
                />
              </dd>
            </template>
            <dt>请求时间</dt>
            <dd>{{ formatDateTime(selected.createdAt) }}（北京时间）</dd>
            <dt>模型</dt>
            <dd>{{ selected.modelName || '—' }}</dd>
            <dt>检索计划</dt>
            <dd>{{ selected.retrievalPlan || '—' }} · 召回 {{ selected.retrievalCount }} 条</dd>
            <dt>风险等级</dt>
            <dd>{{ selected.riskLevel }} {{ selected.riskSignals?.join('、') }}</dd>
          </dl>
        </details>
        <el-alert
          v-if="selected.errorMessage || selected.errorCode"
          :title="selected.errorMessage || selected.errorCode"
          :closable="false"
          type="error"
        />
        <template v-if="selected.metadata?.mcpCalls?.length">
          <h3>MCP 调用明细</h3>
          <el-table :data="selected.metadata.mcpCalls" class="system-data-table">
            <el-table-column label="服务" prop="service" />
            <el-table-column label="工具" prop="tool" />
            <el-table-column label="回执状态"
              ><template #default="{ row }">{{ auditStatusLabel(row.status) }}</template></el-table-column
            >
          </el-table>
        </template>
        <h3>执行时间线</h3>
        <template v-if="stages.length">
          <div class="line legend">
            <span>日志步骤</span><span>相对请求开始时间（秒）</span><span>耗时（秒）</span>
          </div>
          <div v-for="(stage, i) in stages" :key="i" class="line">
            <span :title="stage.name">{{ stageNames[stage.name] || stage.name }}</span>
            <div class="track" :title="'开始于 ' + seconds(stage.offsetMs) + ' 秒'">
              <i :style="{ left: pct(stage.offsetMs), width: pct(stage.durationMs) }" />
            </div>
            <span>{{ seconds(stage.durationMs) }}</span>
          </div>
          <div class="line scale">
            <span />
            <div>
              <span>0</span><span>{{ seconds(duration / 2) }}</span
              ><span>{{ seconds(duration) }}</span>
            </div>
          </div>
        </template>
        <p v-else class="question">该请求暂无阶段耗时记录</p>
      </article>
    </el-drawer>
    <el-drawer v-model="historyOpen" title="会话历史记录" append-to-body size="min(740px,100%)">
      <p v-if="historyError" role="alert">{{ historyError }}</p>
      <el-button v-if="moreHistory" :loading="historyBusy" @click="loadHistory">{{
        historyError ? '重试' : '加载更早记录'
      }}</el-button>
      <p v-if="!moreHistory && !history.length">暂无会话记录</p>
      <section v-for="m in history" :key="m.id">
        <b>{{ m.role === 'user' ? '用户' : '智能助手' }} · {{ formatDateTime(m.createdAt) }}</b>
        <pre>{{ m.content }}</pre>
      </section>
    </el-drawer>
  </section>
</template>
<style scoped>
.monitor {
  overflow: auto;
  font-variant-numeric: tabular-nums;
}
header,
.scale div {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.monitor > header { padding: 16px 0; }
.monitor h2 { padding: 0; color: #192f50; font-size: 20px; }
.monitor > header .el-button, .filters .el-button { border-radius: 8px; }
.performance-cards {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}
.performance-card {
  --accent: #2876ed;
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 6px;
  padding: 15px 18px;
  border: 1px solid #e3eaf4;
  border-radius: 13px;
  color: #50647e;
  font-size: 14px;
  background: linear-gradient(115deg, color-mix(in srgb, var(--accent) 5%, white), white);
}
.performance-card.purple { --accent: #7856de; }
.performance-card.orange { --accent: #df791e; }
.performance-card.green { --accent: #04977c; }
.performance-icon {
  grid-area: 1 / 2 / 3 / 3;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, white);
}
.performance-card strong {
  color: #172c49;
  font-size: 26px;
  line-height: 1.2;
  overflow-wrap: anywhere;
}
.performance-card small { grid-column: 1 / -1; color: #6b7d95; font-size: 12px; }
.monitor-options, .slow-filter, .stat-help, .filter-buttons, .id-cell {
  display: flex;
  align-items: center;
  gap: 10px;
}
.monitor-options, .slow-filter {
  flex-wrap: wrap;
  color: #697a91;
  font-size: 12px;
  row-gap: 4px;
}
.monitor-options { justify-content: space-between; margin: 10px 0; }
.stat-help, .copy-id, .id-link {
  background: none;
  border: 0;
  padding: 0;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.stat-help { gap: 5px; }
.filters {
  display: grid;
  grid-template-columns: 1.4fr 1fr 1fr 155px auto;
  gap: 10px;
  margin-bottom: 14px;
}
.filters :deep(.el-input__wrapper) { border-radius: 8px; min-height: 36px; }
.filters :deep(.el-date-editor) { width: 100%; height: 36px; }
.filter-buttons .el-button { margin: 0; height: 36px; }
.monitor-table :deep(.el-table__body-wrapper td.el-table__cell) {
  height: 50px;
  padding: 8px 0;
  font-size: 13px;
}
.monitor-table :deep(th.el-table__cell) { font-size: 13px; color: #51627c; }
.query-text { color: #203651; font-weight: 500; }
.id-cell { gap: 4px; font-size: 12px; }
.id-link {
  color: #316ec2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.id-link:hover { text-decoration: underline; }
.copy-id { flex: none; display: grid; place-items: center; width: 22px; height: 24px; color: #8192a9; }
.copy-id:hover, .stat-help:hover { color: #2068cf; }
.monitor-table .very-slow { background: #fff0ef; padding: 4px 7px; border-radius: 6px; }
@media (max-width: 990px) {
  .performance-cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 600px) {
  .performance-cards { gap: 8px; }
  .performance-card { padding: 12px 8px; font-size: 12px; }
  .performance-card strong { font-size: 19px; }
  .performance-icon { display: none; }
  .filter-buttons { grid-column: 1 / -1; justify-content: flex-end; }
}
.report {
  font-size: 14px;
  color: #243b5a;
  font-variant-numeric: tabular-nums;
}
.report h3 {
  font-size: 16px;
  margin: 20px 0 12px;
}
.report header h3 {
  margin: 0;
}
.question {
  background: #f5f8fc;
  padding: 14px;
  border-radius: 8px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}
dl {
  display: grid;
  grid-template-columns: 88px 1fr;
  gap: 10px;
}
dt,
.legend,
.scale,
.metrics {
  color: #667992;
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.metrics {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  background: #f4f8ff;
  border-radius: 10px;
  margin: 18px 0;
  padding: 16px;
  gap: 12px;
  font-size: 13px;
}
strong {
  display: block;
  margin-top: 6px;
  font-size: 20px;
  color: #243b5a;
}
.line {
  display: grid;
  grid-template-columns: minmax(90px, 26%) 1fr 72px;
  align-items: center;
  gap: 12px;
  padding: 10px 0;
  border-bottom: 1px solid #edf1f7;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.line span:last-child {
  text-align: right;
}
.track {
  position: relative;
  height: 10px;
  background: #eef4fb;
  border-radius: 3px;
  overflow: hidden;
}
.track i {
  position: absolute;
  height: 100%;
  border-radius: 3px;
  background: var(--el-color-primary);
  min-width: 2px;
}
.scale {
  border: 0;
  font-size: 12px;
}
@media (max-width: 1190px) {
  .filters {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}
@media (max-width: 750px) {
  .filters,
  .metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .line {
    gap: 5px;
  }
  .system-pagination {
    overflow: auto;
  }
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: center;
  margin: 15px 0;
}
.actions .el-button {
  margin: 0;
}
:deep(summary),
.actions a {
  cursor: pointer;
  color: var(--el-color-primary);
  padding: 6px 0;
}
:deep(pre),
.question {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
:deep(pre) {
  background: #f4f7fc;
  padding: 14px;
  line-height: 1.6;
  max-height: 420px;
  overflow: auto;
  border-radius: 8px;
}
.steps {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  overflow-wrap: anywhere;
}
.steps th,
.steps td {
  text-align: left;
  border-bottom: 1px solid #e6ecf4;
  padding: 14px 8px;
  vertical-align: top;
}
.steps th {
  background: #f5f8fc;
}
.steps th:nth-child(2) {
  width: 34%;
}
:deep(.output-stats) {
  margin: 6px 0;
  color: #526680;
  font-size: 13px;
  line-height: 1.8;
  font-variant-numeric: tabular-nums;
}
.steps p {
  color: #667992;
}
@media (max-width: 680px) {
  .steps {
    font-size: 12px;
  }
  .steps th:nth-child(2) {
    width: 33%;
  }
  .report h3 {
    overflow-wrap: anywhere;
  }
}
.steps th:nth-child(1) {
  width: 9%;
}
.steps th:nth-child(n + 4),
.steps td:nth-child(n + 4) {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.steps td {
  vertical-align: middle;
}
.steps p {
  margin: 6px 0;
  font-size: 13px;
}
.timing-note {
  font-size: 13px;
  font-weight: 700;
  color: #667992;
}
.slow {
  color: #b45309;
  font-weight: 600;
}
.very-slow {
  color: #dc2626;
  font-weight: 600;
}
</style>
