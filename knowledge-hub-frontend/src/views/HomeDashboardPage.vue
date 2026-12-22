<script setup>
import { LineChart, PieChart } from 'echarts/charts';
import {
  GridComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { graphic, init, use } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue';
import { Collection, Document, Promotion } from '@element-plus/icons-vue';
import { Files, FilePlus2, MessagesSquare, Search, UsersRound } from '@lucide/vue';
import { getDocumentCategoryChartColor } from '../lib/documentCategory';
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

const trendRanges = [
  { key: 'today', label: '今日', subtitle: '今日每小时知识库活动' },
  { key: '7d', label: '近7日', subtitle: '近 7 日知识库活动' },
  { key: '30d', label: '近30日', subtitle: '近 30 日知识库活动' },
];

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
  return trendRanges.find((item) => item.key === activeTrendRange.value)?.subtitle ?? '知识库活动';
});

async function loadOverview() {
  loading.value = true;
  try {
    const params = new URLSearchParams({ trendRange: activeTrendRange.value });
    overview.value = await fetchJson(`/api/dashboard/overview?${params.toString()}`);
    await nextTick();
    renderCharts();
  } finally {
    loading.value = false;
  }
}

async function switchTrendRange(range) {
  if (activeTrendRange.value === range || loading.value) return;
  activeTrendRange.value = range;
  await loadOverview();
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    throw new Error((await response.text()) || '请求失败');
  }
  return response.json();
}

function formatNumber(value) {
  return Number(value ?? 0).toLocaleString('zh-CN');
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
  });
}

function operationIcon(type) {
  if (type.includes('问答')) return Collection;
  if (type.includes('发布') || type.includes('公共')) return Promotion;
  return Document;
}

function operationTone(type) {
  if (type.includes('删除')) return 'danger';
  if (type.includes('问答')) return 'primary';
  if (type.includes('公共')) return 'success';
  return 'info';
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
      valueFormatter: (value) => `${formatNumber(value)} 次`,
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
        name: '访问趋势',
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
    name: item.label,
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
        `${name}\n${formatNumber(value)} 篇 (${percent}%)`,
    },
    title: {
      text: formatNumber(documentTotal.value),
      subtext: '文档总数',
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
        name: '文档分类占比',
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
        <section class="metric-grid">
          <article v-for="card in overview.cards" :key="card.key" class="metric-card" :data-metric="card.key">
            <div class="metric-icon">
              <component :is="cardIcons[card.key] || Files" :size="22" aria-hidden="true" />
            </div>
            <div>
              <span>{{ card.label }}</span>
              <strong>{{ formatNumber(card.value) }}</strong>
              <p :class="getDeltaTone(card.delta)">
                较昨日 <b>{{ formatDelta(card.delta) }}</b>
              </p>
            </div>
          </article>
        </section>

        <section class="dashboard-analytics">
          <article class="dashboard-panel trend-panel">
            <div class="panel-heading">
              <div class="panel-title">
                <strong>访问趋势</strong>
                <span>{{ activeTrendSubtitle }}</span>
              </div>
              <div class="trend-switch" role="group" aria-label="访问趋势时间范围">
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
            <div ref="trendChartRef" class="echarts-trend" role="img" aria-label="访问趋势" />
          </article>

          <article class="dashboard-panel category-panel">
            <div class="panel-heading">
              <div class="panel-title">
                <strong>文档分类占比</strong>
                <span>共 {{ overview.categories.length }} 个分类</span>
              </div>
            </div>
            <div class="category-content">
              <div ref="categoryChartRef" class="echarts-category" role="img" aria-label="文档分类占比" />
              <div class="category-list">
                <span v-if="!overview.categories.length && !loading">暂无分类数据</span>
                <div v-for="item in overview.categories" :key="item.label" class="category-item">
                  <span :title="item.label">
                    <i :style="{ backgroundColor: getDocumentCategoryChartColor(item) }" />
                    {{ item.label }}
                  </span>
                  <b>{{ formatNumber(item.value) }}</b>
                  <em>{{ item.percentage.toFixed(2) }}%</em>
                </div>
              </div>
            </div>
          </article>
        </section>

        <section class="dashboard-panel operations-panel">
          <div class="panel-heading">
            <div class="panel-title">
              <strong>近期操作记录</strong>
              <span>仅当前账户</span>
            </div>
          </div>

          <el-table :data="overview.recentOperations" empty-text="暂无操作记录">
            <el-table-column label="操作时间" width="166">
              <template #default="{ row }">{{ formatDate(row.operationTime) }}</template>
            </el-table-column>
            <el-table-column label="操作用户" width="112" prop="operatorName" show-overflow-tooltip />
            <el-table-column label="操作类型" width="130">
              <template #default="{ row }">
                <el-tag :type="operationTone(row.operationType)" effect="light">
                  <el-icon><component :is="operationIcon(row.operationType)" /></el-icon>
                  {{ row.operationType }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="操作内容" min-width="270" show-overflow-tooltip>
              <template #default="{ row }">
                {{ row.operationContent?.replace(/^通过AI问答获得了答案[：:]\s*/, '') }}
              </template>
            </el-table-column>
            <el-table-column label="相关文档" min-width="200" show-overflow-tooltip>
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
