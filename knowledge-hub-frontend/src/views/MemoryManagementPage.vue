<script setup>
import { onMounted, reactive, ref, watch } from 'vue';
import { SlidersHorizontal, Target, FolderOpen } from '@lucide/vue';
import { useLatestRequest } from '../lib/requests';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  DeleteFilled,
  EditPen,
  InfoFilled,
  Plus,
  Refresh,
  Search,
} from '@element-plus/icons-vue';
import { getCurrentUserContext } from '../lib/userContext';
import AppHeader from '../components/AppHeader.vue';

const memoryTypes = [
  { value: 'preference', label: '偏好', tag: 'primary' },
  { value: 'fact', label: '事实', tag: 'success' },
  { value: 'goal', label: '目标', tag: 'warning' },
  { value: 'project', label: '项目', tag: 'primary' },
  { value: 'event', label: '事件', tag: 'info' },
];

const memoryTypeGuides = [
  {
    value: 'preference',
    label: '偏好',
    description: '用户稳定的表达习惯、工作方式、交互风格和偏好约束。',
    examples: ['我喜欢简洁直接的回答。', '以后帮我写方案时先给结论。'],
  },
  {
    value: 'fact',
    label: '事实',
    description: '和用户本人相关、长期有效的基础信息。',
    examples: ['我是知识库项目的负责人。', '我的常用用户 ID 是 10001。'],
  },
  {
    value: 'goal',
    label: '目标',
    description: '用户当前或长期希望达成的目标、计划和方向。',
    examples: ['我想把知识库系统做成企业内部助手。', '近期目标是提升检索准确率。'],
  },
  {
    value: 'project',
    label: '项目',
    description: '和用户正在推进的项目、系统模块、业务背景相关的信息。',
    examples: ['当前项目叫 knowledge-hub。', '用户记忆用于 AI 问答上下文增强。'],
  },
  {
    value: 'event',
    label: '事件',
    description: '已经发生且未来可能需要回忆的用户行为或阶段性进展。',
    examples: ['用户已完成文档管理模块上传功能。', '用户在 2026-08-15 接入了用户记忆表。'],
  },
];

const starters = [
  { type: 'preference', icon: SlidersHorizontal, label: '回答偏好', text: '请先给出结论，再简要说明原因。' },
  { type: 'goal', icon: Target, label: '学习目标', text: '我正在学习如何搭建 AI 知识库。' },
  { type: 'project', icon: FolderOpen, label: '项目背景', text: '我的项目使用 Vue 和 NestJS。' },
];
const latestRequest = useLatestRequest();
const showIntro = ref(true);
const loadFailed = ref(false);
const memories = ref([]);
const loading = ref(true);
const saving = ref(false);
const dialogVisible = ref(false);
const typeGuideVisible = ref(false);
const keyword = ref('');
const typeFilter = ref('');
const page = ref(1);
const pageSize = ref(10);
const total = ref(0);

const form = reactive({
  memoryType: 'preference',
  content: '',
  summary: '',
  keywordsText: '',
  importance: 0.7,
  confidence: 0.9,
});

const user = getCurrentUserContext();

async function loadMemories() {
  const signal = latestRequest();
  loading.value = true;
  loadFailed.value = false;
  try {
    const params = new URLSearchParams({
      userId: user.id,
      page: String(page.value),
      pageSize: String(pageSize.value),
    });
    if (keyword.value.trim()) params.set('keyword', keyword.value.trim());
    if (typeFilter.value) params.set('type', typeFilter.value);

    const payload = await fetchJson(`/api/memories?${params.toString()}`, { signal });
    if (signal.aborted) return;
    memories.value = Array.isArray(payload.items) ? payload.items : [];
    total.value = Number(payload.total ?? memories.value.length);
    showIntro.value = !total.value && !params.has('keyword') && !params.has('type');
  } catch (err) {
    if (signal.aborted) return;
    loadFailed.value = true;
    ElMessage.error(err instanceof Error ? err.message : '记忆列表加载失败');
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

function resetFilters() {
  keyword.value = '';
  typeFilter.value = '';
  searchMemories();
}

function searchMemories() {
  if (page.value === 1) return loadMemories();
  page.value = 1;
}

function openCreateDialog(example) {
  form.memoryType = example?.type ?? 'preference';
  form.content = example?.text ?? '';
  form.summary = '';
  form.keywordsText = '';
  form.importance = 0.7;
  form.confidence = 0.9;
  dialogVisible.value = true;
}

async function createMemory() {
  const content = form.content.trim();
  if (!content) {
    ElMessage.warning('请填写记忆内容');
    return;
  }

  saving.value = true;
  try {
    await fetchJson('/api/memories', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        userId: user.id,
        memoryType: form.memoryType,
        content,
        summary: form.summary.trim() || undefined,
        keywords: parseKeywords(form.keywordsText),
        importance: Number(form.importance),
        confidence: Number(form.confidence),
      }),
    });
    dialogVisible.value = false;
    ElMessage.success('记忆已保存');
    await searchMemories();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '记忆保存失败');
  } finally {
    saving.value = false;
  }
}

async function deleteMemory(row) {
  try {
    await ElMessageBox.confirm(
      `确定删除这条记忆吗？删除后不会再进入问答上下文。`,
      '删除记忆',
      {
        type: 'warning',
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }

  try {
    await fetchJson(
      `/api/memories/${row.id}?userId=${encodeURIComponent(user.id)}`,
      { method: 'DELETE' },
    );
    ElMessage.success('记忆已删除');
    if (memories.value.length === 1 && page.value > 1) {
      page.value--;
      return;
    }
    await loadMemories();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除记忆失败');
  }
}

function getMemoryTypeMeta(type) {
  return (
    memoryTypes.find((item) => item.value === type) ??
    memoryTypes.find((item) => item.value === 'fact')
  );
}

function parseKeywords(text) {
  return text
    .split(/[,，、\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 20);
}

function formatScore(value) {
  const score = Number(value ?? 0);
  if (!Number.isFinite(score)) return '0%';
  return `${Math.round(score * 100)}%`;
}

function formatDate(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `请求失败：${response.status}`);
  }
  if (response.status === 204) return null;
  return response.json();
}

watch([page, pageSize], () => {
  loadMemories();
});

onMounted(() => {
  loadMemories();
});
</script>

<template>
  <el-container class="app-shell">
    <AppHeader active="memories" />

    <el-main class="memory-main" :class="{ 'is-start': showIntro }">
      <section v-if="showIntro" v-loading="loading" class="memory-start">
        <template v-if="loadFailed">
          <h1>记忆加载失败</h1>
          <el-button type="primary" @click="loadMemories">重新加载</el-button>
        </template>
        <template v-else-if="!loading">
          <svg viewBox="0 0 160 128" width="160" height="128" aria-hidden="true">
            <defs>
              <linearGradient id="memory-cover" x2=".6" y2="1">
                <stop stop-color="#76bcff" />
                <stop offset="1" stop-color="#3169ec" />
              </linearGradient>
            </defs>
            <ellipse cx="80" cy="115" rx="62" ry="7" fill="#deebff" />
            <rect x="48" y="19" width="78" height="90" rx="11" fill="#b9d9ff" transform="rotate(10 87 64)" />
            <rect x="35" y="12" width="80" height="101" rx="12" fill="#285bd8" />
            <rect x="39" y="93" width="76" height="16" rx="8" fill="white" />
            <path d="M47 101h63" stroke="#d5e6ff" stroke-width="3" stroke-linecap="round" />
            <path d="M35 101V23q0-12 12-12h58q10 0 10 10v73H47q-8 0-12 7" fill="url(#memory-cover)" />
            <path d="M49 11v83" stroke="#fff" stroke-opacity=".36" stroke-width="3" />
            <path d="M88 11v27l8-6 8 6V11" fill="#b5f6ed" />
            <path d="M76 36q2 16 17 18-15 2-17 18-2-16-17-18 15-2 17-18" fill="white" />
            <path d="M21 35q1 9 10 10-9 1-10 10-1-9-10-10 9-1 10-10" fill="#76b8ff" />
            <circle cx="119" cy="87" r="23" fill="#27bfb6" stroke="white" stroke-width="5" />
            <path d="M110 87h18m-9-9v18" stroke="white" stroke-width="4" stroke-linecap="round" />
          </svg>
          <h1>希望 AI 记住什么？</h1>
          <p>保存你的偏好、目标或项目背景，让后续回答更贴合你的需求。</p>
          <div class="memory-start-actions">
            <el-button type="primary" size="large" @click="openCreateDialog()">新增记忆</el-button>
            <el-button text :icon="InfoFilled" @click="typeGuideVisible = true">类型说明</el-button>
          </div>
          <div class="memory-examples">
            <span>从示例开始</span>
            <button
              v-for="example in starters"
              :key="example.type"
              type="button"
              :title="example.text"
              @click="openCreateDialog(example)"
            >
              <component :is="example.icon" :size="16" aria-hidden="true" />
              {{ example.label }}
            </button>
          </div>
        </template>
      </section>
      <section v-else class="memory-panel">
        <div class="memory-panel-head">
          <div>
            <h1>用户记忆</h1>
          </div>
          <div class="memory-toolbar-right">
            <el-button text :icon="InfoFilled" @click="typeGuideVisible = true">类型说明</el-button>
            <el-button type="primary" :icon="Plus" @click="openCreateDialog()">新增记忆</el-button>
          </div>
        </div>

        <div class="memory-toolbar">
          <div class="memory-toolbar-left">
            <el-input
              v-model="keyword"
              class="memory-search"
              clearable
              placeholder="搜索记忆内容、摘要"
              :prefix-icon="Search"
              @keyup.enter="searchMemories"
              @clear="searchMemories"
            />
            <el-select
              v-model="typeFilter"
              class="memory-type-filter"
              clearable
              placeholder="记忆类型"
              @change="searchMemories"
            >
              <el-option
                v-for="item in memoryTypes"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
            <el-button type="primary" plain :icon="Search" @click="searchMemories">查询</el-button>
            <el-button :icon="Refresh" @click="resetFilters">重置</el-button>
          </div>
        </div>

        <div v-if="loadFailed" class="memory-no-match">
          记忆加载失败
          <el-button link type="primary" @click="loadMemories">重新加载</el-button>
        </div>
        <div v-else-if="!loading && !memories.length" class="memory-no-match">
          没有符合条件的记忆
          <el-button link type="primary" @click="resetFilters">清空筛选</el-button>
        </div>
        <el-table v-else v-loading="loading" :data="memories" class="memory-table">
          <el-table-column label="记忆内容" min-width="360">
            <template #default="{ row }">
              <div class="memory-content-cell">
                <strong>{{ row.content }}</strong>
                <p v-if="row.summary">{{ row.summary }}</p>
                <div v-if="row.keywords?.length" class="memory-keywords">
                  <el-tag
                    v-for="keywordItem in row.keywords.slice(0, 5)"
                    :key="keywordItem"
                    size="small"
                    effect="plain"
                  >
                    {{ keywordItem }}
                  </el-tag>
                </div>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="类型" width="110">
            <template #default="{ row }">
              <el-tag :type="getMemoryTypeMeta(row.memoryType).tag" effect="light">
                {{ getMemoryTypeMeta(row.memoryType).label }}
              </el-tag>
            </template>
          </el-table-column>

          <el-table-column label="来源" width="100">
            <template #default="{ row }">
              <span class="muted-text">{{ row.source === 'manual' ? '手动' : '问答' }}</span>
            </template>
          </el-table-column>

          <el-table-column label="重要度" width="150">
            <template #default="{ row }">
              <div class="score-cell">
                <el-progress
                  :percentage="Math.round(Number(row.importance ?? 0) * 100)"
                  :show-text="false"
                  :stroke-width="7"
                />
                <span>{{ formatScore(row.importance) }}</span>
              </div>
            </template>
          </el-table-column>

          <el-table-column label="可信度" width="120">
            <template #default="{ row }">
              <span class="score-text">{{ formatScore(row.confidence) }}</span>
            </template>
          </el-table-column>

          <el-table-column label="更新时间" width="190">
            <template #default="{ row }">
              <span class="muted-text">{{ formatDate(row.updatedAt || row.createdAt) }}</span>
            </template>
          </el-table-column>

          <el-table-column label="操作" width="82" fixed="right" align="center">
            <template #default="{ row }">
              <el-tooltip content="删除" placement="top">
                <el-button
                  text
                  circle
                  type="danger"
                  class="memory-delete-button"
                  aria-label="删除"
                  @click="deleteMemory(row)"
                >
                  <el-icon><DeleteFilled /></el-icon>
                </el-button>
              </el-tooltip>
            </template>
          </el-table-column>

        </el-table>

        <div v-if="total && !loadFailed" class="table-footer">
          <span>共 {{ total }} 条</span>
          <el-pagination
            v-model:current-page="page"
            v-model:page-size="pageSize"
            background
            layout="sizes, prev, pager, next, jumper"
            :page-sizes="[10, 20, 50]"
            :total="total"
          />
        </div>
      </section>
    </el-main>

    <el-dialog v-model="dialogVisible" title="新增用户记忆" width="min(560px, 92vw)">
      <el-form label-position="top" class="memory-form">
        <el-form-item label="记忆类型">
          <el-select v-model="form.memoryType">
            <el-option
              v-for="item in memoryTypes.filter((type) => type.value)"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="记忆内容">
          <el-input
            v-model="form.content"
            type="textarea"
            :rows="4"
            maxlength="1000"
            show-word-limit
            resize="none"
            placeholder="例如：我喜欢简洁直接的回答。"
          />
        </el-form-item>

        <el-form-item label="摘要">
          <el-input v-model="form.summary" maxlength="500" placeholder="可选，用于列表快速识别" />
        </el-form-item>

        <el-form-item label="关键词">
          <el-input v-model="form.keywordsText" placeholder="可选，用逗号分隔，例如：简洁，回答风格" />
        </el-form-item>

        <div class="memory-form-grid">
          <el-form-item label="重要度">
            <el-slider v-model="form.importance" :min="0" :max="1" :step="0.05" />
          </el-form-item>
          <el-form-item label="可信度">
            <el-slider v-model="form.confidence" :min="0" :max="1" :step="0.05" />
          </el-form-item>
        </div>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="createMemory">
          <el-icon><EditPen /></el-icon>
          保存
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="typeGuideVisible" title="用户记忆类型说明" width="min(720px, 92vw)">
      <div class="memory-type-guide">
        <article v-for="item in memoryTypeGuides" :key="item.value">
          <div class="memory-type-guide-title">
            <el-tag :type="getMemoryTypeMeta(item.value).tag" effect="light">
              {{ item.label }}
            </el-tag>
            <p>{{ item.description }}</p>
          </div>
          <div class="memory-type-guide-examples">
            <span>示例</span>
            <ul>
              <li v-for="example in item.examples" :key="example">{{ example }}</li>
            </ul>
          </div>
        </article>
      </div>
    </el-dialog>
  </el-container>
</template>
