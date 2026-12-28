<script setup>
import { t, formatDate, formatNumber, locale } from '../i18n';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  Menu,
  Search,
  X,
} from '@lucide/vue';
import AppHeader from '../components/AppHeader.vue';
import {
  documentationBySlug,
  documentationCategories,
  documentationItems,
  resolveDocumentationLink,
  searchDocumentation,
} from '../docs';
import { renderDocumentationMarkdown } from '../lib/documentationMarkdown';

const articleRef = ref(null);
const contentScrollRef = ref(null);
const routeSlug = ref(readRouteSlug());
const routeHash = ref(window.location.hash);
const searchQuery = ref('');
const activeHeading = ref('');
const mobileContentsOpen = ref(false);
const diagramError = ref('');
let headingObserver = null;
let mermaidApi = null;

const currentDocument = computed(
  () => documentationBySlug.get(routeSlug.value) ?? documentationItems[0],
);
const renderedDocument = computed(() =>
  renderDocumentationMarkdown(currentDocument.value.content, {
    slug: currentDocument.value.slug,
    resolveDocumentationLink,
  }),
);
const filteredDocuments = computed(() => searchDocumentation(searchQuery.value));
const groupedDocuments = computed(() =>
  documentationCategories
    .map((category) => ({
      ...category,
      items: documentationItems.filter((item) => item.category === category.key),
    }))
    .filter((category) => category.items.length),
);
const currentDocumentIndex = computed(() =>
  documentationItems.findIndex((item) => item.slug === currentDocument.value.slug),
);
const previousDocument = computed(
  () => documentationItems[currentDocumentIndex.value - 1] ?? null,
);
const nextDocument = computed(
  () => documentationItems[currentDocumentIndex.value + 1] ?? null,
);
const currentCategoryLabel = computed(
  () =>
    documentationCategories.find(
      (category) => category.key === currentDocument.value.category,
    )?.label ?? t('content.docs.name'),
);
const diagramReturnOrigin = computed(() => readDiagramReturnOrigin(routeHash.value));
const readingMinutes = computed(() => {
  const text = currentDocument.value.content
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`|[\]()-]/g, ' ');
  return Math.max(1, Math.ceil(text.replace(/\s+/g, '').length / 500));
});

function readRouteSlug(hash = window.location.hash) {
  const path = hash.replace(/^#\/?/, '').split('?')[0];
  const [, slug] = path.split('/');
  return slug ? decodeURIComponent(slug) : 'project-overview';
}

function readRouteParams(hash = window.location.hash) {
  return new URLSearchParams(hash.split('?')[1] ?? '');
}

function readDiagramReturnOrigin(hash) {
  const params = readRouteParams(hash);
  const slug = params.get('fromDoc') ?? '';
  const diagramIndex = params.get('fromDiagram') ?? '';
  const nodeId = params.get('fromNode') ?? '';
  if (
    !documentationBySlug.has(slug) ||
    !/^\d+$/.test(diagramIndex) ||
    !/^[a-z][\w-]*$/i.test(nodeId)
  ) {
    return null;
  }
  return { slug, diagramIndex: Number(diagramIndex), nodeId };
}

function readDiagramTarget(hash = window.location.hash) {
  const params = readRouteParams(hash);
  const diagramIndex = params.get('diagram') ?? '';
  const nodeId = params.get('node') ?? '';
  if (!/^\d+$/.test(diagramIndex) || !/^[a-z][\w-]*$/i.test(nodeId)) {
    return null;
  }
  return { diagramIndex: Number(diagramIndex), nodeId };
}

function navigateToDocument(slug) {
  mobileContentsOpen.value = false;
  window.location.hash = `/docs/${slug}`;
}

function handleHashChange() {
  routeHash.value = window.location.hash;
  const nextSlug = readRouteSlug();
  if (nextSlug === routeSlug.value) {
    void nextTick().then(scrollToRouteSection);
    return;
  }
  routeSlug.value = nextSlug;
}

function scrollToRouteSection() {
  const params = readRouteParams(routeHash.value);
  const section = params.get('section');
  if (section) {
    activeHeading.value = section;
    document.getElementById(section)?.scrollIntoView({ block: 'start' });
    return;
  }

  const target = readDiagramTarget(routeHash.value);
  if (!target) return;
  const diagram = Array.from(
    articleRef.value?.querySelectorAll('.docs-interactive-diagram') ?? [],
  )[target.diagramIndex];
  if (!diagram) return;

  diagram.scrollIntoView({ block: 'center' });
  const node = findDiagramNode(diagram, target.nodeId);
  if (!node) return;
  articleRef.value
    ?.querySelectorAll('.docs-diagram-return-node')
    .forEach((candidate) => candidate.classList.remove('docs-diagram-return-node'));
  node.classList.add('docs-diagram-return-node');
  node.focus?.({ preventScroll: true });
}

function selectHeading(id) {
  activeHeading.value = id;
  const heading = document.getElementById(id);
  heading?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const url = new URL(window.location.href);
  url.hash = `/docs/${currentDocument.value.slug}?section=${encodeURIComponent(id)}`;
  window.history.replaceState(null, '', url);
}

async function copyDocumentLink() {
  try {
    await navigator.clipboard.writeText(window.location.href);
    ElMessage.success(t('content.docs.copied'));
  } catch {
    ElMessage.warning(t('content.docs.copyFailed'));
  }
}

function handleArticleClick(event) {
  const headingLink = event.target.closest?.('a.docs-heading-anchor');
  if (headingLink) {
    event.preventDefault();
    const query = headingLink.getAttribute('href')?.split('?')[1] ?? '';
    const section = new URLSearchParams(query).get('section');
    if (section) selectHeading(section);
    return;
  }

  const sourceLink = event.target.closest?.('a.docs-source-link');
  if (!sourceLink) return;
  event.preventDefault();
  ElMessage.info(t('content.docs.relativePath', { path: sourceLink.getAttribute('href') }));
}

async function renderDiagrams() {
  diagramError.value = '';
  const nodes = Array.from(articleRef.value?.querySelectorAll('.mermaid') ?? []);
  if (!nodes.length) return;

  try {
    if (!mermaidApi) {
      const module = await import('mermaid');
      mermaidApi = module.default;
      mermaidApi.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: 'neutral',
        fontFamily: 'Inter, PingFang SC, Microsoft YaHei, sans-serif',
        themeVariables: { fontSize: '18px' },
        flowchart: {
          htmlLabels: true,
          curve: 'basis',
          nodeSpacing: 52,
          rankSpacing: 78,
          padding: 22,
        },
      });
    }
    await mermaidApi.run({ nodes });
    bindInteractiveDiagramNodes();
  } catch (error) {
    diagramError.value = error instanceof Error ? error.message : t('content.docs.diagramFailed');
  }
}

function bindInteractiveDiagramNodes() {
  const diagrams = Array.from(
    articleRef.value?.querySelectorAll('.docs-interactive-diagram') ?? [],
  );

  for (const [diagramIndex, diagram] of diagrams.entries()) {
    let nodeLinks = [];
    try {
      nodeLinks = JSON.parse(diagram.dataset.nodeLinks ?? '[]');
    } catch {
      continue;
    }

    for (const nodeLink of nodeLinks) {
      if (!nodeLink.href?.startsWith('#/docs/')) continue;
      const node = findDiagramNode(diagram, nodeLink.nodeId);
      if (!node) continue;

      node.classList.add('docs-diagram-link-node');
      node.setAttribute('role', 'link');
      node.setAttribute('tabindex', '0');
      node.setAttribute('aria-label', nodeLink.label || t('content.docs.nodeDetails'));
      node.setAttribute('data-docs-node-id', nodeLink.nodeId);
      node.addEventListener('click', () =>
        navigateDiagramNode(nodeLink.href, diagramIndex, nodeLink.nodeId),
      );
      node.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        navigateDiagramNode(nodeLink.href, diagramIndex, nodeLink.nodeId);
      });
    }
  }
}

function findDiagramNode(diagram, nodeId) {
  return Array.from(diagram.querySelectorAll('g.node')).find((candidate) => {
    const renderedId = candidate.id ?? '';
    return (
      renderedId === nodeId ||
      renderedId.startsWith(`flowchart-${nodeId}-`) ||
      renderedId.includes(`-${nodeId}-`)
    );
  });
}

function navigateDiagramNode(href, diagramIndex, nodeId) {
  if (!/^#\/docs\/[a-z0-9-]+(?:\?section=[a-z0-9%-]+)?$/i.test(href)) return;
  const [path, query = ''] = href.slice(1).split('?');
  const params = new URLSearchParams(query);
  params.set('fromDoc', currentDocument.value.slug);
  params.set('fromDiagram', String(diagramIndex));
  params.set('fromNode', nodeId);
  window.location.hash = `${path}?${params.toString()}`;
}

function returnToDiagram() {
  const origin = diagramReturnOrigin.value;
  if (!origin) return;
  const params = new URLSearchParams({
    diagram: String(origin.diagramIndex),
    node: origin.nodeId,
  });
  window.location.hash = `/docs/${origin.slug}?${params.toString()}`;
}

function observeHeadings() {
  headingObserver?.disconnect();
  const headings = Array.from(
    articleRef.value?.querySelectorAll('h2[id], h3[id], h4[id]') ?? [],
  );
  if (!headings.length) return;

  headingObserver = new IntersectionObserver(
    (entries) => {
      const visible = entries.find((entry) => entry.isIntersecting);
      if (visible) activeHeading.value = visible.target.id;
    },
    { root: contentScrollRef.value, rootMargin: '-12% 0px -76% 0px' },
  );
  headings.forEach((heading) => headingObserver.observe(heading));
}

async function refreshDocumentView() {
  activeHeading.value = renderedDocument.value.headings[0]?.id ?? '';
  contentScrollRef.value?.scrollTo({ top: 0 });
  await nextTick();
  await renderDiagrams();
  observeHeadings();

  scrollToRouteSection();
}

watch(
  () => currentDocument.value.slug,
  () => void refreshDocumentView(),
);

// The localized Markdown replaces the rendered article, including its SVGs.
watch(locale, async () => {
  const position = contentScrollRef.value?.scrollTop ?? 0;
  await nextTick();
  await renderDiagrams();
  observeHeadings();
  if (contentScrollRef.value) contentScrollRef.value.scrollTop = position;
});

onMounted(() => {
  window.addEventListener('hashchange', handleHashChange);
  void refreshDocumentView();
});

onUnmounted(() => {
  window.removeEventListener('hashchange', handleHashChange);
  headingObserver?.disconnect();
});
</script>

<template>
  <el-container class="app-shell docs-app-shell">
    <AppHeader active="docs" />

    <div class="docs-workspace">
      <button
        v-if="mobileContentsOpen"
        type="button"
        class="docs-mobile-backdrop"
        :aria-label="t('content.docs.closeContents')"
        @click="mobileContentsOpen = false"
      />

      <aside class="docs-sidebar" :class="{ 'mobile-open': mobileContentsOpen }">
        <div class="docs-sidebar-heading">
          <div>
            <span>KNOWLEDGE HUB</span>
            <strong>{{ t('content.docs.title') }}</strong>
          </div>
          <button
            type="button"
            class="docs-sidebar-close"
            :aria-label="t('content.docs.close')"
            @click="mobileContentsOpen = false"
          >
            <X :size="18" />
          </button>
        </div>

        <label class="docs-search">
          <Search :size="17" />
          <input v-model="searchQuery" type="search" :placeholder="t('content.docs.placeholder')" />
        </label>

        <nav v-if="searchQuery.trim()" class="docs-search-results" :aria-label="t('content.docs.results')">
          <p>{{ t('content.docs.matches', { count: formatNumber(filteredDocuments.length) }) }}</p>
          <button
            v-for="item in filteredDocuments"
            :key="item.slug"
            type="button"
            :class="{ active: item.slug === currentDocument.slug }"
            @click="navigateToDocument(item.slug)"
          >
            <FileText :size="15" />
            <span>
              <strong>{{ item.title }}</strong>
              <small>{{ item.summary }}</small>
            </span>
          </button>
          <el-empty
            v-if="!filteredDocuments.length"
            :description="t('content.docs.empty')"
            :image-size="76"
          />
        </nav>

        <nav v-else class="docs-tree" :aria-label="t('content.docs.contents')">
          <section v-for="category in groupedDocuments" :key="category.key">
            <h2>{{ category.label }}</h2>
            <button
              v-for="item in category.items"
              :key="item.slug"
              type="button"
              :class="{ active: item.slug === currentDocument.slug }"
              @click="navigateToDocument(item.slug)"
            >
              {{ item.title }}
            </button>
          </section>
        </nav>
      </aside>

      <main ref="contentScrollRef" class="docs-content-scroll">
        <div class="docs-mobile-toolbar">
          <button type="button" @click="mobileContentsOpen = true">
            <Menu :size="18" />
            {{ t('content.docs.contents') }}
          </button>
          <span>{{ currentDocument.title }}</span>
        </div>

        <div class="docs-content">
          <header class="docs-article-meta">
            <div class="docs-breadcrumb">
              <BookOpen :size="16" />
              <span>{{ t('content.docs.name') }}</span>
              <span>/</span>
              <span>{{ currentCategoryLabel }}</span>
            </div>
            <p>{{ currentDocument.summary }}</p>
            <div class="docs-meta-row">
              <span>{{ t('content.docs.readingTime', { count: formatNumber(readingMinutes) }) }}</span>
              <span>{{ t('content.docs.reviewed', { date: formatDate(currentDocument.lastReviewed, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }) }) }}</span>
              <button type="button" :title="t('content.docs.copyCurrent')" @click="copyDocumentLink">
                <Copy :size="15" />
                {{ t('content.docs.copy') }}
              </button>
            </div>
          </header>

          <button
            v-if="diagramReturnOrigin"
            type="button"
            class="docs-diagram-return"
            :aria-label="t('content.docs.nodeLabel', { id: diagramReturnOrigin.nodeId })"
            @click="returnToDiagram"
          >
            <ChevronLeft :size="16" />
            {{ t('content.docs.returnNode', { id: diagramReturnOrigin.nodeId }) }}
          </button>

          <p v-if="diagramError" class="docs-diagram-error">
            {{ t('content.docs.diagramError', { error: diagramError }) }}
          </p>

          <article
            ref="articleRef"
            :class="[
              'docs-article',
              {
                'docs-glossary-page': currentDocument.slug === 'glossary',
                'docs-enumeration-page': currentDocument.slug === 'enumerations',
                'docs-scoring-page': currentDocument.slug === 'scoring-system',
              },
            ]"
            @click="handleArticleClick"
            v-html="renderedDocument.html"
          />

          <section class="docs-related-code" :aria-label="t('content.docs.related')">
            <h2>{{ t('content.docs.locations') }}</h2>
            <code v-for="path in currentDocument.relatedCode" :key="path">{{ path }}</code>
          </section>

          <nav class="docs-page-navigation" :aria-label="t('content.docs.navigation')">
            <button
              v-if="previousDocument"
              type="button"
              @click="navigateToDocument(previousDocument.slug)"
            >
              <ChevronLeft :size="18" />
              <span><small>{{ t('content.docs.previous') }}</small>{{ previousDocument.title }}</span>
            </button>
            <span v-else />
            <button
              v-if="nextDocument"
              type="button"
              class="next"
              @click="navigateToDocument(nextDocument.slug)"
            >
              <span><small>{{ t('content.docs.next') }}</small>{{ nextDocument.title }}</span>
              <ChevronRight :size="18" />
            </button>
          </nav>
        </div>
      </main>

      <aside class="docs-toc">
        <strong>{{ t('content.docs.onPage') }}</strong>
        <nav>
          <button
            v-for="heading in renderedDocument.headings"
            :key="heading.id"
            type="button"
            :class="[`level-${heading.level}`, { active: activeHeading === heading.id }]"
            @click="selectHeading(heading.id)"
          >
            {{ heading.title }}
          </button>
        </nav>
      </aside>
    </div>
  </el-container>
</template>

<style scoped>
.docs-article-meta, .docs-tree a, .docs-search-results a, .docs-page-navigation a {
  min-width: 0;
  overflow-wrap: anywhere;
}
.docs-meta-row, .docs-breadcrumb { flex-wrap: wrap; }
@media (max-width: 600px) {
  .docs-mobile-toolbar { height: auto; flex-wrap: wrap; gap: 8px; }
  .docs-mobile-toolbar > span, .docs-tree a, .docs-page-navigation span {
    white-space: normal;
    overflow-wrap: anywhere;
    min-width: 0;
  }
  .docs-page-navigation { grid-template-columns: minmax(0, 1fr); }
  .docs-content, .docs-article { min-width: 0; max-width: 100%; }
  .docs-article :deep(table) { display: block; overflow-x: auto; max-width: 100%; }
  .docs-article :deep(pre) { max-width: 100%; overflow-x: auto; }
}
</style>
