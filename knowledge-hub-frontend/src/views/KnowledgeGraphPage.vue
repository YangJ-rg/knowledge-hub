<script setup>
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
import { fetchCurrentAccess } from '../lib/moduleAccess.js';

use([CanvasRenderer, GraphChart, LegendComponent, TooltipComponent]);

const sidebarItems = [
  { key: 'global', label: '全局图谱', icon: Share },
  { key: 'nodes', label: '节点管理', icon: Connection },
];
const sidebarKeys = new Set(sidebarItems.map((item) => item.key));
const insights = ref(null);
const currentAccess = ref({ permissionCodes: [], isSystemAdmin: false });
const visibleSidebarItems = computed(() => {
  if (currentAccess.value.isSystemAdmin) return sidebarItems;
  const permissions = currentAccess.value.permissionCodes || [];
  return sidebarItems.filter((item) => item.key === 'global'
    ? permissions.includes('graph:global_view') || permissions.includes('graph:read')
    : permissions.includes('graph:node_view') || permissions.includes('graph:read'));
});

const nodeTypeOptions = [
  { value: '', label: '全部' },
  { value: 'document', label: '文档' },
  { value: 'knowledge', label: '知识点' },
  { value: 'tag', label: '标签' },
  { value: 'category', label: '业务分类' },
  { value: 'code_repository', label: '代码库' },
  { value: 'code_file', label: '代码文件' },
  { value: 'code_symbol', label: '代码符号' },
];

const graphSourceOptions = [
  { value: 'all', label: '全部图谱' },
  { value: 'document', label: '文档图谱' },
  { value: 'code', label: '代码图谱' },
];

const graphRef = ref(null);
let graphChart = null;
let graphRequestVersion = 0;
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
    label: '节点总数',
    value: graphData.value.stats.nodeTotal,
    icon: Grid,
    tone: 'blue',
  },
  {
    key: 'relationshipTotal',
    label: '关系总数',
    value: graphData.value.stats.relationshipTotal,
    icon: Share,
    tone: 'green',
  },
  {
    key: 'documentNodes',
    label: '文档节点',
    value: graphData.value.stats.documentNodes,
    icon: Files,
    tone: 'blue',
  },
  {
    key: 'knowledgeNodes',
    label: '知识点',
    value: graphData.value.stats.knowledgeNodes,
    icon: Collection,
    tone: 'mint',
  },
  {
    key: 'tagNodes',
    label: '标签',
    value: graphData.value.stats.tagNodes,
    icon: PriceTag,
    tone: 'purple',
  },
  {
    key: 'categoryTotal',
    label: '业务分类',
    value: graphData.value.stats.categoryTotal,
    icon: Folder,
    tone: 'orange',
  },
  {
    key: 'codeRepositoryNodes',
    label: '代码库',
    value: graphData.value.stats.codeRepositoryNodes,
    icon: Connection,
    tone: 'purple',
  },
  {
    key: 'codeSymbolNodes',
    label: '代码符号',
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
  if (focusChanged && nextTab === 'global') void loadGraph();
}

async function loadGraph() {
  const requestVersion = ++graphRequestVersion;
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

    const payload = await fetchJson(`/api/graph/overview?${params.toString()}`);
    // 页面快速切换筛选条件时，丢弃较早返回的全局图谱响应，避免覆盖当前节点图谱。
    if (requestVersion !== graphRequestVersion) return;
    const normalized = normalizeGraphPayload(payload);
    graphData.value = focusNodeId
      ? restrictGraphToFocus(normalized, focusNodeId)
      : normalized;
    await nextTick();
    renderGraph();
  } catch (err) {
    if (requestVersion === graphRequestVersion) {
      ElMessage.error(err instanceof Error ? err.message : '知识图谱加载失败');
    }
  } finally {
    if (requestVersion === graphRequestVersion) loading.value = false;
  }
}

const latestRequest = useLatestRequest();
async function loadNodes() {
  nodeLoading.value = true;
  const signal = latestRequest();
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
    ElMessage.error(err instanceof Error ? err.message : '节点列表加载失败');
  } finally {
    if (!signal.aborted) nodeLoading.value = false;
  }
}

async function syncCodeGraph() {
  try {
    codeGraphSyncing.value = true;
    await fetchJson('/api/graph/code/sync', { method: 'POST' });
    ElMessage.success('代码图谱已同步');
    await Promise.all([loadGraph(), activeSidebar.value === 'nodes' ? loadNodes() : Promise.resolve()]);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '代码图谱同步失败');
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
  nodePage.value = 1;
  runSearch();
}

function runSearch() {
  // 手动搜索退出节点定位模式，避免用户后续搜索仍被旧节点 ID 限制。
  filters.value.focusNodeId = '';
  syncGraphTabToUrl(activeSidebar.value);
  if (activeSidebar.value === 'nodes') {
    nodePage.value = 1;
    loadNodes();
    return;
  }

  loadGraph();
}

async function locateNode(row) {
  activeSidebar.value = 'global';
  filters.value.focusNodeId = String(row?.id ?? '');
  filters.value.keyword = String(row?.name ?? '');
  filters.value.nodeType = '';
  filters.value.categoryId = '';
  filters.value.source = row?.type?.startsWith?.('code_') ? 'code' : 'document';
  await nextTick();
  await loadGraph();
}

async function deleteNode(row) {
  try {
    await ElMessageBox.confirm(
      `确定删除图谱节点「${row.name}」吗？该节点关联关系会一并删除。`,
      '删除节点',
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
    await fetchJson('/api/graph/nodes', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: row.id,
        type: row.type,
      }),
    });
    ElMessage.success('节点已删除');
    if (nodeRows.value.length === 1 && nodePage.value > 1) {
      nodePage.value -= 1;
    }
    await Promise.all([loadNodes(), loadGraph()]);
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '删除节点失败');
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
          ? [`${data.sourceName ?? data.source} → ${data.label} → ${data.targetName ?? data.target}`]
          : [data.name, getNodeTypeLabel(data.type)];
        const evidence = data.evidence;
        if (evidence?.text) {
          lines.push(`「${evidence.text}」`, [
            evidence.title, evidence.page ? `第 ${evidence.page} 页` : '',
            evidence.count > 1 ? `共 ${evidence.count} 条记录` : '',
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
      data: ['文档', '知识点', '标签', '业务分类', '代码库', '代码文件', '代码符号'],
    },
    series: [
      {
        type: 'graph',
        layout: 'force',
        roam: true,
        draggable: true,
        focusNodeAdjacency: true,
        categories: [
          { name: '文档' },
          { name: '知识点' },
          { name: '标签' },
          { name: '业务分类' },
          { name: '代码库' },
          { name: '代码文件' },
          { name: '代码符号' },
        ],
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
          formatter: ({ data }) => data.label,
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
    label: String(link.label || '关联'),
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
  return nodeTypeOptions.find((item) => item.value === type)?.label ?? '知识点';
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

function formatNumber(value) {
  return Number(value ?? 0).toLocaleString('zh-CN');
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



function resizeGraph() {
  graphChart?.resize();
}

function disposeGraph() {
  graphChart?.dispose();
  graphChart = null;
}

watch(
  () => graphData.value.nodes,
  () => {
    nextTick(renderGraph);
  },
);

watch(activeSidebar, async (next) => {
  syncGraphTabToUrl(next);
  if (next === 'nodes') {
    disposeGraph();
    await loadNodes();
    return;
  }
  await nextTick();
  renderGraph();
});

watch([nodePage, nodePageSize], () => {
  if (activeSidebar.value === 'nodes') {
    loadNodes();
  }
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
  if (activeSidebar.value === 'nodes') {
    loadNodes();
  } else {
    loadGraph();
  }
});

onUnmounted(() => {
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
        <div class="graph-side-title">知识图谱</div>
        <button
          v-for="item in visibleSidebarItems"
          :key="item.key"
          type="button"
          class="graph-side-item"
          :class="{ active: activeSidebar === item.key }"
          @click="selectSidebar(item.key)"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
        </button>
      </el-aside>

      <el-main class="graph-main">
        <section class="graph-toolbar">
          <el-input
            v-model="filters.keyword"
            class="graph-search"
            clearable
            placeholder="请输入关键词搜索图谱..."
            :prefix-icon="Search"
            @keyup.enter="runSearch"
            @clear="runSearch"
          />
          <el-select v-model="filters.nodeType" class="graph-filter" clearable placeholder="节点类型">
            <el-option
              v-for="item in nodeTypeOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
          <el-select v-model="filters.source" class="graph-filter" placeholder="图谱来源">
            <el-option
              v-for="item in graphSourceOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
          <el-select v-model="filters.categoryId" class="graph-filter" clearable placeholder="业务分类">
            <el-option label="全部" value="" />
            <el-option
              v-for="item in categories"
              :key="item.id"
              :label="item.label"
              :value="String(item.id)"
            />
          </el-select>
          <el-button v-if="activeSidebar !== 'nodes' && filters.source !== 'code'" @click="insights.open()">图谱分析</el-button>
          <GraphInsights ref="insights" :manage="currentAccess.isSystemAdmin || currentAccess.permissionCodes?.some(p=>['graph:manage','graph:node_manage'].includes(p))" @changed="loadGraph" />
          <el-button @click="resetFilters">重置</el-button>
          <el-button type="primary" @click="runSearch">搜索</el-button>
          <el-button
            v-if="filters.source !== 'document'"
            :loading="codeGraphSyncing"
            @click="syncCodeGraph"
          >
            <el-icon><Refresh /></el-icon>
            同步代码图谱
          </el-button>
          <el-button v-if="activeSidebar !== 'nodes'" class="graph-export" @click="exportGraph">
            <el-icon><Download /></el-icon>
            导出图谱
          </el-button>
          <el-button v-else class="graph-export" @click="loadNodes">
            <el-icon><Refresh /></el-icon>
            刷新列表
          </el-button>
        </section>

        <section v-if="activeSidebar === 'nodes'" class="graph-node-management">
          <div class="graph-node-panel">
            <div class="graph-node-heading">
              <div>
                <strong>节点管理</strong>
                <span>查看 Neo4j 图谱中的文档知识与代码结构节点</span>
              </div>
              <b>共 {{ nodeTotal }} 个节点</b>
            </div>

            <el-table v-loading="nodeLoading" :data="nodeRows" class="graph-node-table">
              <el-table-column label="节点名称" min-width="260">
                <template #default="{ row }">
                  <div class="graph-node-name">
                    <strong>{{ row.name }}</strong>
                    <p>{{ row.id }}</p>
                  </div>
                </template>
              </el-table-column>
              <el-table-column label="节点类型" width="130">
                <template #default="{ row }">
                  <el-tag :type="getNodeTagType(row.type)" effect="light">
                    {{ getNodeTypeLabel(row.type) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="原始类型" width="160">
                <template #default="{ row }">
                  <span class="muted-text">{{ row.rawType || '-' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="关联数" width="110">
                <template #default="{ row }">
                  <strong class="graph-relation-count">{{ row.relationCount }}</strong>
                </template>
              </el-table-column>
              <el-table-column label="更新时间" width="190">
                <template #default="{ row }">
                  <span class="muted-text">{{ formatDate(row.updatedAt) }}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="168" fixed="right" align="center">
                <template #default="{ row }">
                  <el-button text type="primary" @click="locateNode(row)">
                    查看图谱
                  </el-button>
                  <el-button
                    v-if="!row.type?.startsWith('code_')"
                    text
                    type="danger"
                    :icon="Delete"
                    title="删除节点"
                    @click="deleteNode(row)"
                  />
                </template>
              </el-table-column>
              <template #empty>
                <el-empty description="暂无节点数据" />
              </template>
            </el-table>

            <div class="graph-node-footer">
              <span>共 {{ nodeTotal }} 条</span>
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
            <div ref="graphRef" class="graph-canvas" />
            <el-empty
              v-if="!loading && !graphData.nodes.length"
              class="graph-empty"
              description="暂无图谱数据"
            />
            <div class="graph-zoom-tools">
              <span>{{ graphData.nodes.length }} 节点</span>
              <span>{{ graphData.links.length }} 关系</span>
            </div>
          </div>

          <aside class="graph-insight-panel">
            <section class="graph-stats-card">
              <div class="graph-panel-heading">
                <strong>图谱数据统计</strong>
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
                <strong>热门知识点 Top 5</strong>
              </div>
              <div class="graph-ranked-list">
                <div v-for="(item, index) in graphData.hotNodes" :key="item.id">
                  <b>{{ index + 1 }}</b>
                  <span>{{ item.name }}</span>
                  <em>关联数：{{ item.count }}</em>
                </div>
                <el-empty
                  v-if="!graphData.hotNodes.length"
                  description="暂无热门节点"
                  :image-size="48"
                />
              </div>
            </section>

            <section class="graph-list-card">
              <div class="graph-panel-heading">
                <strong>最近更新的节点</strong>
              </div>
              <div class="graph-recent-list">
                <div v-for="item in graphData.recentNodes" :key="item.id">
                  <el-icon><Link /></el-icon>
                  <span>{{ item.name }}</span>
                  <time>{{ formatDate(item.updatedAt) }}</time>
                </div>
                <el-empty
                  v-if="!graphData.recentNodes.length"
                  description="暂无更新节点"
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
