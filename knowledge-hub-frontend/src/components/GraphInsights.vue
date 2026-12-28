<script setup>
import { t, locale, formatNumber } from '../i18n';
import { apiErrorMessage } from '../lib/apiError';
import { ref, computed } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { withUserContextUrl } from '../lib/userContext';
defineProps({ manage: Boolean });
const emit = defineEmits(['changed']);
const visible = ref(false),
  tab = ref('quality'),
  data = ref(null),
  busy = ref(false),
  source = ref(null),
  term = ref(''),
  target = ref({});
let revision = 0;
async function request(url, options) {
  const res = await fetch(url, options).catch(() => {
    throw new Error(t('core.network'));
  });
  if (!res.ok)
    throw Error(
      apiErrorMessage((await res.json().catch(() => null))?.message, t('core.graph.readError')),
    );
  return res.json();
}
async function open(id) {
  const run = ++revision;
  visible.value = true;
  source.value = null;
  busy.value = true;
  try {
    if (id) {
      const result = await request(
        '/api/graph/evidence?id=' + encodeURIComponent(id),
      );
      if (run !== revision) return;
      source.value = result;
      const doc = await request(
        withUserContextUrl('/api/documents/' + result.doc),
      ).catch(() => null);
      const file = doc?.originalFile ?? doc?.parseMeta?.originalFile;
      if (run === revision && /^https?:\/\/|^\/(?!\/)/i.test(file?.url || '')) {
        source.value.url =
          file.url +
          (/\.pdf$/i.test(file.name ?? doc.title) && result.page
            ? '#page=' + result.page
            : '');
      }
    } else {
      const result = await request('/api/graph/insights');
      if (run === revision) data.value = result;
    }
  } catch (e) {
    ElMessage.error(e.message);
  } finally {
    if (run === revision) busy.value = false;
  }
}
async function edit(action, item, value) {
  try {
    if (action === 'rename' || action === 'correct') {
      value = (
        await ElMessageBox.prompt(t('core.graph.prompt'), t('core.graph.edit'), {
          inputValue: item.name || item.kind,
          inputPattern: /\S/,
          inputErrorMessage: t('core.graph.invalid'),
        })
      ).value;
    } else
      await ElMessageBox.confirm(
        t('core.graph.confirm'),
        t('core.graph.review'),
      );
    await request('/api/graph/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, action, value }),
    });
    emit('changed');
    target.value = {};
    await open();
    ElMessage.success(t('core.graph.updated'));
  } catch (e) {
    if (e instanceof Error) ElMessage.error(e.message);
  }
}
const entries = computed(
  () =>
    data.value?.entities.filter((e) =>
      (e.name + e.title).includes(term.value.trim()),
    ) ?? [],
);
const facts = computed(
  () =>
    data.value?.facts.filter((e) =>
      (e.left + e.kind + e.right + e.title).includes(term.value.trim()),
    ) ?? [],
);
defineExpose({ open });
</script>
<template>
  <el-drawer
    v-model="visible"
    append-to-body
    size="min(680px, 97vw)"
    :title="source ? t('core.graph.locate') : t('core.graph.analysis')"
    @closed="
      revision++;
      data = null;
      source = null;
      term = '';
    "
  >
    <div v-loading="busy" class="insights">
      <template v-if="source">
        <el-button text type="primary" @click="open()">{{ t('core.graph.back') }}</el-button>
        <h3>
          {{ source.title }} ·
          {{ source.page ? t('core.graph.page', { page: formatNumber(source.page) }) : t('core.graph.excerpt') }}
        </h3>
        <blockquote>{{ source.quote }}</blockquote>
        <a
          v-if="source.url"
          :href="source.url"
          target="_blank"
          rel="noopener noreferrer"
          >{{ t('core.graph.original') }}</a
        >
        <pre
          v-for="(p, i) in source.paragraphs.length
            ? source.paragraphs
            : [source.excerpt]"
          :key="i"
          :class="{ selected: p === source.excerpt }"
          >{{ p }}</pre>
      </template>
      <el-tabs v-else-if="data" v-model="tab" @tab-change="term = ''">
        <el-tab-pane :label="t('core.graph.quality')" name="quality">
          <small>{{ t('core.graph.coverageHelp') }}</small>
          <article v-for="d in data.documents" :key="d.id">
            <strong>{{ d.title }}</strong>
            <p>
              {{ t('core.graph.metrics', {
                chunks: formatNumber(d.chunks), entities: formatNumber(d.entities),
                relations: formatNumber(d.relations),
                coverage: d.relations ? formatNumber(d.cited / d.relations, { style: 'percent' }) : '—',
              }) }}
            </p>
            <small v-if="d.report">
              {{ t('core.graph.batches', {
                completed: formatNumber(d.report.completed), total: formatNumber(d.report.batches),
              }) }} ·
              <template v-if="d.report.failed">
                {{ t('core.graph.batchFailed', { batch: d.report.failed }) }} ·
              </template>
              {{ d.report.reason || t('core.graph.complete') }}
            </small>
            <small v-else>{{ t('core.graph.legacy') }}</small>
          </article>
        </el-tab-pane>
        <el-tab-pane :label="t('core.graph.facts')" name="facts">
          <el-input
            v-model="term"
            clearable
            :placeholder="t('core.graph.find')"
          />
          <article v-for="f in facts" :key="f.id">
            <strong>{{ f.left }} → {{ f.kind }} → {{ f.right }}</strong
            > · <small>{{
              { approved: t('core.graph.approved'), rejected: t('core.graph.rejected'), pending: t('core.graph.pending') }[
                f.status
              ]
            }}</small>
            <p>{{ f.text }}</p>
            <small
              >{{ f.title }}
              {{ f.start ? f.start + ' — ' + (f.end || t('core.graph.present')) : '' }}</small
            >
            <div>
              <el-button link type="primary" @click="open(f.id)"
                >{{ t('core.graph.viewSource') }}</el-button
              >
              <template v-if="manage">
                <el-button link @click="edit('approve', f)">{{ t('core.graph.approve') }}</el-button>
                <el-button link @click="edit('correct', f)">{{ t('core.graph.correct') }}</el-button>
                <el-button link type="danger" @click="edit('reject', f)"
                  >{{ t('core.graph.reject') }}</el-button
                >
              </template>
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane :label="t('core.graph.entities')" name="entities">
          <el-input v-model="term" clearable :placeholder="t('core.graph.findEntity')" />
          <article v-for="e in entries" :key="e.id">
            <strong>{{ e.name }}</strong
            > · <small
              >{{ e.type }} · {{ e.title }}
              {{ e.identity ? t('core.graph.marked') : '' }}</small
            >
            <div v-if="manage">
              <el-select
                v-model="target[e.id]"
                filterable
                style="width: 46%"
                :placeholder="t('core.graph.choose')"
              >
                <el-option
                  v-for="n in data.entities.filter(
                    (x) => x.id !== e.id && x.type === e.type,
                  )"
                  :key="n.id"
                  :value="n.id"
                  :label="n.name + ' · ' + n.title"
                />
              </el-select>
              <el-button
                text
                type="primary"
                :disabled="!target[e.id]"
                @click="edit('merge', e, target[e.id])"
                >{{ t('core.graph.merge') }}</el-button
              >
              <el-button text @click="edit('split', e)">{{ t('core.graph.split') }}</el-button>
              <el-button text @click="edit('rename', e)">{{ t('core.graph.rename') }}</el-button>
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane :label="t('core.graph.paths')" name="paths">
          <small>{{ t('core.graph.pathsHelp') }}</small>
          <el-empty
            v-if="!data.paths.length"
            :description="t('core.graph.noPaths')"
          />
          <article v-for="(p, i) in data.paths" :key="i">
            <strong>{{ p.from }} — {{ p.via }} — {{ p.to }}</strong
            > · {{ p.time }}
            <div v-for="edge in p.edges" :key="edge.id">
              <el-button link type="primary" @click="open(edge.id)"
                >{{ edge.left }} · {{ edge.kind }} · {{ edge.right }}</el-button
              >
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane :label="t('core.graph.groups')" name="groups">
          <small>{{ t('core.graph.groupsHelp') }}</small>
          <article v-for="(g, i) in data.communities" :key="i">
            <strong>{{ t('core.graph.group', { index: formatNumber(i + 1), count: formatNumber(g.length) }) }}</strong>
            <p>{{ g.join(locale === 'zh-CN' ? '、' : ', ') }}</p>
          </article>
        </el-tab-pane>
      </el-tabs>
    </div>
  </el-drawer>
</template>
<style scoped>
.insights {
  min-height: 200px;
  color: #253655;
  line-height: 1.7;
  overflow-wrap: anywhere;
}
article {
  border-bottom: 1px solid #e4ebf4;
  padding: 16px 0;
}
article div {
  margin-top: 10px;
}
p {
  margin: 6px 0;
}
small {
  color: #596982;
  font-size: 14px;
}
blockquote,
.selected {
  background: #eff6ff;
  border-left: 3px solid #2478ff;
  padding: 14px;
  margin: 14px 0;
}
pre,
blockquote {
  white-space: pre-wrap;
  font: inherit;
}
</style>
