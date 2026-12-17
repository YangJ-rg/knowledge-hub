<script setup>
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
  const res = await fetch(url, options);
  if (!res.ok)
    throw Error(
      (await res.json().catch(() => null))?.message || '读取图谱失败',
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
        await ElMessageBox.prompt('填写修正后的内容', '修正图谱', {
          inputValue: item.name || item.kind,
          inputPattern: /\S/,
        })
      ).value;
    } else
      await ElMessageBox.confirm(
        '确认更改这条记录？原始文档将保留。',
        '图谱审核',
      );
    await request('/api/graph/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, action, value }),
    });
    emit('changed');
    target.value = {};
    await open();
    ElMessage.success('图谱已更新');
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
    :title="source ? '原文定位' : '文档图谱分析'"
    @closed="
      revision++;
      data = null;
      source = null;
      term = '';
    "
  >
    <div v-loading="busy" class="insights">
      <template v-if="source">
        <el-button text type="primary" @click="open()">返回图谱分析</el-button>
        <h3>
          {{ source.title }} ·
          {{ source.page ? '第 ' + source.page + ' 页' : '原文片段' }}
        </h3>
        <blockquote>{{ source.quote }}</blockquote>
        <a
          v-if="source.url"
          :href="source.url"
          target="_blank"
          rel="noopener noreferrer"
          >打开原文件</a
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
        <el-tab-pane label="抽取质量" name="quality">
          <small>最近 100 份可见文档 · 覆盖率按有原文关联的关系数计算</small>
          <article v-for="d in data.documents" :key="d.id">
            <strong>{{ d.title }}</strong>
            <p>
              {{ d.chunks }} 个片段 · {{ d.entities }} 个实体 · {{
                d.relations
              }}
              条关系 · 证据覆盖
              {{
                d.relations
                  ? Math.round((100 * d.cited) / d.relations) + '%'
                  : '—'
              }}
            </p>
            <small v-if="d.report"
              >模型批次 {{ d.report.completed }} / {{ d.report.batches }} · {{
                d.report.failed ? '第 ' + d.report.failed + ' 批失败 · ' : ''
              }}{{ d.report.reason || '抽取完成' }}</small
            >
            <small v-else>旧版数据，暂无抽取记录</small>
          </article>
        </el-tab-pane>
        <el-tab-pane label="关系审核" name="facts">
          <el-input
            v-model="term"
            clearable
            placeholder="查找实体、关系或文档"
          />
          <article v-for="f in facts" :key="f.id">
            <strong>{{ f.left }} → {{ f.kind }} → {{ f.right }}</strong
            > · <small>{{
              { approved: '已确认', rejected: '已驳回', pending: '待审核' }[
                f.status
              ]
            }}</small>
            <p>{{ f.text }}</p>
            <small
              >{{ f.title }}
              {{ f.start ? f.start + ' — ' + (f.end || '至今') : '' }}</small
            >
            <div>
              <el-button link type="primary" @click="open(f.id)"
                >查看原文</el-button
              >
              <template v-if="manage">
                <el-button link @click="edit('approve', f)">确认</el-button>
                <el-button link @click="edit('correct', f)">修正关系</el-button>
                <el-button link type="danger" @click="edit('reject', f)"
                  >驳回</el-button
                >
              </template>
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane label="实体消歧" name="entities">
          <el-input v-model="term" clearable placeholder="搜索名称、文档" />
          <article v-for="e in entries" :key="e.id">
            <strong>{{ e.name }}</strong
            > · <small
              >{{ e.type }} · {{ e.title }}
              {{ e.identity ? '· 已人工标记' : '' }}</small
            >
            <div v-if="manage">
              <el-select
                v-model="target[e.id]"
                filterable
                style="width: 46%"
                placeholder="选择同一实体"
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
                >合并</el-button
              >
              <el-button text @click="edit('split', e)">拆分</el-button>
              <el-button text @click="edit('rename', e)">改名</el-button>
            </div>
          </article>
        </el-tab-pane>
        <el-tab-pane label="间接关系" name="paths">
          <small>共同关联和年份重叠只提供线索，不能据此确认同事关系。</small>
          <el-empty
            v-if="!data.paths.length"
            description="暂未找到共享实体的两跳路径"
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
        <el-tab-pane label="关联群组" name="groups">
          <small>按可见业务关系的连通性分组，最多分析 1000 条关系。</small>
          <article v-for="(g, i) in data.communities" :key="i">
            <strong>群组 {{ i + 1 }} · {{ g.length }} 个实体</strong>
            <p>{{ g.join('、') }}</p>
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
