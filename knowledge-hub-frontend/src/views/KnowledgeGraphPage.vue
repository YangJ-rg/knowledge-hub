<script setup>
import { t, locale, formatDate, formatNumber } from '../i18n';
import { useLatestRequest, requestJson as fetchJson } from '../lib/requests';
import { GraphChart } from 'echarts/charts';
import { LegendComponent, TooltipComponent } from 'echarts/components';
import { init, use } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { computed, nextTick, onBeforeUnmount, onMounted, onUnmounted, ref, watch } from 'vue';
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
import { getAuthSession } from '../lib/auth.js';
import { downloadGraphImage, graphEdgeKey, graphNodeKey, graphRootId, oneHop, shortestGraphPath } from '../lib/graphExploration.js';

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
const canvasPanel = ref(null);
const fullscreenButton = ref(null);
const fullscreenDialog = ref(null);
const nativeFullscreen = ref(false);
const pageFullscreen = ref(false);
const fullscreen = computed(() => nativeFullscreen.value || pageFullscreen.value);
let fullscreenRequest;
let fullscreenEscapeReserved = false;
const explore = (key, params) => t(`core.graph.explore.${key}`, params);
const entityTypes = ref([]);
const relationTypes = ref([]);
const selectedNodeId = ref('');
const localNodeId = ref('');
const pathStart = ref('');
const pathEnd = ref('');
const pathOpen = ref(false);
const filtersOpen = ref(false);
const toolsOpen = ref(false);
const filterToggle = ref(null);
const toolsToggle = ref(null);
const relationshipButton = ref(null);
const graphStatus = ref('');
const expanding = ref(false);
const exporting = ref(false);
const scopeRecovery = ref(false);
const scopeLoadFailed = ref(false);
const scopeVersion = ref(0);
const expanded = ref(new Set());
const expansionLimit = 8;
const standardColors = ['#2478ff', '#22c55e', '#8b5cf6', '#f59e0b', '#0ea5e9', '#64748b', '#14b8a6'];
const lightGraph = {
  edge: '#aebbd0', mutedEdge: '#cbd5e1', path: '#7c3aed', neighbor: '#164a9a',
  outline: '#fff', label: '#344054', secondary: '#667085', tooltip: '#111928', tooltipText: '#fff',
};
const darkGraph = {
  edge: '#9aabc3', mutedEdge: '#64748b', path: '#d8b4fe', neighbor: '#93c5fd',
  outline: '#172235', label: '#f1f5f9', secondary: '#cbd5e1', tooltip: '#e2e8f0', tooltipText: '#172235',
};
const darkGraphPreference = window.matchMedia('(prefers-color-scheme: dark)');
const graphPalette = ref(darkGraphPreference.matches ? darkGraph : lightGraph);
let loadedQueries = [];
let interactionRevision = 0;
let localViewport;
let pathPreviousSelection = '';
let explorationOwner = '';
let evidenceEdge = '';
let renderedNodeIndices = new Map();
let locatedNodeId = '';
let locationFrame = null;
let expansionController;
let exportController;
const userIdentity = () => String(getAuthSession()?.user?.id ?? '');
const relationType = (link) => link.type || link.label || 'relates';
let graphChart = null;
let chartResizeObserver;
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
const emptyStats = {
  nodeTotal: 0,
  relationshipTotal: 0,
  documentNodes: 0,
  knowledgeNodes: 0,
  tagNodes: 0,
  categoryTotal: 0,
  codeRepositoryNodes: 0,
  codeSymbolNodes: 0,
};
const graphData = ref({
  available: true,
  stats: emptyStats,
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

const relationOptions = computed(() => [...new Map(graphData.value.links.map(
  (link) => [relationType(link), link.label || relationType(link)],
)).entries()]);
function entityKind(node) {
  const kind = String(node.rawType ?? '').trim().toLowerCase();
  return node.type === 'knowledge' && /^\p{L}[\p{L}_ -]{0,47}$/u.test(kind) ? kind : node.type;
}
const entityOptions = computed(() => [...new Map(graphData.value.nodes.map(
  (node) => [entityKind(node), describeKind(node)],
)).entries()]);
const visibleGraph = computed(() => {
  const graph = localNodeId.value ? oneHop(graphData.value, localNodeId.value) : graphData.value;
  const nodes = graph.nodes.filter((node) => !entityTypes.value.length || entityTypes.value.includes(entityKind(node)));
  const ids = new Set(nodes.map(({ id }) => id));
  const links = graph.links.filter((link) => ids.has(link.source) && ids.has(link.target)
    && (!relationTypes.value.length || relationTypes.value.includes(relationType(link))));
  return { nodes, links };
});
const visibleNodeMap = computed(() => new Map(visibleGraph.value.nodes.map((node) => [node.id, node])));
const nodeOptionLabels = computed(() => {
  const labels = new Map();
  const groups = new Map();
  for (const node of graphData.value.nodes) {
    const label = [node.name, describeKind(node), node.displayContext].filter(Boolean).join(' · ');
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(node.id);
  }
  for (const [label, ids] of groups) ids.forEach((id, index) => labels.set(id,
    ids.length === 1 ? label : explore('duplicate', { label, index: formatNumber(index + 1) }),
  ));
  return labels;
});
const selectedNode = computed(() => visibleNodeMap.value.get(selectedNodeId.value));
const localNode = computed(() => graphData.value.nodes.find((node) => node.id === localNodeId.value));
const pathHidden = computed(() => [pathStart.value, pathEnd.value].some((id) => id && !visibleNodeMap.value.has(id)));
const path = computed(() => pathStart.value && pathEnd.value && pathStart.value !== pathEnd.value && !pathHidden.value
  ? shortestGraphPath(visibleGraph.value.links, pathStart.value, pathEnd.value) : []);
const pathNodeIds = computed(() => new Set(path.value.flatMap(({ source, target }) => [source, target])));
const pathEdgeIds = computed(() => new Set(path.value.map(graphEdgeKey)));
const focusNeighbors = computed(() => {
  if (!selectedNode.value) return new Set();
  return new Set([selectedNode.value.id, ...oneHop(visibleGraph.value, selectedNode.value.id).nodes.map(({ id }) => id)]);
});
const accessibleLinks = computed(() => selectedNode.value ? oneHop(visibleGraph.value, selectedNode.value.id).links : visibleGraph.value.links);
const relationshipKey = ref('');
const selectedRelationship = computed(() => accessibleLinks.value.find((link) => graphEdgeKey(link) === relationshipKey.value));
const scopeText = computed(() => [explore('scope'), localNode.value
  ? explore('localScope', { name: localNode.value.name }) : explore('loadedScope'),
  t('core.graph.visibleNodes', { count: formatNumber(visibleGraph.value.nodes.length) }),
  t('core.graph.visibleLinks', { count: formatNumber(visibleGraph.value.links.length) }),
].filter(Boolean).join(' · '));

function checkExplorationOwner() {
  if ((!loadedQueries.length && !nodeTotal.value) || explorationOwner === userIdentity()) return true;
  invalidateGraphScope();
  return false;
}

function selectGraphNode(id, locate = false) {
  if (!checkExplorationOwner() || !visibleNodeMap.value.has(id)) return;
  if (selectedNodeId.value !== id) {
    releaseGraphLocation();
    expansionController?.abort();
    expanding.value = false;
    graphStatus.value = '';
  }
  selectedNodeId.value = id;
  if (locate) {
    locatedNodeId = id;
    queueGraphLocation();
  }
}

function releaseGraphLocation() {
  locatedNodeId = '';
  if (locationFrame !== null) cancelAnimationFrame(locationFrame);
  locationFrame = null;
}

function queueGraphLocation() {
  if (!locatedNodeId || locationFrame !== null) return;
  const id = locatedNodeId;
  // Force layout renders after each step, including steps after `finished` fires.
  // Defer the correction until the current ECharts update is out of its render cycle.
  locationFrame = requestAnimationFrame(() => {
    locationFrame = null;
    if (!graphChart || loading.value || locatedNodeId !== id) return;
    if (selectedNodeId.value !== id || !visibleNodeMap.value.has(id) || explorationOwner !== userIdentity()) {
      releaseGraphLocation();
      return;
    }
    const point = graphPoint(id);
    if (!point) return;
    const dx = graphChart.getWidth() / 2 - point[0];
    const dy = graphChart.getHeight() / 2 - point[1];
    if (Math.hypot(dx, dy) <= 1) return;
    interactionRevision++;
    graphChart.dispatchAction({ type: 'graphRoam', seriesIndex: 0, dx, dy }, { silent: true });
  });
}

function describeNode(node) {
  return nodeOptionLabels.value.get(node.id) || node.name;
}

function describeKind(node) {
  const kind = entityKind(node);
  const localized = t(`core.graph.kind.${kind}`);
  return localized !== `core.graph.kind.${kind}` ? localized : kind === node.type ? getNodeTypeLabel(node.type) : kind;
}

function graphPoint(id) {
  const index = renderedNodeIndices.get(id);
  const data = graphChart?.getModel().getSeriesByIndex(0)?.getData();
  if (index == null || !data || index >= data.count() || data.getId(index) !== id) return null;
  const position = data.getItemLayout(index);
  if (!position?.length || !position.every(Number.isFinite)) return null;
  const point = graphChart.convertToPixel({ seriesIndex: 0 }, position);
  return point?.every(Number.isFinite) ? point : null;
}

function describeEdge(link) {
  return `${visibleNodeMap.value.get(link.source)?.name ?? link.source} → ${link.label || relationType(link)} → ${visibleNodeMap.value.get(link.target)?.name ?? link.target}`;
}

function openRelationship(link, trigger) {
  if (!checkExplorationOwner() || loading.value || !link) return;
  const key = graphEdgeKey(link);
  if (!visibleGraph.value.links.some((item) => graphEdgeKey(item) === key)) return;
  evidenceEdge = key;
  insights.value?.openRelation(link.evidence?.id, describeEdge(link), trigger);
}

function overviewUrl(params) {
  return `/api/graph/overview?${params.toString()}`;
}

async function expandNode(id = selectedNodeId.value) {
  const node = visibleNodeMap.value.get(id);
  if (!checkExplorationOwner() || !node || loading.value || expanding.value || exporting.value || id === graphRootId) return;
  if (expanded.value.has(id) || expanded.value.size >= expansionLimit) return;
  selectGraphNode(id);
  const controller = new AbortController();
  expansionController = controller;
  const owner = explorationOwner;
  const params = new URLSearchParams(loadedQueries[0]);
  params.delete('nodeType');
  params.delete('keyword');
  const source = node.type.startsWith('code_') ? 'code' : 'document';
  params.set('source', source);
  if (source === 'code') params.delete('categoryId');
  params.set('focusNodeId', id);
  params.set('subgraph', '1');
  expanding.value = true;
  graphStatus.value = '';
  try {
    const payload = await fetchJson(overviewUrl(params), { signal: controller.signal, cache: 'reload', handleAuthErrorsLocally: true });
    if (controller.signal.aborted) return;
    if (owner !== userIdentity() || payload.available !== true) {
      invalidateGraphScope();
      return;
    }
    const result = normalizeGraphPayload(payload);
    if (!result.nodes.some((item) => item.id === id)) {
      invalidateGraphScope();
      return;
    }
    const neighbors = oneHop(result, id);
    neighbors.links = neighbors.links.filter((link) => link.source !== graphRootId && link.target !== graphRootId);
    neighbors.nodes = neighbors.nodes.filter((item) => item.id !== graphRootId);
    const nodes = new Map(graphData.value.nodes.map((item) => [item.id, item]));
    const links = new Map(graphData.value.links.map((link) => [graphEdgeKey(link), link]));
    let added = 0;
    for (const item of neighbors.nodes) nodes.set(item.id, item);
    for (const link of neighbors.links) {
      const key = graphEdgeKey(link);
      if (!links.has(key)) added++;
      links.set(key, link);
    }
    graphData.value = { ...graphData.value, nodes: [...nodes.values()], links: [...links.values()] };
    loadedQueries.push(params);
    expanded.value = new Set([...expanded.value, id]);
    if (selectedNodeId.value === id) {
      graphStatus.value = !neighbors.links.length ? explore('noNeighbors') : explore('expanded', { count: formatNumber(added) });
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    if (owner !== userIdentity() || [401, 403, 404].includes(error.status)) invalidateGraphScope();
    else graphStatus.value = explore('expandFailed');
  } finally {
    if (expansionController === controller) expanding.value = false;
  }
}

function toggleLocal() {
  if (!checkExplorationOwner() || loading.value) return;
  if (localNodeId.value) {
    releaseGraphLocation();
    localNodeId.value = '';
    const viewport = localViewport;
    localViewport = undefined;
    nextTick(() => {
      if (!localNodeId.value && !loading.value && viewport) graphChart?.setOption({ series: [viewport] });
    });
  } else if (selectedNode.value) {
    const series = graphChart?.getOption().series?.[0];
    localViewport = { zoom: series?.zoom ?? 1, center: series?.center ?? null };
    localNodeId.value = selectedNodeId.value;
    interactionRevision++;
    graphChart?.setOption({ series: [{ zoom: 1, center: null }] });
  }
}

function clearNodeSelection() {
  expansionController?.abort();
  expanding.value = false;
  selectedNodeId.value = '';
  releaseGraphLocation();
  graphStatus.value = '';
}

function resetViewport() {
  releaseGraphLocation();
  interactionRevision++;
  graphChart?.setOption({ series: [{ zoom: 1, center: null }] });
}

async function toggleFullscreen() {
  if (pageFullscreen.value) {
    closePageFullscreen();
    return;
  }
  if (nativeFullscreen.value) {
    void exitNativeFullscreen(canvasPanel.value);
    return;
  }
  const panel = canvasPanel.value;
  if (!panel || fullscreenRequest) return;
  const request = { panel };
  fullscreenRequest = request;
  try {
    if (document.fullscreenEnabled && typeof panel.requestFullscreen === 'function') await panel.requestFullscreen();
  } catch {
    // An embedding host can deny native fullscreen even for a trusted click.
  } finally {
    if (fullscreenRequest === request) fullscreenRequest = undefined;
  }
  if (request.cancelled || canvasPanel.value !== panel || activeSidebar.value !== 'global') {
    void exitNativeFullscreen(panel);
    return;
  }
  if (document.fullscreenElement === panel) return;
  try {
    fullscreenDialog.value.showModal();
    pageFullscreen.value = true;
    refreshFullscreenLayout(true);
  } catch {
    graphStatus.value = explore('fullscreenUnavailable');
  }
}

async function exitNativeFullscreen(panel) {
  if (!panel || document.fullscreenElement !== panel) return;
  try {
    await document.exitFullscreen();
  } catch {
    if (canvasPanel.value === panel) graphStatus.value = explore('fullscreenUnavailable');
  }
}

function closePageFullscreen(restoreFocus = true) {
  if (!pageFullscreen.value) return;
  pageFullscreen.value = false;
  fullscreenEscapeReserved = false;
  fullscreenDialog.value?.close();
  if (restoreFocus) refreshFullscreenLayout(true);
}

function reserveFullscreenEscape() {
  // Capture before a select or evidence drawer consumes Esc and closes itself.
  fullscreenEscapeReserved = Boolean(canvasPanel.value?.querySelector(
    '[role="combobox"][aria-expanded="true"], .el-overlay:not([style*="display: none"])',
  ));
}

function cancelPageFullscreen(event) {
  event.preventDefault();
  if (!fullscreenEscapeReserved) closePageFullscreen();
  fullscreenEscapeReserved = false;
}

function leaveGraphFullscreen() {
  if (fullscreenRequest) {
    fullscreenRequest.cancelled = true;
    fullscreenRequest = undefined;
  }
  closePageFullscreen(false);
  void exitNativeFullscreen(canvasPanel.value);
}

function fullscreenChanged() {
  const previouslyFullscreen = nativeFullscreen.value;
  nativeFullscreen.value = Boolean(canvasPanel.value && document.fullscreenElement === canvasPanel.value);
  if (previouslyFullscreen !== nativeFullscreen.value) refreshFullscreenLayout(previouslyFullscreen);
}

function refreshFullscreenLayout(restoreFocus) {
  interactionRevision++;
  nextTick(() => {
    resizeGraph();
    if (restoreFocus && activeSidebar.value === 'global') {
      (fullscreenButton.value ?? toolsToggle.value)?.$el?.focus();
    }
  });
}

function usePathEndpoint(field, id) {
  if (id && !visibleNodeMap.value.has(id)) return;
  if (id && (field === 'start' ? pathEnd.value : pathStart.value) === id) {
    graphStatus.value = explore('differentEndpoints');
    return;
  }
  graphStatus.value = '';
  if (id && !pathStart.value && !pathEnd.value) pathPreviousSelection = selectedNodeId.value;
  if (field === 'start') pathStart.value = id || '';
  else pathEnd.value = id || '';
  pathOpen.value = true;
}

function clearPath() {
  pathStart.value = '';
  pathEnd.value = '';
  selectedNodeId.value = pathPreviousSelection;
  pathPreviousSelection = '';
}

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
  const owner = userIdentity();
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

    const payload = await fetchJson(overviewUrl(params), { signal, cache: 'reload', handleAuthErrorsLocally: scopeRecovery.value });
    // 页面快速切换筛选条件时，丢弃较早返回的全局图谱响应，避免覆盖当前节点图谱。
    if (signal.aborted) return;
    if (owner !== userIdentity()) {
      invalidateGraphScope();
      return;
    }
    if (scopeRecovery.value && payload?.available !== true) {
      scopeLoadFailed.value = true;
      return;
    }
    loadedQueries = payload?.available !== false ? [params] : [];
    explorationOwner = owner;
    const normalized = normalizeGraphPayload(payload);
    graphData.value = focusNodeId
      ? restrictGraphToFocus(normalized, focusNodeId)
      : normalized;
    if (focusNodeId && graphData.value.nodes.some((node) => node.id === focusNodeId)) selectedNodeId.value = focusNodeId;
    scopeRecovery.value = false;
    await nextTick();
    if (!signal.aborted) renderGraph();
  } catch (err) {
    if (!signal.aborted) {
      if (scopeRecovery.value) scopeLoadFailed.value = true;
      ElMessage.error(err instanceof Error ? err.message : t('core.graph.loadError'));
    }
  } finally {
    if (!signal.aborted) loading.value = false;
  }
}

async function loadNodes(signal) {
  const owner = userIdentity();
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

    const payload = await fetchJson(`/api/graph/nodes?${params.toString()}`, { signal, cache: 'reload', handleAuthErrorsLocally: scopeRecovery.value });
    if (signal.aborted) return;
    if (owner !== userIdentity()) {
      invalidateGraphScope();
      return;
    }
    explorationOwner = owner;
    nodeRows.value = Array.isArray(payload.items) ? payload.items : [];
    nodeTotal.value = Number(payload.total ?? 0);
    scopeRecovery.value = false;
  } catch (err) {
    if (signal.aborted) return;
    nodeRows.value = [];
    nodeTotal.value = 0;
    if (scopeRecovery.value) scopeLoadFailed.value = true;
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

function invalidateGraphScope() {
  if (filters.value.focusNodeId) filters.value.keyword = '';
  scheduleSearch(explore('scopeChanged'), true);
}

function scheduleSearch(message = '', invalidated = false) {
  clearTimeout(searchTimer);
  // 切换页面、分页与点击搜索可能同时发生，只提交最后一次查询。
  const signal = latestRequest();
  scopeRecovery.value = invalidated || scopeRecovery.value;
  if (invalidated) scopeVersion.value++;
  scopeLoadFailed.value = false;
  loading.value = activeSidebar.value !== 'nodes';
  nodeLoading.value = activeSidebar.value === 'nodes';
  interactionRevision++;
  expansionController?.abort();
  exportController?.abort();
  expansionController = undefined;
  exportController = undefined;
  expanding.value = false;
  exporting.value = false;
  expanded.value = new Set();
  loadedQueries = [];
  selectedNodeId.value = '';
  releaseGraphLocation();
  localNodeId.value = '';
  localViewport = undefined;
  pathStart.value = '';
  pathEnd.value = '';
  relationshipKey.value = '';
  pathPreviousSelection = '';
  if (scopeRecovery.value) pathOpen.value = false;
  evidenceEdge = '';
  insights.value?.close?.();
  entityTypes.value = [];
  relationTypes.value = [];
  graphStatus.value = (typeof message === 'string' && message) || (scopeRecovery.value ? explore('scopeChanged') : '');
  graphData.value = { available: true, stats: emptyStats, nodes: [], links: [], hotNodes: [], recentNodes: [] };
  nodeRows.value = [];
  if (scopeRecovery.value || activeSidebar.value !== 'nodes' || explorationOwner !== userIdentity()) nodeTotal.value = 0;
  if (scopeRecovery.value) disposeGraph();
  else graphChart?.clear();
  renderedNodeIndices.clear();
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
    if (typeof ResizeObserver !== 'undefined') {
      chartResizeObserver = new ResizeObserver(() => {
        if (graphChart && (graphChart.getWidth() !== graphRef.value?.clientWidth || graphChart.getHeight() !== graphRef.value?.clientHeight)) resizeGraph();
      });
      chartResizeObserver.observe(graphRef.value);
    }
    graphChart.on('click', ({ dataType, data }) => {
      if (dataType === 'node') selectGraphNode(data.id);
      if (dataType === 'edge') openRelationship(data, graphRef.value);
    });
    graphChart.on('dblclick', ({ dataType, data }) => {
      if (dataType === 'node') void expandNode(data.id);
    });
    graphChart.on('graphroam', () => {
      releaseGraphLocation();
      interactionRevision++;
    });
    graphChart.on('rendered', queueGraphLocation);
    graphChart.getZr?.().on('dragstart', releaseGraphLocation);
  }
}

function edgeAppearance(link, palette = graphPalette.value) {
  const onPath = pathEdgeIds.value.has(graphEdgeKey(link));
  const adjacent = Boolean(selectedNode.value) && [link.source, link.target].includes(selectedNodeId.value);
  if (onPath) return { color: palette.path, width: 4, opacity: 1 };
  if (adjacent && !path.value.length) return { color: palette.neighbor, width: 3, opacity: 1 };
  if (path.value.length || selectedNode.value) return { color: palette.mutedEdge, width: 1, opacity: 0.55 };
  return { color: palette.edge, width: 1.3, opacity: 1 };
}

function nodeOutline(id, palette = graphPalette.value) {
  if (pathNodeIds.value.has(id)) return palette.path;
  return focusNeighbors.value.has(id) ? palette.neighbor : palette.outline;
}

function nodeOpacity(id) {
  if (path.value.length) return pathNodeIds.value.has(id) ? 1 : 0.38;
  if (selectedNode.value) return focusNeighbors.value.has(id) ? 1 : 0.38;
  return 1;
}

function renderGraph() {
  if (activeSidebar.value === 'nodes' || scopeRecovery.value) return;
  initGraph();
  if (!graphChart) return;

  const { nodes, links } = visibleGraph.value;
  const palette = graphPalette.value;
  renderedNodeIndices = new Map(nodes.map(({ id }, index) => [id, index]));

  graphChart.setOption({
    color: standardColors,
    tooltip: {
      trigger: 'item',
      backgroundColor: palette.tooltip,
      borderWidth: 0,
      textStyle: { color: palette.tooltipText },
      confine: true,
      extraCssText: 'max-width:min(360px,80vw);white-space:normal;overflow-wrap:anywhere;line-height:1.65;',
      formatter: ({ dataType, data }) => {
        const lines = dataType === 'edge'
          ? [`${data.sourceName ?? data.source} → ${data.label || t('core.graph.related')} → ${data.targetName ?? data.target}`]
          : [data.name, describeKind(data)];
        return lines.map(line => String(line).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')).join('<br/>');
      },
    },
    legend: {
      selectedMode: false,
      bottom: 8,
      left: 16,
      itemWidth: 10,
      itemHeight: 10,
      textStyle: { color: palette.secondary, fontSize: 12 },
      data: nodeTypeOptions.value.slice(1).map(({ value }) => value),
      formatter: getNodeTypeLabel,
    },
    series: [
      {
        type: 'graph',
        layout: nodes.length < 200 ? 'force' : 'circular',
        animation: nodes.length < 200,
        roam: true,
        draggable: nodes.length < 200,
        edgeSymbol: ['none', 'arrow'],
        edgeSymbolSize: 6,
        categories: nodeTypeOptions.value.slice(1).map(({ value }) => ({ name: value })),
        force: {
          repulsion: 360,
          edgeLength: [80, 170],
          gravity: 0.085,
        },
        label: {
          show: nodes.length < 200,
          position: 'bottom',
          color: palette.label,
          fontSize: 12,
          width: 110,
          overflow: 'truncate',
        },
        edgeLabel: {
          show: links.length < 100,
          color: palette.secondary,
          fontSize: 11,
          formatter: ({ data }) => data.label || t('core.graph.related'),
        },
        lineStyle: {
          color: palette.edge,
          width: 1.3,
          curveness: 0.08,
        },
        emphasis: {
          lineStyle: { width: 2.4 },
        },
        data: nodes.map((node) => {
          const item = toChartNode(node);
          item.itemStyle.borderColor = nodeOutline(node.id);
          item.itemStyle.borderWidth = node.id === selectedNodeId.value || pathNodeIds.value.has(node.id) ? 4 : 2;
          item.itemStyle.opacity = nodeOpacity(node.id);
          if (node.id === selectedNodeId.value || pathNodeIds.value.has(node.id)) item.label = { show: true };
          return item;
        }),
        links: links.map((link) => {
          const item = toChartLink(link, visibleNodeMap.value);
          item.id = graphEdgeKey(link);
          item.lineStyle = edgeAppearance(link);
          if (pathEdgeIds.value.has(item.id)) item.label = { show: true };
          return item;
        }),
      },
    ],
  });
  queueGraphLocation();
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
  const source = nodes.get(link.source);
  const target = nodes.get(link.target);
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
      name: String(node.name || explore('unnamed')),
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
  const seen = new Set();
  return (Array.isArray(links) ? links : [])
    .filter((link) => link && link.source != null && link.target != null)
    .map((link) => ({
      ...link,
      source: String(link.source),
      target: String(link.target),
    }))
    .filter((link) => {
      const key = graphEdgeKey(link);
      if (!nodeIds.has(link.source) || !nodeIds.has(link.target) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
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
  const nodes = sanitizeGraphNodes(payload?.nodes);
  return {
    available: payload?.available !== false,
    stats: {
      ...emptyStats,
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

  const neighborhood = oneHop(graph, focusId);
  const visibleIds = new Set(neighborhood.nodes.map(({ id }) => id));
  if (graph.links.some((link) => link.source === graphRootId && visibleIds.has(link.target))) visibleIds.add(graphRootId);

  const nodes = graph.nodes.filter((node) => visibleIds.has(String(node.id)));
  const links = graph.links.filter(
    (link) => visibleIds.has(String(link.source)) && visibleIds.has(String(link.target)),
  );
  const managedNodes = nodes.filter((node) => node.id !== graphRootId);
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

async function exportGraph(format) {
  if (!checkExplorationOwner() || !graphChart || loading.value || exporting.value || expanding.value || !loadedQueries.length) return;
  const controller = new AbortController();
  exportController = controller;
  const revision = interactionRevision;
  const owner = explorationOwner;
  const graph = visibleGraph.value;
  const loadedGraph = graphData.value;
  const selection = selectedNodeId.value;
  const endpoints = [pathStart.value, pathEnd.value];
  // A viewport change cancels the download, but cannot discard an authorization result.
  const scopeCurrent = () => !controller.signal.aborted && exportController === controller
    && loadedGraph === graphData.value && activeSidebar.value === 'global';
  const current = () => scopeCurrent() && revision === interactionRevision
    && owner === userIdentity() && graph === visibleGraph.value && selection === selectedNodeId.value
    && endpoints[0] === pathStart.value && endpoints[1] === pathEnd.value;
  exporting.value = true;
  graphStatus.value = '';
  try {
    const results = await Promise.allSettled(loadedQueries.map(async (query) => {
      const params = new URLSearchParams(query);
      params.set('exportCheck', '1');
      try {
        const payload = await fetchJson(overviewUrl(params), { signal: controller.signal, cache: 'reload', handleAuthErrorsLocally: true });
        if (scopeCurrent() && (owner !== userIdentity() || payload.available !== true)) invalidateGraphScope();
        return payload;
      } catch (error) {
        if (scopeCurrent() && (owner !== userIdentity() || [401, 403, 404].includes(error.status))) invalidateGraphScope();
        throw error;
      }
    }));
    if (!scopeCurrent()) return;
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) {
      invalidateGraphScope();
      return;
    }
    const authorizedNodes = new Set();
    const authorizedEdges = new Set();
    for (const { value: payload } of results) {
      const nodes = sanitizeGraphNodes(payload.nodes);
      for (const node of nodes) authorizedNodes.add(graphNodeKey(node));
      for (const link of sanitizeGraphLinks(payload.links, nodes)) authorizedEdges.add(graphEdgeKey(link));
    }
    if (loadedGraph.nodes.some((node) => !authorizedNodes.has(graphNodeKey(node))) || loadedGraph.links.some((link) => !authorizedEdges.has(graphEdgeKey(link)))) {
      invalidateGraphScope();
      return;
    }
    if (!current()) return;
    const width = graphChart.getWidth();
    const height = graphChart.getHeight();
    const positions = new Map();
    const nodes = [];
    for (const node of graph.nodes) {
      const point = graphPoint(node.id);
      if (!point || point[0] < 0 || point[0] >= width || point[1] < 0 || point[1] >= height) continue;
      positions.set(node.id, point);
      const showLabel = graph.nodes.length < 200 || node.id === selection || pathNodeIds.value.has(node.id);
      nodes.push({ point, text: showLabel ? node.name : '', color: standardColors[getNodeCategoryIndex(node.type)],
        outline: nodeOutline(node.id, lightGraph), opacity: nodeOpacity(node.id), radius: Math.min(24, toChartNode(node).symbolSize / 2) });
    }
    const links = graph.links.filter((link) => positions.has(link.source) && positions.has(link.target)).map((link) => {
      const appearance = edgeAppearance(link, lightGraph);
      const showLabel = graph.links.length < 100 || pathEdgeIds.value.has(graphEdgeKey(link));
      return { source: positions.get(link.source), target: positions.get(link.target),
        text: showLabel ? link.label || t('core.graph.related') : '', ...appearance };
    });
    if (!nodes.length) {
      graphStatus.value = explore('exportEmpty');
      return;
    }
    downloadGraphImage(format, { width, height, nodes, links, scope: explore('scope') });
  } catch {
    if (!current()) return;
    graphStatus.value = explore('exportFailed');
  } finally {
    if (exportController === controller) {
      exporting.value = false;
      if (!current() && !controller.signal.aborted && !graphStatus.value) graphStatus.value = explore('exportChanged');
    }
  }
}

watch(locale, () => {
  interactionRevision++;
  // Keep the current graph layout and legend selections while changing labels.
  graphChart?.setOption({ legend: { formatter: getNodeTypeLabel } });
  resizeGraph();
}, { flush: 'post' });
watch([visibleGraph, selectedNodeId, pathStart, pathEnd], () => {
  interactionRevision++;
  if (locatedNodeId && !visibleNodeMap.value.has(locatedNodeId)) releaseGraphLocation();
  if (!selectedRelationship.value) relationshipKey.value = '';
  if (evidenceEdge && !visibleGraph.value.links.some((link) => graphEdgeKey(link) === evidenceEdge)) {
    evidenceEdge = '';
    insights.value?.close?.();
  }
  if (!loading.value) renderGraph();
}, { flush: 'post' });
watch([entityTypes, relationTypes, localNodeId], () => {
  expansionController?.abort();
  expanding.value = false;
}, { flush: 'sync' });

function resizeGraph() {
  interactionRevision++;
  graphChart?.resize();
  queueGraphLocation();
}

function disposeGraph() {
  releaseGraphLocation();
  chartResizeObserver?.disconnect();
  chartResizeObserver = undefined;
  graphChart?.off?.('rendered', queueGraphLocation);
  graphChart?.getZr?.().off('dragstart', releaseGraphLocation);
  graphChart?.dispose();
  graphChart = null;
}

function syncGraphTheme({ matches }) {
  graphPalette.value = matches ? darkGraph : lightGraph;
  if (graphChart && !loading.value) renderGraph();
}

watch(activeSidebar, (next) => {
  syncGraphTabToUrl(next);
  if (next === 'nodes') {
    leaveGraphFullscreen();
    disposeGraph();
  }
  scheduleSearch();
});

watch([nodePage, nodePageSize], () => {
  if (activeSidebar.value === 'nodes') scheduleSearch();
});

onMounted(() => {
  syncGraphTheme(darkGraphPreference);
  darkGraphPreference.addEventListener('change', syncGraphTheme);
  void fetchCurrentAccess().then((access) => {
    currentAccess.value = access;
    if (!visibleSidebarItems.value.some((item) => item.key === activeSidebar.value)) {
      activeSidebar.value = visibleSidebarItems.value[0]?.key || 'global';
    }
  }).catch(() => undefined);
  window.addEventListener('resize', resizeGraph);
  window.addEventListener('hashchange', handleGraphHashChange);
  window.addEventListener('storage', checkExplorationOwner);
  window.addEventListener('focus', checkExplorationOwner);
  document.addEventListener('fullscreenchange', fullscreenChanged);
  loadCategories();
  scheduleSearch();
});

onBeforeUnmount(leaveGraphFullscreen);

onUnmounted(() => {
  darkGraphPreference.removeEventListener('change', syncGraphTheme);
  clearTimeout(searchTimer);
  expansionController?.abort();
  exportController?.abort();
  window.removeEventListener('resize', resizeGraph);
  window.removeEventListener('hashchange', handleGraphHashChange);
  window.removeEventListener('storage', checkExplorationOwner);
  window.removeEventListener('focus', checkExplorationOwner);
  document.removeEventListener('fullscreenchange', fullscreenChanged);
  disposeGraph();
});
</script>

<template>
  <Teleport to="body">
    <dialog ref="fullscreenDialog" class="graph-fullscreen-dialog" :aria-label="t('core.nav.graph')"
      @keydown.esc.capture="reserveFullscreenEscape" @cancel="cancelPageFullscreen" @close="!fullscreenDialog?.open && closePageFullscreen()" />
  </Teleport>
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
          <GraphInsights ref="insights" :append-to="fullscreen ? '#graph-canvas-panel' : 'body'" :manage="currentAccess.isSystemAdmin || currentAccess.permissionCodes?.some(p=>['graph:manage','graph:node_manage'].includes(p))" @changed="scheduleSearch" @scope-invalidated="invalidateGraphScope" />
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
            <el-button v-if="activeSidebar === 'nodes'" class="graph-export" @click="scheduleSearch">
              <el-icon><Refresh /></el-icon>
              {{ t('core.graph.refresh') }}
            </el-button>
          </div>
        </section>

        <div v-if="scopeLoadFailed && activeSidebar === 'nodes'" class="graph-explore-row" role="status">
          <span>{{ explore('scopeReloadFailed') }}</span>
          <el-button @click="invalidateGraphScope">{{ t('core.reload') }}</el-button>
        </div>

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
          <Teleport :to="fullscreenDialog || 'body'" :disabled="!pageFullscreen">
          <div id="graph-canvas-panel" ref="canvasPanel" v-loading="loading" class="graph-canvas-panel">
            <div :key="scopeVersion" class="graph-explore-controls">
              <el-select class="graph-explore-select" popper-class="graph-explore-popper" :model-value="selectedNode?.id || ''" filterable clearable :placeholder="explore('find')" :teleported="!fullscreen"
                :aria-label="explore('find')" :loading="loading" @change="$event ? selectGraphNode($event, true) : clearNodeSelection()">
                <el-option v-for="node in visibleGraph.nodes" :key="node.id" :value="node.id"
                  :label="describeNode(node)" />
              </el-select>
              <el-button ref="filterToggle" aria-controls="graph-type-filters" :aria-expanded="filtersOpen" @click="filtersOpen = !filtersOpen">
                {{ t('core.graph.filters') }}<template v-if="entityTypes.length + relationTypes.length"> ({{ formatNumber(entityTypes.length + relationTypes.length) }})</template>
              </el-button>
              <el-button ref="toolsToggle" aria-controls="graph-view-tools" :aria-expanded="toolsOpen" @click="toolsOpen = !toolsOpen">
                {{ t('core.graph.more') }}
              </el-button>
              <div v-if="filtersOpen" id="graph-type-filters" class="graph-explore-row" @keydown.esc="!fullscreen && !$event.defaultPrevented && (filtersOpen = false, filterToggle?.$el?.focus())">
                <el-select v-model="entityTypes" class="graph-explore-select" popper-class="graph-explore-popper" multiple collapse-tags clearable :teleported="!fullscreen" :placeholder="explore('entities')" :aria-label="explore('entities')">
                  <el-option v-for="[value, label] in entityOptions" :key="value" :label="label" :value="value" />
                </el-select>
                <el-select v-model="relationTypes" class="graph-explore-select" popper-class="graph-explore-popper" multiple collapse-tags clearable :teleported="!fullscreen" :placeholder="explore('relations')" :aria-label="explore('relations')">
                  <el-option v-for="[value, label] in relationOptions" :key="value" :value="value" :label="label" />
                </el-select>
                <el-button @click="entityTypes = []; relationTypes = []">{{ explore('clearFilters') }}</el-button>
              </div>
              <div v-if="toolsOpen" id="graph-view-tools" class="graph-explore-row" @keydown.esc="!fullscreen && (toolsOpen = false, toolsToggle?.$el?.focus())">
                <el-button ref="fullscreenButton" :aria-pressed="fullscreen" @click="toggleFullscreen">{{ explore(fullscreen ? 'exitFullscreen' : 'fullscreen') }}</el-button>
                <el-button @click="resetViewport">{{ explore('resetView') }}</el-button>
                <el-button :disabled="!localNode && !selectedNode" :aria-pressed="Boolean(localNode)" @click="toggleLocal">{{ explore(localNode ? 'exitLocal' : 'local') }}</el-button>
                <el-button aria-controls="graph-path-tools" :aria-expanded="pathOpen" @click="pathOpen = !pathOpen">{{ explore('path') }}</el-button>
                <el-button :disabled="!visibleGraph.nodes.length || loading || expanding || exporting" @click="exportGraph('png')"><el-icon><Download /></el-icon> PNG</el-button>
                <el-button :disabled="!visibleGraph.nodes.length || loading || expanding || exporting" @click="exportGraph('svg')"><el-icon><Download /></el-icon> SVG</el-button>
                <p class="graph-explore-scope">{{ explore('exportScope') }}</p>
              </div>
              <p class="graph-explore-scope" role="status">
                {{ scopeText }}
                <span v-if="selectedNodeId && !selectedNode"> · {{ explore('nodeHidden') }}</span>
              </p>
              <div v-if="scopeRecovery || graphStatus === explore('scopeChanged')" class="graph-explore-row" role="status">
                <span class="graph-explore-scope">{{ scopeLoadFailed ? explore('scopeReloadFailed') : graphStatus }}</span>
                <el-button v-if="scopeLoadFailed" @click="invalidateGraphScope">{{ t('core.reload') }}</el-button>
              </div>
            </div>
            <div ref="graphRef" tabindex="-1" class="graph-canvas" role="img" :aria-label="t('core.nav.graph')" />
            <div class="graph-explore-details">
              <p v-if="!scopeRecovery && graphStatus !== explore('scopeChanged') && (graphStatus || expanding || exporting)" role="status" class="graph-explore-scope">
                {{ expanding ? explore('expanding') : exporting ? explore('exporting') : graphStatus }}
              </p>
              <div v-if="selectedNode" class="graph-explore-row">
                <strong>{{ describeNode(selectedNode) }}</strong>
                <el-button :disabled="expanding || exporting || selectedNode.id === graphRootId || expanded.has(selectedNode.id) || expanded.size >= expansionLimit"
                  :aria-label="`${explore('expand')} · ${describeNode(selectedNode)}`" @click="expandNode()">
                  {{ explore(expanded.has(selectedNode.id) ? 'alreadyExpanded' : expanded.size >= expansionLimit ? 'expansionLimit' : 'expand') }}
                </el-button>
                <el-button :disabled="selectedNode.id === graphRootId" @click="usePathEndpoint('start', selectedNode.id)">{{ explore('useStart') }}</el-button>
                <el-button :disabled="selectedNode.id === graphRootId" @click="usePathEndpoint('end', selectedNode.id)">{{ explore('useEnd') }}</el-button>
              </div>
              <div v-if="accessibleLinks.length" class="graph-explore-row">
                <el-select v-model="relationshipKey" popper-class="graph-explore-popper" filterable clearable :teleported="!fullscreen" :placeholder="explore('findRelationship')" :aria-label="explore('findRelationship')">
                  <el-option v-for="link in accessibleLinks" :key="graphEdgeKey(link)" :value="graphEdgeKey(link)" :label="describeEdge(link)" />
                </el-select>
                <el-button ref="relationshipButton" :disabled="!selectedRelationship" @click="openRelationship(selectedRelationship, relationshipButton?.$el)">
                  {{ t('core.graph.viewSource') }}
                </el-button>
              </div>
              <section v-if="pathOpen" id="graph-path-tools" :aria-label="explore('path')" class="graph-explore-path">
                <p class="graph-explore-scope">{{ explore('pathScope') }}</p>
                <div class="graph-explore-row graph-path-endpoints">
                  <el-select v-for="[field, endpoint] in [['start', pathStart], ['end', pathEnd]]" :key="field"
                    :model-value="endpoint || ''" popper-class="graph-explore-popper" :teleported="!fullscreen" filterable clearable :placeholder="explore(field)" :aria-label="explore(field)"
                    @change="usePathEndpoint(field, $event)">
                    <el-option v-if="endpoint && !visibleNodeMap.has(endpoint)" :value="endpoint" :label="nodeOptionLabels.get(endpoint) || explore(field)" disabled />
                    <el-option v-for="node in visibleGraph.nodes.filter((item) => item.id !== graphRootId)" :key="node.id" :value="node.id" :label="describeNode(node)" />
                  </el-select>
                  <el-button :disabled="!pathStart && !pathEnd" @click="clearPath">{{ explore('clearPath') }}</el-button>
                </div>
                <p v-if="pathHidden || (pathStart && pathEnd)" role="status" class="graph-explore-scope">
                  {{ explore(pathHidden ? 'pathHidden' : path.length ? 'pathFound' : 'noPath', { count: formatNumber(path.length) }) }}
                </p>
                <ol v-if="path.length" class="graph-path-results">
                  <li v-for="link in path" :key="graphEdgeKey(link)">
                    <button type="button" @click="openRelationship(link, $event.currentTarget)">{{ describeEdge(link) }}</button>
                  </li>
                </ol>
              </section>
            </div>
            <el-empty
              v-if="!loading && !visibleGraph.nodes.length"
              class="graph-empty"
              :description="t('core.graph.empty')"
            >
              <p v-if="mobile" class="graph-empty-help">{{ t('core.graph.emptyHelp') }}</p>
            </el-empty>
          </div>
          </Teleport>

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
.graph-canvas-panel {
  --graph-focus: #1756a9;
  --graph-surface: var(--el-bg-color);
  display: flex;
  flex-direction: column;
}
.graph-explore-controls, .graph-explore-details, .graph-explore-path { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px; min-width: 0; }
.graph-explore-controls { z-index: 2; flex: none; }
.graph-explore-details { flex: none; z-index: 1; border-top: 1px solid var(--el-border-color-light); }
.graph-explore-path { width: 100%; padding: 0; }
.graph-explore-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: 100%; min-width: 0; }
.graph-explore-row > strong { overflow-wrap: anywhere; }
.graph-explore-controls > .el-select, .graph-explore-row > .el-select { flex: 1 1 145px; min-width: 44px; }
.graph-explore-controls .el-button, .graph-explore-details .el-button { margin: 0; white-space: normal; max-width: 100%; }
.graph-explore-controls :deep(:focus-visible), .graph-explore-details :deep(:focus-visible),
.graph-explore-controls :deep(.el-select__wrapper.is-focused), .graph-explore-details :deep(.el-select__wrapper.is-focused) {
  outline: 2px solid var(--graph-focus);
  outline-offset: 2px;
}
.graph-explore-scope { flex-basis: 100%; margin: 0; color: var(--el-text-color-secondary); overflow-wrap: anywhere; }
.graph-path-results { margin: 0; max-height: 10rem; overflow: auto; padding-inline-start: 24px; }
.graph-path-results button { background: transparent; border: 0; color: var(--el-color-primary); text-align: start; min-height: 44px; overflow-wrap: anywhere; }
.graph-canvas-panel .graph-canvas { flex: 1 0 320px; height: auto; min-height: 320px; }
.graph-canvas-panel { overflow: auto; background: var(--graph-surface); }
.graph-canvas-panel:fullscreen { width: 100%; height: 100%; border-radius: 0; }
.graph-fullscreen-dialog {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  border: 0;
  overflow: hidden;
}
.graph-fullscreen-dialog > .graph-canvas-panel { width: 100%; height: 100%; border-radius: 0; }
:global(body:has(.graph-fullscreen-dialog[open])) { overflow: hidden; }

@media (prefers-color-scheme: dark) {
  .graph-canvas-panel {
    --graph-focus: #93c5fd;
    --graph-surface: #111b2b;
    --el-bg-color: #172235;
    --el-bg-color-overlay: #172235;
    --el-fill-color: #26364d;
    --el-fill-color-light: #24344b;
    --el-fill-color-blank: #172235;
    --el-text-color-primary: #f1f5f9;
    --el-text-color-regular: #e2e8f0;
    --el-text-color-secondary: #cbd5e1;
    --el-text-color-placeholder: #a6b7ce;
    --el-text-color-disabled: #a6b7ce;
    --el-border-color: #657894;
    --el-border-color-light: #465975;
    --el-border-color-lighter: #3a4b64;
    --el-color-primary: #93c5fd;
    --el-color-primary-light-9: #233a57;
    --el-mask-color: rgb(17 27 43 / 82%);
    color: var(--el-text-color-primary);
    border-color: var(--el-border-color-light);
    color-scheme: dark;
  }

  :global(.graph-explore-popper.el-popper) {
    --el-bg-color-overlay: #172235;
    --el-fill-color-light: #24344b;
    --el-text-color-regular: #e2e8f0;
    --el-text-color-secondary: #cbd5e1;
    --el-text-color-placeholder: #a6b7ce;
    --el-border-color-light: #465975;
    --el-color-primary: #93c5fd;
    color-scheme: dark;
  }
}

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
  .graph-main .graph-content { grid-template-columns: minmax(0, 1fr); }
  .graph-content .graph-canvas-panel { min-width: 0; overflow-x: hidden; }
  .graph-content .graph-canvas-panel .graph-canvas { flex: 1 0 320px; min-height: 320px; }
  .graph-explore-controls > .el-select { flex: 1 1 120px; }
  .graph-explore-row > .el-select { flex-basis: 100px; }
  .graph-explore-controls .el-button, .graph-explore-details .el-button { min-height: 44px; min-width: 44px; }
  .graph-explore-controls :deep(.el-select__wrapper), .graph-explore-details :deep(.el-select__wrapper) { min-height: 44px; }
  .graph-path-endpoints > .el-select { flex-basis: 100%; }
}

@media (max-width: 767.98px) {
  /* The component's inner wrapper owns the pointer hit area. */
  .graph-canvas-panel .graph-explore-controls :deep(.graph-explore-select .el-select__wrapper) {
    box-sizing: border-box;
    min-height: 44px !important;
    min-width: 44px !important;
  }
}
</style>
