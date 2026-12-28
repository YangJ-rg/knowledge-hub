<script setup>
import { t, locale, formatDate, formatNumber } from '../i18n';
import { requestJson } from '../lib/requests';
import { LineChart, PieChart } from 'echarts/charts';
import {
  GridComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { graphic, init, use } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { Collection, Document, Promotion } from '@element-plus/icons-vue';
import { Files, FilePlus2, MessagesSquare, Search, UsersRound } from '@lucide/vue';
import { getDocumentCategoryChartColor, categoryDisplayName } from '../lib/documentCategory';
import AppHeader from '../components/AppHeader.vue';

use([
  CanvasRenderer,
  GridComponent,
  LineChart,
  PieChart,
  TitleComponent,
  TooltipComponent,
]);

const cardIcons = {
  documentTotal: Files,
  todayDocuments: FilePlus2,
  qaTotal: MessagesSquare,
  searchTotal: Search,
  activeUsers: UsersRound,
};

const metricLabels = computed(() => ({
  documentTotal: t('core.home.documentTotal'),
  todayDocuments: t('core.home.todayDocuments'),
  qaTotal: t('core.home.qaTotal'),
  searchTotal: t('core.home.searchTotal'),
  activeUsers: t('core.home.activeUsers'),
}));

// API operation names are stable identifiers. Preserve free-form titles and questions.
const operations = computed(() => new Map([
  ['上传文档', { label: t('core.home.upload'), detail: 'core.home.uploadDetail', pattern: /^上传了文档《([\s\S]*)》$/ }],
  ['发布文档', { label: t('core.home.publish'), detail: 'core.home.publishDetail', icon: Promotion, pattern: /^发布了文档《([\s\S]*)》$/ }],
  ['更新文档', { label: t('core.home.update'), detail: 'core.home.updateDetail', pattern: /^更新了文档《([\s\S]*)》$/ }],
  ['设为公共', { label: t('core.home.public'), detail: 'core.home.publicDetail', tone: 'success', icon: Promotion, pattern: /^将文档《([\s\S]*)》设置为公共文档$/ }],
  ['AI问答', { label: t('core.home.ask'), tone: 'primary', icon: Collection }],
]));

function operationDetail({ operationType, operationContent }) {
  if (operationType === 'AI问答') return operationContent?.replace(/^通过AI问答获得了答案[：:]\s*/, '');
  const action = operations.value.get(operationType);
  const match = action?.pattern?.exec(operationContent);
  return match ? t(action.detail, { title: match[1] }) : operationContent;
}

const trendRanges = computed(() => [
  { key: 'today', label: t('core.home.today'), subtitle: t('core.home.todayHelp') },
  { key: '7d', label: t('core.home.week'), subtitle: t('core.home.weekHelp') },
  { key: '30d', label: t('core.home.month'), subtitle: t('core.home.monthHelp') },
]);

const loadFailed = ref(false);
const loading = ref(false);
const activeTrendRange = ref('today');
const trendChartRef = ref(null);
const categoryChartRef = ref(null);
let trendChart = null;
let categoryChart = null;
const overview = ref({
  cards: [],
  trend: [],
  categories: [],
  recentOperations: [],
});

const documentTotal = computed(() => {
  const card = overview.value.cards.find((item) => item.key === 'documentTotal');
  return card?.value ?? 0;
});

const activeTrendSubtitle = computed(() => {
  return trendRanges.value.find((item) => item.key === activeTrendRange.value)?.subtitle ?? t('core.home.activity');
});

async function loadOverview() {
  loading.value = true;
  loadFailed.value = false;
  try {
    const params = new URLSearchParams({ trendRange: activeTrendRange.value });
    overview.value = await requestJson(`/api/dashboard/overview?${params.toString()}`);
    await nextTick();
    renderCharts();
  } catch {
    loadFailed.value = true;
  } finally {
    loading.value = false;
  }
}

async function switchTrendRange(range) {
  if (activeTrendRange.value === range || loading.value) return;
  activeTrendRange.value = range;
  await loadOverview();
}

function formatDelta(value) {
  const numberValue = Number(value ?? 0);
  if (numberValue > 0) return `+${formatNumber(numberValue)}`;
  return formatNumber(numberValue);
}

function getDeltaTone(value) {
  const numberValue = Number(value ?? 0);
  if (numberValue > 0) return 'up';
  if (numberValue < 0) return 'down';
  return 'flat';
}

function getTrendAxisInterval() {
  if (activeTrendRange.value === '7d') return 0;
  if (activeTrendRange.value === '30d') return 4;
  return 2;
}

function initCharts() {
  if (trendChartRef.value && !trendChart) {
    trendChart = init(trendChartRef.value);
  }
  if (categoryChartRef.value && !categoryChart) {
    categoryChart = init(categoryChartRef.value);
  }
}

function renderCharts() {
  initCharts();
  renderTrendChart();
  renderCategoryChart();
}

function renderTrendChart() {
  if (!trendChart) return;

  const labels = overview.value.trend.map((item) => item.label);
  const values = overview.value.trend.map((item) => Number(item.value ?? 0));
  trendChart.setOption({
    color: ['#2478ff'],
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(17, 25, 40, 0.92)',
      borderWidth: 0,
      textStyle: { color: '#fff' },
      valueFormatter: (value) => t('core.home.visits', { value: formatNumber(value) }),
    },
    grid: {
      top: 14,
      right: 22,
      bottom: 10,
      left: 8,
      containLabel: true,
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: labels,
      axisLine: { lineStyle: { color: '#e8edf4' } },
      axisTick: { show: false },
      axisLabel: {
        color: '#697d97',
        interval: getTrendAxisInterval(),
        hideOverlap: true,
        margin: 12,
      },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
      splitLine: {
        lineStyle: { color: '#e8edf4', type: 'dashed' },
      },
      axisLabel: { color: '#697d97' },
    },
    series: [
      {
        name: t('core.home.trend'),
        type: 'line',
        smooth: 0.25,
        showSymbol: false,
        symbol: 'circle',
        symbolSize: 7,
        lineStyle: { width: 2.5, color: '#337dff' },
        itemStyle: {
          color: '#ffffff',
          borderColor: '#2478ff',
          borderWidth: 2,
        },
        areaStyle: {
          color: new graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(36, 120, 255, 0.22)' },
            { offset: 1, color: 'rgba(36, 120, 255, 0.02)' },
          ]),
        },
        data: values,
      },
    ],
  });
}

function renderCategoryChart() {
  if (!categoryChart) return;

  const categories = overview.value.categories.map((item) => ({
    name: categoryDisplayName(item),
    value: Number(item.value ?? 0),
    itemStyle: { color: getDocumentCategoryChartColor(item) },
  }));

  categoryChart.setOption({
    tooltip: {
      trigger: 'item',
      backgroundColor: 'rgba(17, 25, 40, 0.92)',
      borderWidth: 0,
      textStyle: { color: '#fff' },
      renderMode: 'richText',
      confine: true,
      formatter: ({ name, value, percent }) =>
        t('core.home.share', {
          name, count: formatNumber(value),
          percent: formatNumber(percent / 100, { style: 'percent', maximumFractionDigits: 2 }),
        }),
    },
    title: {
      text: formatNumber(documentTotal.value),
      subtext: t('core.home.documentTotal'),
      left: 'center',
      top: 'center',
      textStyle: {
        color: '#202939',
        fontSize: 20,
        fontWeight: 800,
      },
      subtextStyle: {
        color: '#667085',
        fontSize: 12,
      },
    },
    series: [
      {
        name: t('core.home.categories'),
        type: 'pie',
        radius: ['66%', '88%'],
        center: ['50%', '50%'],
        avoidLabelOverlap: true,
        label: { show: false },
        labelLine: { show: false },
        itemStyle: {
          borderColor: '#fff',
          borderWidth: 3,
          borderRadius: 5,
        },
        data: categories,
      },
    ],
  });
}

function resizeCharts() {
  trendChart?.resize();
  categoryChart?.resize();
}

watch(locale, () => {
  renderCharts();
  resizeCharts();
}, { flush: 'post' });

onMounted(() => {
  window.addEventListener('resize', resizeCharts);
  void loadOverview();
});

onUnmounted(() => {
  window.removeEventListener('resize', resizeCharts);
  trendChart?.dispose();
  categoryChart?.dispose();
  trendChart = null;
  categoryChart = null;
});
</script>

<template>
  <el-container class="app-shell">
    <AppHeader active="home" />

    <el-container class="dashboard-workspace">
      <el-main v-loading="loading" class="dashboard-main">
        <div v-if="loadFailed" role="alert" class="panel-heading">
          {{ t('core.home.error') }}
          <el-button @click="loadOverview">{{ t('core.reload') }}</el-button>
        </div>
        <section class="metric-grid">
          <article v-for="card in overview.cards" :key="card.key" class="metric-card" :data-metric="card.key">
            <div class="metric-icon">
              <component :is="cardIcons[card.key] || Files" :size="22" aria-hidden="true" />
            </div>
            <div>
              <span>{{ metricLabels[card.key] ?? card.label }}</span>
              <strong>{{ formatNumber(card.value) }}</strong>
              <p :class="getDeltaTone(card.delta)">
                {{ t('core.home.yesterday') }} <b>{{ formatDelta(card.delta) }}</b>
              </p>
            </div>
          </article>
        </section>

        <section class="dashboard-analytics">
          <article class="dashboard-panel trend-panel">
            <div class="panel-heading">
              <div class="panel-title">
                <strong>{{ t('core.home.trend') }}</strong>
                <span>{{ activeTrendSubtitle }}</span>
              </div>
              <div class="trend-switch" role="group" :aria-label="t('core.home.range')">
                <button
                  v-for="range in trendRanges"
                  :key="range.key"
                  type="button"
                  :aria-pressed="activeTrendRange === range.key"
                  @click="switchTrendRange(range.key)"
                >
                  {{ range.label }}
                </button>
              </div>
            </div>
            <div ref="trendChartRef" class="echarts-trend" role="img" :aria-label="t('core.home.trend')" />
          </article>

          <article class="dashboard-panel category-panel">
            <div class="panel-heading">
              <div class="panel-title">
                <strong>{{ t('core.home.categories') }}</strong>
                <span>{{ t('core.home.categoryCount', { count: formatNumber(overview.categories.length) }) }}</span>
              </div>
            </div>
            <div class="category-content">
              <div ref="categoryChartRef" class="echarts-category" role="img" :aria-label="t('core.home.categories')" />
              <div class="category-list">
                <span v-if="!overview.categories.length && !loading">{{ t('core.home.noCategories') }}</span>
                <div v-for="item in overview.categories" :key="item.label" class="category-item">
                  <span :title="categoryDisplayName(item)">
                    <i :style="{ backgroundColor: getDocumentCategoryChartColor(item) }" />
                    {{ categoryDisplayName(item) }}
                  </span>
                  <b>{{ formatNumber(item.value) }}</b>
                  <em>{{ formatNumber(item.percentage / 100, { style: 'percent', minimumFractionDigits: 2 }) }}</em>
                </div>
              </div>
            </div>
          </article>
        </section>

        <section class="dashboard-panel operations-panel">
          <div class="panel-heading">
            <div class="panel-title">
              <strong>{{ t('core.home.recent') }}</strong>
              <span>{{ t('core.home.mine') }}</span>
            </div>
          </div>

          <el-table :data="overview.recentOperations" :empty-text="t('core.home.empty')">
            <el-table-column :label="t('core.home.time')" :width="locale === 'en-US' ? 220 : 166">
              <template #default="{ row }">{{ formatDate(row.operationTime) }}</template>
            </el-table-column>
            <el-table-column :label="t('core.home.operator')" width="112" prop="operatorName" show-overflow-tooltip />
            <el-table-column :label="t('core.home.type')" width="155">
              <template #default="{ row }">
                <el-tag :type="operations.get(row.operationType)?.tone ?? 'info'" effect="light">
                  <el-icon><component :is="operations.get(row.operationType)?.icon ?? Document" /></el-icon>
                  {{ operations.get(row.operationType)?.label ?? row.operationType }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column :label="t('core.home.detail')" min-width="270" show-overflow-tooltip>
              <template #default="{ row }">
                {{ operationDetail(row) }}
              </template>
            </el-table-column>
            <el-table-column :label="t('core.home.related')" min-width="200" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="related-title">{{ row.relatedTitle || '—' }}</span>
              </template>
            </el-table-column>
          </el-table>
        </section>
      </el-main>
    </el-container>
  </el-container>
</template>
