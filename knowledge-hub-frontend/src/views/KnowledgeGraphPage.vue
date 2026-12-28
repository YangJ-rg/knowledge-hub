<script setup>
import { t, locale, formatDate, formatNumber } from '../i18n';
import { useLatestRequest, requestJson as fetchJson } from '../lib/requests';
import { GraphChart } from 'echarts/charts';
import { LegendComponent, TooltipComponent } from 'echarts/components';
import { init, use } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  Collection,
  Connection,
  Delete,
  Download,
  Files,
  Folder,
  Grid,
  Link,
  PriceTag,
  Refresh,
  Search,
  Share,
} from '@element-plus/icons-vue';
import GraphInsights from '../components/GraphInsights.vue';
import AppHeader from '../components/AppHeader.vue';
import { categoryDisplayName } from '../lib/documentCategory';
import { useMobileLayout } from '../lib/useMobileLayout';
import { fetchCurrentAccess } from '../lib/moduleAccess.js';

use([CanvasRenderer, GraphChart, LegendComponent, TooltipComponent]);

const sidebarItems = computed(() => [
  { key: 'global', label: t('core.graph.global'), icon: Share },
  { key: 'nodes', label: t('core.graph.nodes'), icon: Connection },
]);
const sidebarKeys = new Set(sidebarItems.value.map((item) => item.key));
const insights = ref(null);
const mobile = useMobileLayout();
const graphToolbarPanel = ref('');
const graphFiltersButton = ref(null);
const graphMoreButton = ref(null);
const openGraphSelects = new Set();

function setGraphSelectOpen(field, open) {
  if (open) openGraphSelects.add(field);
  else openGraphSelects.delete(field);
}
function toggleGraphToolbar(panel) {
  graphToolbarPanel.value = graphToolbarPanel.value === panel ? '' : panel;
}

function dismissGraphToolbar(event) {
  if (!mobile.value || !graphToolbarPanel.value || event.defaultPrevented) return;
  // Let the open Select handle Esc before its parent disclosure does.
  if (graphToolbarPanel.value === 'filters' && openGraphSelects.size) return;
  event.preventDefault();
  event.stopPropagation();
  const trigger = graphToolbarPanel.value === 'more' ? graphMoreButton : graphFiltersButton;
  graphToolbarPanel.value = '';
  trigger.value?.$el.focus();
}
const currentAccess = ref({ permissionCodes: [], isSystemAdmin: false });
const visibleSidebarItems = computed(() => {
  if (currentAccess.value.isSystemAdmin) return sidebarItems.value;
  const permissions = currentAccess.value.permissionCodes || [];
  return sidebarItems.value.filter((item) => item.key === 'global'
    ? permissions.includes('graph:global_view') || permissions.includes('graph:read')
    : permissions.includes('graph:node_view') || permissions.includes('graph:read'));
});

const nodeTypeOptions = computed(() => [
  { value: '', label: t('core.graph.all') },
  { value: 'document', label: t('core.graph.document') },
  { value: 'knowledge', label: t('core.graph.knowledge') },
  { value: 'tag', label: t('core.graph.tag') },
  { value: 'category', label: t('core.graph.category') },
  { value: 'code_repository', label: t('core.graph.repository') },
  { value: 'code_file', label: t('core.graph.file') },
  { value: 'code_symbol', label: t('core.graph.symbol') },
]);

const graphSourceOptions = computed(() => [
  { value: 'all', label: t('core.graph.allGraphs') },
  { value: 'document', label: t('core.graph.documentGraph') },
  { value: 'code', label: t('core.graph.codeGraph') },
]);

const graphRef = ref(null);
let graphChart = null;
const latestRequest = useLatestRequest();
let searchTimer;
const loading = ref(false);
const nodeLoading = ref(false);
const codeGraphSyncing = ref(false);
const categories = ref([]);
const activeSidebar = ref(getGraphTabFromHash());
const filters = ref({
  keyword: '',
  nodeType: '',
  categoryId: '',
  source: 'all',
  // 从节点管理进入全局图谱时按 ID 精确定位，避免同名节点导致展示全部图谱。
  focusNodeId: getGraphFocusFromHash(),
});
const nodeRows = ref([]);
const nodeTotal = ref(0);
const nodePage = ref(1);
const nodePageSize = ref(10);
const graphData = ref({
  available: true,
  stats: {
    nodeTotal: 0,
    relationshipTotal: 0,
    documentNodes: 0,
    knowledgeNodes: 0,
    tagNodes: 0,
    categoryTotal: 0,
    codeRepositoryNodes: 0,
    codeSymbolNodes: 0,
  },
  nodes: [],
  links: [],
  hotNodes: [],
  recentNodes: [],
});
const statCards = computed(() => [
  {
    key: 'nodeTotal',
    label: t('core.graph.nodeTotal'),
    value: graphData.value.stats.nodeTotal,
    icon: Grid,
    tone: 'blue',
  },
  {
    key: 'relationshipTotal',
    label: t('core.graph.relationTotal'),
    value: graphData.value.stats.relationshipTotal,
    icon: Share,
    tone: 'green',
  },
  {
    key: 'documentNodes',
    label: t('core.graph.documentNodes'),
    value: graphData.value.stats.documentNodes,
    icon: Files,
    tone: 'blue',
  },
  {
    key: 'knowledgeNodes',
    label: t('core.graph.knowledge'),
    value: graphData.value.stats.knowledgeNodes,
    icon: Collection,
    tone: 'mint',
  },
  {
    key: 'tagNodes',
    label: t('core.graph.tag'),
    value: graphData.value.stats.tagNodes,
    icon: PriceTag,
    tone: 'purple',
  },
  {
    key: 'categoryTotal',
    label: t('core.graph.category'),
    value: graphData.value.stats.categoryTotal,
    icon: Folder,
    tone: 'orange',
  },
  {
    key: 'codeRepositoryNodes',
    label: t('core.graph.repository'),
    value: graphData.value.stats.codeRepositoryNodes,
    icon: Connection,
    tone: 'purple',
  },
  {
    key: 'codeSymbolNodes',
    label: t('core.graph.symbol'),
    value: graphData.value.stats.codeSymbolNodes,
    icon: Files,
    tone: 'mint',
  },
]);

function getGraphTabFromHash() {
  const tab = getGraphQueryFromHash().get('tab') || 'global';
  return sidebarKeys.has(tab) ? tab : 'global';
}

function getGraphQueryFromHash() {
  const rawHash = window.location.hash.replace('#/', '');
  const [, query = ''] = rawHash.split('?');
  return new URLSearchParams(query);
}

function getGraphFocusFromHash() {
  return getGraphQueryFromHash().get('focusNodeId') || '';
}

function selectSidebar(key) {
  activeSidebar.value = key;
  syncGraphTabToUrl(key);
}

function syncGraphTabToUrl(key) {
  const params = new URLSearchParams();
  if (key !== 'global') params.set('tab', key);
  if (key === 'global' && filters.value.focusNodeId) {
    params.set('focusNodeId', filters.value.focusNodeId);
  }
  const query = params.toString();
  const nextHash = query ? `/graph?${query}` : '/graph';
  if (window.location.hash !== `#${nextHash}`) {
    window.location.hash = nextHash;
  }
}

function handleGraphHashChange() {
  const nextTab = getGraphTabFromHash();
  const nextFocusNodeId = nextTab === 'global' ? getGraphFocusFromHash() : '';
  const focusChanged = filters.value.focusNodeId !== nextFocusNodeId;
  filters.value.focusNodeId = nextFocusNodeId;
  if (activeSidebar.value !== nextTab) {
    activeSidebar.value = nextTab;
  }
  if (focusChanged && nextTab === 'global') scheduleSearch();
}

async function loadGraph(signal) {
  const focusNodeId = filters.value.focusNodeId.trim();
  loading.value = true;
  try {
    const params = new URLSearchParams({ limit: '90' });
    if (filters.value.keyword.trim()) {
      params.set('keyword', filters.value.keyword.trim());
    }
    if (filters.value.nodeType) params.set('nodeType', filters.value.nodeType);
    if (filters.value.categoryId) params.set('categoryId', filters.value.categoryId);
    if (filters.value.source !== 'all') params.set('source', filters.value.source);
    if (focusNodeId) params.set('focusNodeId', focusNodeId);

    const payload = await fetchJson(`/api/graph/overview?${params.toString()}`, { signal });
    // 页面快速切换筛选条件时，丢弃较早返回的全局图谱响应，避免覆盖当前节点图谱。
    if (signal.aborted) return;
    const normalized = normalizeGraphPayload(payload);
    graphData.value = focusNodeId
      ? restrictGraphToFocus(normalized, focusNodeId)
      : normalized;
    await nextTick();
    if (!signal.aborted) renderGraph();
  } catch (err) {
    if (!signal.aborted) {
      ElMessage.error(err instanceof Error ? err.message : t('core.graph.loadError'));
    }
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

async function loadNodes(signal) {
  try {
    const params = new URLSearchParams({
      page: String(nodePage.value),
      pageSize: String(nodePageSize.value),
    });
    if (filters.value.keyword.trim()) {
      params.set('keyword', filters.value.keyword.trim());
    }
    if (filters.value.nodeType) params.set('nodeType', filters.value.nodeType);
    if (filters.value.source !== 'all') params.set('source', filters.value.source);

    const payload = await fetchJson(`/api/graph/nodes?${params.toString()}`, { signal });
    if (signal.aborted) return;
    nodeRows.value = Array.isArray(payload.items) ? payload.items : [];
    nodeTotal.value = Number(payload.total ?? 0);
  } catch (err) {
    if (signal.aborted) return;
    ElMessage.error(err instanceof Error ? err.message : t('core.graph.nodeError'));
  } finally {
    if (!signal.aborted) nodeLoading.value = false;
  }
}

async function syncCodeGraph() {
  try {
    codeGraphSyncing.value = true;
    await fetchJson('/api/graph/code/sync', { method: 'POST' });
    ElMessage.success(t('core.graph.synced'));
    scheduleSearch();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t('core.graph.syncError'));
  } finally {
    codeGraphSyncing.value = false;
  }
}

async function loadCategories() {
  try {
    const payload = await fetchJson('/api/documents/categories');
    categories.value = Array.isArray(payload) ? payload : [];
  } catch {
    categories.value = [];
  }
}

function resetFilters() {
  filters.value = {
    keyword: '',
    nodeType: '',
    categoryId: '',
    source: 'all',
    focusNodeId: '',
  };
  runSearch();
}

function runSearch() {
  // 手动搜索退出节点定位模式，避免用户后续搜索仍被旧节点 ID 限制。
  filters.value.focusNodeId = '';
  syncGraphTabToUrl(activeSidebar.value);
  if (activeSidebar.value === 'nodes') nodePage.value = 1;
  scheduleSearch();
}

function scheduleSearch() {
  clearTimeout(searchTimer);
  // 切换页面、分页与点击搜索可能同时发生，只提交最后一次查询。
  const signal = latestRequest();
  loading.value = activeSidebar.value !== 'nodes';
  nodeLoading.value = activeSidebar.value === 'nodes';
  searchTimer = setTimeout(() => {
    if (activeSidebar.value === 'nodes') void loadNodes(signal);
    else void loadGraph(signal);
  }, 180);
}

function locateNode(row) {
  activeSidebar.value = 'global';
  filters.value.focusNodeId = String(row?.id ?? '');
  filters.value.keyword = String(row?.name ?? '');
  filters.value.nodeType = '';
  filters.value.categoryId = '';
  filters.value.source = row?.type?.startsWith?.('code_') ? 'code' : 'document';
  scheduleSearch();
}

async function deleteNode(row) {
  try {
    await ElMessageBox.confirm(
      t('core.graph.confirmDelete', { name: row.name }),
      t('core.graph.delete'),
      {
        type: 'warning',
        confirmButtonText: t('core.delete'),
        cancelButtonText: t('core.cancel'),
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }

  try {
    await fetchJson('/api/graph/nodes', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: row.id,
        type: row.type,
      }),
    });
    ElMessage.success(t('core.graph.deleted'));
    if (nodeRows.value.length === 1 && nodePage.value > 1) {
      nodePage.value -= 1;
    }
    scheduleSearch();
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t('core.graph.deleteError'));
  }
}

function initGraph() {
  if (!graphRef.value) return;

  if (graphChart && graphChart.getDom() !== graphRef.value) {
    disposeGraph();
  }

  if (!graphChart) {
    graphChart = init(graphRef.value);
    graphChart.on('click', ({ dataType, data }) => {
      if (dataType === 'edge' && data?.evidence?.id) insights.value?.open(data.evidence.id);
    });
  }
}

function renderGraph() {
  if (activeSidebar.value === 'nodes') return;
  initGraph();
  if (!graphChart) return;

  const nodes = sanitizeGraphNodes(graphData.value.nodes);
  const links = sanitizeGraphLinks(graphData.value.links, nodes);

  graphChart.clear();
  graphChart.setOption({
    color: ['#2478ff', '#22c55e', '#8b5cf6', '#f59e0b', '#0ea5e9', '#64748b', '#14b8a6'],
    tooltip: {
      trigger: 'item',
      backgroundColor: 'rgba(17, 25, 40, 0.92)',
      borderWidth: 0,
      textStyle: { color: '#fff' },
      confine: true,
      extraCssText: 'max-width:min(360px,80vw);white-space:normal;overflow-wrap:anywhere;line-height:1.65;',
      formatter: ({ dataType, data }) => {
        const lines = dataType === 'edge'
          ? [`${data.sourceName ?? data.source} → ${data.label || t('core.graph.related')} → ${data.targetName ?? data.target}`]
          : [data.name, getNodeTypeLabel(data.type)];
        const evidence = data.evidence;
        if (evidence?.text) {
          lines.push(t('core.graph.quote', { text: evidence.text }), [
            evidence.title, evidence.page ? t('core.graph.page', { page: formatNumber(evidence.page) }) : '',
            evidence.count > 1 ? t('core.graph.records', { count: formatNumber(evidence.count) }) : '',
          ].filter(Boolean).join(' · '));
        }
        return lines.map(line => String(line).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')).join('<br/>');
      },
    },
    legend: {
      bottom: 8,
      left: 16,
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: '#667085', fontSize: 12 },
      data: nodeTypeOptions.value.slice(1).map(({ value }) => value),
      formatter: getNodeTypeLabel,
    },
    series: [
      {
        type: 'graph',
        layout: 'force',
        roam: true,
        draggable: true,
        focusNodeAdjacency: true,
        categories: nodeTypeOptions.value.slice(1).map(({ value }) => ({ name: value })),
        force: {
          repulsion: 360,
          edgeLength: [80, 170],
          gravity: 0.085,
        },
        label: {
          show: true,
          position: 'bottom',
          color: '#344054',
          fontSize: 12,
          width: 110,
          overflow: 'truncate',
        },
        edgeLabel: {
          show: true,
          color: '#667085',
          fontSize: 11,
          formatter: ({ data }) => data.label || t('core.graph.related'),
        },
        lineStyle: {
          color: '#aebbd0',
          width: 1.3,
          curveness: 0.08,
        },
        emphasis: {
          lineStyle: { width: 2.4 },
        },
        data: nodes.map(toChartNode),
        links: links.map((link) => toChartLink(link, nodes)),
      },
    ],
  });
}

function toChartNode(node) {
  const type = node.type || 'knowledge';
  const value = Number(node.value ?? 36);
  return {
    ...node,
    id: String(node.id),
    name: String(node.name || node.id || '-'),
    type,
    value,
    symbolSize: type === 'document' ? 48 : Math.max(value, 28),
    category: getNodeCategoryIndex(type),
    itemStyle: {
      borderColor: '#ffffff',
      borderWidth: 3,
      shadowBlur: 12,
      shadowColor: 'rgba(36, 120, 255, 0.18)',
    },
  };
}

function toChartLink(link, nodes) {
  const source = nodes.find((node) => node.id === link.source);
  const target = nodes.find((node) => node.id === link.target);
  return {
    ...link,
    source: String(link.source),
    target: String(link.target),
    label: String(link.label || ''),
    sourceName: source?.name,
    targetName: target?.name,
  };
}

function sanitizeGraphNodes(nodes) {
  const visited = new Set();
  return (Array.isArray(nodes) ? nodes : [])
    .filter((node) => node && node.id != null)
    .map((node) => ({
      ...node,
      id: String(node.id),
      name: String(node.name || node.id || '-'),
      type: node.type || 'knowledge',
    }))
    .filter((node) => {
      if (visited.has(node.id)) return false;
      visited.add(node.id);
      return true;
    });
}

function sanitizeGraphLinks(links, nodes) {
  const nodeIds = new Set(nodes.map((node) => node.id));
  return (Array.isArray(links) ? links : [])
    .filter((link) => link && link.source != null && link.target != null)
    .map((link) => ({
      ...link,
      source: String(link.source),
      target: String(link.target),
    }))
    .filter((link) => nodeIds.has(link.source) && nodeIds.has(link.target));
}

function getNodeCategoryIndex(type) {
  if (type === 'document') return 0;
  if (type === 'knowledge') return 1;
  if (type === 'tag') return 2;
  if (type === 'category') return 3;
  if (type === 'code_repository') return 4;
  if (type === 'code_file') return 5;
  return 6;
}

function getNodeTypeLabel(type) {
  return nodeTypeOptions.value.find((item) => item.value === type)?.label ?? t('core.graph.knowledge');
}

function getNodeTagType(type) {
  if (type === 'document') return 'primary';
  if (type === 'knowledge') return 'success';
  if (type === 'tag') return 'warning';
  if (type === 'category') return 'info';
  if (type === 'code_repository') return 'primary';
  if (type === 'code_file') return 'warning';
  return 'success';
}

function normalizeGraphPayload(payload) {
  const fallback = graphData.value;
  const nodes = sanitizeGraphNodes(payload?.nodes);
  return {
    available: payload?.available !== false,
    stats: {
      ...fallback.stats,
      ...(payload?.stats ?? {}),
    },
    nodes,
    links: sanitizeGraphLinks(payload?.links, nodes),
    hotNodes: Array.isArray(payload?.hotNodes) ? payload.hotNodes.filter(Boolean) : [],
    recentNodes: Array.isArray(payload?.recentNodes) ? payload.recentNodes.filter(Boolean) : [],
  };
}

/**
 * 节点管理进入全局图谱时，只展示目标节点所在的连通子图。
 * 这是接口 focusNodeId 过滤之外的前端兜底，避免旧数据或缓存响应把全量图谱带回画布。
 */
function restrictGraphToFocus(graph, focusNodeId) {
  const focusId = String(focusNodeId || '');
  if (!focusId) {
    return graph;
  }
  if (!graph.nodes.some((node) => String(node.id) === focusId)) {
    return {
      ...graph,
      stats: {
        ...graph.stats,
        nodeTotal: 0,
        relationshipTotal: 0,
        documentNodes: 0,
        knowledgeNodes: 0,
        tagNodes: 0,
        categoryTotal: 0,
        codeRepositoryNodes: 0,
        codeSymbolNodes: 0,
      },
      nodes: [],
      links: [],
      hotNodes: [],
      recentNodes: [],
    };
  }

  const visibleIds = new Set([focusId]);
  const depthById = new Map([[focusId, 0]]);
  const virtualRootId = 'knowledge-hub-root';
  const queue = [focusId];
  while (queue.length) {
    const currentId = queue.shift();
    const currentDepth = depthById.get(currentId) ?? 0;
    for (const link of graph.links) {
      const source = String(link.source);
      const target = String(link.target);
      // 虚拟根节点只作为当前子图的归属标识，不继续沿它扩散到其他文档/代码库。
      if (source === virtualRootId || target === virtualRootId) {
        const managedNodeId = source === virtualRootId ? target : source;
        if (managedNodeId === currentId) visibleIds.add(virtualRootId);
        continue;
      }
      const neighborId = source === currentId ? target : target === currentId ? source : '';
      // 节点管理的“查看图谱”只展示当前节点及其直接关联关系，避免扩散到全局图谱。
      if (!neighborId || currentDepth >= 1 || visibleIds.has(neighborId)) continue;
      visibleIds.add(neighborId);
      depthById.set(neighborId, currentDepth + 1);
      queue.push(neighborId);
    }
  }

  const nodes = graph.nodes.filter((node) => visibleIds.has(String(node.id)));
  const links = graph.links.filter(
    (link) => visibleIds.has(String(link.source)) && visibleIds.has(String(link.target)),
  );
  const managedNodes = nodes.filter((node) => node.id !== virtualRootId);
  const stats = {
    ...graph.stats,
    nodeTotal: managedNodes.length,
    relationshipTotal: links.length,
    documentNodes: managedNodes.filter((node) => node.type === 'document').length,
    knowledgeNodes: managedNodes.filter((node) => node.type === 'knowledge').length,
    tagNodes: managedNodes.filter((node) => node.type === 'tag').length,
    categoryTotal: managedNodes.filter((node) => node.type === 'category').length,
    codeRepositoryNodes: managedNodes.filter((node) => node.type === 'code_repository').length,
    codeSymbolNodes: managedNodes.filter((node) => node.type === 'code_symbol').length,
  };
  return {
    ...graph,
    stats,
    nodes,
    links,
    hotNodes: graph.hotNodes.filter((node) => visibleIds.has(String(node.id))),
    recentNodes: graph.recentNodes.filter((node) => visibleIds.has(String(node.id))),
  };
}

function exportGraph() {
  const blob = new Blob([JSON.stringify(graphData.value, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `knowledge-graph-${Date.now()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

watch(locale, () => {
  // Keep the current graph layout and legend selections while changing labels.
  graphChart?.setOption({ legend: { formatter: getNodeTypeLabel } });
  resizeGraph();
}, { flush: 'post' });

function resizeGraph() {
  graphChart?.resize();
}

function disposeGraph() {
  graphChart?.dispose();
  graphChart = null;
}

watch(activeSidebar, (next) => {
  syncGraphTabToUrl(next);
  if (next === 'nodes') disposeGraph();
  scheduleSearch();
});

watch([nodePage, nodePageSize], () => {
  if (activeSidebar.value === 'nodes') scheduleSearch();
});

onMounted(() => {
  void fetchCurrentAccess().then((access) => {
    currentAccess.value = access;
    if (!visibleSidebarItems.value.some((item) => item.key === activeSidebar.value)) {
      activeSidebar.value = visibleSidebarItems.value[0]?.key || 'global';
    }
  }).catch(() => undefined);
  window.addEventListener('resize', resizeGraph);
  window.addEventListener('hashchange', handleGraphHashChange);
  loadCategories();
  scheduleSearch();
});

onUnmounted(() => {
  clearTimeout(searchTimer);
  window.removeEventListener('resize', resizeGraph);
  window.removeEventListener('hashchange', handleGraphHashChange);
  disposeGraph();
});
</script>

<template>
  <el-container class="app-shell">
    <AppHeader active="graph" />

    <el-container class="graph-workspace">
      <el-aside class="graph-sidebar" width="176px">
        <div class="graph-side-title">{{ t('core.nav.graph') }}</div>
        <button
          v-for="item in visibleSidebarItems"
          :key="item.key"
          type="button"
          class="graph-side-item"
          :aria-label="mobile && item.key === 'global' ? t('core.nav.graph') : item.label"
          :aria-pressed="activeSidebar === item.key"
          :class="{ active: activeSidebar === item.key }"
          @click="selectSidebar(item.key)"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ mobile && item.key === 'global' ? t('core.nav.graph') : item.label }}</span>
        </button>
      </el-aside>

      <el-main class="graph-main">
        <section class="graph-toolbar" @keydown.esc.capture="dismissGraphToolbar">
          <el-input
            v-model="filters.keyword"
            class="graph-search"
            clearable
            :placeholder="t('core.graph.search')"
            :prefix-icon="Search"
            @keyup.enter="runSearch"
            @clear="runSearch"
          />
          <el-button v-if="mobile" type="primary" class="graph-mobile-search" @click="runSearch">{{ t('core.search') }}</el-button>
          <el-button
            v-if="mobile"
            ref="graphFiltersButton"
            aria-controls="graph-filters"
            :aria-expanded="graphToolbarPanel === 'filters'"
            @click="toggleGraphToolbar('filters')"
          >{{ t('core.graph.filters') }}</el-button>
          <el-button
            v-if="mobile"
            ref="graphMoreButton"
            aria-controls="graph-more"
            :aria-expanded="graphToolbarPanel === 'more'"
            @click="toggleGraphToolbar('more')"
          >{{ t('core.graph.more') }}</el-button>

          <div v-show="!mobile || graphToolbarPanel === 'filters'" id="graph-filters" class="graph-toolbar-group">
            <el-select v-model="filters.nodeType" @visible-change="setGraphSelectOpen('nodeType', $event)" class="graph-filter" clearable :placeholder="t('core.graph.type')">
              <el-option
                v-for="item in nodeTypeOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
            <el-select v-model="filters.source" @visible-change="setGraphSelectOpen('source', $event)" class="graph-filter" :placeholder="t('core.graph.source')">
              <el-option
                v-for="item in graphSourceOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              />
            </el-select>
            <el-select v-model="filters.categoryId" @visible-change="setGraphSelectOpen('categoryId', $event)" class="graph-filter" clearable :placeholder="t('core.graph.category')">
              <el-option :label="t('core.graph.all')" value="" />
              <el-option
                v-for="item in categories"
                :key="item.id"
                :label="categoryDisplayName(item)"
                :value="String(item.id)"
              />
            </el-select>
            <el-button @click="resetFilters">{{ t('core.reset') }}</el-button>
          </div>
          <el-button v-if="!mobile" type="primary" @click="runSearch">{{ t('core.search') }}</el-button>
          <GraphInsights ref="insights" :manage="currentAccess.isSystemAdmin || currentAccess.permissionCodes?.some(p=>['graph:manage','graph:node_manage'].includes(p))" @changed="scheduleSearch" />
          <div v-show="!mobile || graphToolbarPanel === 'more'" id="graph-more" class="graph-toolbar-group">
            <el-button v-if="activeSidebar !== 'nodes' && filters.source !== 'code'" @click="insights.open()">{{ t('core.graph.insights') }}</el-button>
            <el-button
              v-if="filters.source !== 'document'"
              :loading="codeGraphSyncing"
              @click="syncCodeGraph"
            >
              <el-icon><Refresh /></el-icon>
              {{ t('core.graph.sync') }}
            </el-button>
            <el-button v-if="activeSidebar !== 'nodes'" class="graph-export" @click="exportGraph">
              <el-icon><Download /></el-icon>
              {{ t('core.graph.export') }}
            </el-button>
            <el-button v-else class="graph-export" @click="scheduleSearch">
              <el-icon><Refresh /></el-icon>
              {{ t('core.graph.refresh') }}
            </el-button>
          </div>
        </section>

        <section v-if="activeSidebar === 'nodes'" class="graph-node-management">
          <div class="graph-node-panel">
            <div class="graph-node-heading">
              <div>
                <strong>{{ t('core.graph.nodes') }}</strong>
                <span>{{ t('core.graph.description') }}</span>
              </div>
              <b>{{ t('core.graph.nodeCount', { count: formatNumber(nodeTotal) }) }}</b>
            </div>

            <el-table v-loading="nodeLoading" :data="nodeRows" class="graph-node-table">
              <el-table-column :label="t('core.graph.name')" min-width="260">
                <template #default="{ row }">
                  <div class="graph-node-name">
                    <strong>{{ row.name }}</strong>
                    <p>{{ row.id }}</p>
                  </div>
                </template>
              </el-table-column>
              <el-table-column :label="t('core.graph.type')" width="130">
                <template #default="{ row }">
                  <el-tag :type="getNodeTagType(row.type)" effect="light">
                    {{ getNodeTypeLabel(row.type) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column :label="t('core.graph.rawType')" width="160">
                <template #default="{ row }">
                  <span class="muted-text">{{ row.rawType || '-' }}</span>
                </template>
              </el-table-column>
              <el-table-column :label="t('core.graph.links')" width="110">
                <template #default="{ row }">
                  <strong class="graph-relation-count">{{ formatNumber(row.relationCount) }}</strong>
                </template>
              </el-table-column>
              <el-table-column :label="t('core.updated')" width="206">
                <template #default="{ row }">
                  <span class="muted-text">{{ formatDate(row.updatedAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column :label="t('core.actions')" width="192" fixed="right" align="center">
                <template #default="{ row }">
                  <el-button text type="primary" @click="locateNode(row)">
                    {{ t('core.graph.open') }}
                  </el-button>
                  <el-button
                    v-if="!row.type?.startsWith('code_')"
                    text
                    type="danger"
                    :icon="Delete"
                    :title="t('core.graph.delete')"
                    :aria-label="t('core.graph.delete')"
                    @click="deleteNode(row)"
                  />
                </template>
              </el-table-column>
              <template #empty>
                <el-empty :description="t('core.graph.noNodes')" />
              </template>
            </el-table>

            <div class="graph-node-footer">
              <span>{{ t('core.total', { count: formatNumber(nodeTotal) }) }}</span>
              <el-pagination
                v-model:current-page="nodePage"
                v-model:page-size="nodePageSize"
                background
                layout="sizes, prev, pager, next, jumper"
                :page-sizes="[10, 20, 50]"
                :total="nodeTotal"
              />
            </div>
          </div>
        </section>

        <section v-else class="graph-content">
          <div v-loading="loading" class="graph-canvas-panel">
            <div ref="graphRef" class="graph-canvas" role="img" :aria-label="t('core.nav.graph')" />
            <el-empty
              v-if="!loading && !graphData.nodes.length"
              class="graph-empty"
              :description="t('core.graph.empty')"
            >
              <p v-if="mobile" class="graph-empty-help">{{ t('core.graph.emptyHelp') }}</p>
            </el-empty>
            <div class="graph-zoom-tools">
              <span>{{ t('core.graph.visibleNodes', { count: formatNumber(graphData.nodes.length) }) }}</span>
              <span>{{ t('core.graph.visibleLinks', { count: formatNumber(graphData.links.length) }) }}</span>
            </div>
          </div>

          <aside class="graph-insight-panel">
            <section class="graph-stats-card">
              <div class="graph-panel-heading">
                <strong>{{ t('core.graph.statistics') }}</strong>
              </div>
              <div class="graph-stat-grid">
                <article v-for="card in statCards" :key="card.key">
                  <div :class="['graph-stat-icon', card.tone]">
                    <el-icon><component :is="card.icon" /></el-icon>
                  </div>
                  <div>
                    <span>{{ card.label }}</span>
                    <strong>{{ formatNumber(card.value) }}</strong>
                  </div>
                </article>
              </div>
            </section>

            <section class="graph-list-card">
              <div class="graph-panel-heading">
                <strong>{{ t('core.graph.top') }}</strong>
              </div>
              <div class="graph-ranked-list">
                <div v-for="(item, index) in graphData.hotNodes" :key="item.id">
                  <b>{{ index + 1 }}</b>
                  <span>{{ item.name }}</span>
                  <em>{{ t('core.graph.linkCount', { count: formatNumber(item.count) }) }}</em>
                </div>
                <el-empty
                  v-if="!graphData.hotNodes.length"
                  :description="t('core.graph.noTop')"
                  :image-size="48"
                />
              </div>
            </section>

            <section class="graph-list-card">
              <div class="graph-panel-heading">
                <strong>{{ t('core.graph.recent') }}</strong>
              </div>
              <div class="graph-recent-list">
                <div v-for="item in graphData.recentNodes" :key="item.id">
                  <el-icon><Link /></el-icon>
                  <span>{{ item.name }}</span>
                  <time>{{ formatDate(item.updatedAt) }}</time>
                </div>
                <el-empty
                  v-if="!graphData.recentNodes.length"
                  :description="t('core.graph.noUpdates')"
                  :image-size="48"
                />
              </div>
            </section>
          </aside>
        </section>
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped>
.graph-toolbar-group { display: contents; }

@media (width < 768px) {
  .graph-workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); }
  .graph-workspace .graph-sidebar {
    display: flex;
    width: 100%;
    gap: 6px;
    padding: 6px 10px;
    border-right: 0;
    border-bottom: 1px solid var(--el-border-color-light);
  }
  .graph-side-title { display: none; }
  .graph-sidebar .graph-side-item { width: auto; min-height: 44px; margin: 0; padding: 4px 10px; }
  .graph-sidebar .graph-side-item span { display: inline; }
  .graph-main .graph-toolbar {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    padding: 8px;
  }
  .graph-toolbar .graph-search { grid-column: 1; width: 100%; min-width: 0; }
  .graph-toolbar .el-button { width: 100%; min-height: 44px; margin: 0; white-space: normal; }
  .graph-toolbar-group { display: grid; grid-column: 1 / -1; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .graph-toolbar-group .graph-filter { grid-column: auto; width: 100%; min-width: 0; }
  .graph-empty-help { margin: 0 12px; text-align: center; overflow-wrap: anywhere; }
}
</style>
