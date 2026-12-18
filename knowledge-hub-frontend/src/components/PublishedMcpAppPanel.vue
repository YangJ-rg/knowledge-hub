<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { CirclePlus, Search } from '@element-plus/icons-vue';

const props = defineProps({ linkedService: { type: String, default: '' } });
const serviceFilter = ref(props.linkedService);
const apps = ref([]); const documents = ref([]); const services = ref([]); const serviceTools = ref({}); const loading = ref(false); const dialog = ref(false); const audit = ref([]); const auditDialog = ref(false); const keyDialog = ref(false); const apiKey = ref('');
const searchInput = ref(''); const statusInput = ref('all'); const search = ref(''); const statusFilter = ref('all'); const currentPage = ref(1); const pageSize = ref(10);
const deletingId = ref('');
const editingAppId = ref('');
const form = ref({ name: '', slug: '', description: '', documentIds: [], tools: [], rateLimitPerMinute: 30, maxResultChars: 12000 });
const dialogTitle = computed(() => editingAppId.value ? '编辑 MCP 应用' : '创建 MCP 应用');
const filteredApps = computed(() => { const keyword = search.value.trim().toLowerCase(); return apps.value.filter((app) => (!serviceFilter.value || app.tools?.some(tool => tool.sourceServiceId === serviceFilter.value)) && (statusFilter.value === 'all' || app.status === statusFilter.value) && (!keyword || `${app.name || ''} ${app.slug || ''} ${app.description || ''}`.toLowerCase().includes(keyword))); });
const pagedApps = computed(() => filteredApps.value.slice((currentPage.value - 1) * pageSize.value, currentPage.value * pageSize.value));
function request(url, options = {}) { return fetch(url, options).then(async (response) => { const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(Array.isArray(body.message) ? body.message[0] : body.message || '请求失败'); return body; }); }
async function load() { loading.value = true; try { [apps.value, documents.value, services.value] = await Promise.all([request('/api/mcp/apps'), request('/api/documents?page=1&pageSize=100'), request('/api/mcp/services')]); documents.value = documents.value.items || []; if (currentPage.value > Math.max(1, Math.ceil(filteredApps.value.length / pageSize.value))) currentPage.value = 1; } catch (e) { ElMessage.error(e.message); } finally { loading.value = false; } }
async function loadTools(serviceId) { if (!serviceId || serviceTools.value[serviceId]) return; try { serviceTools.value[serviceId] = await request(`/api/mcp/services/${serviceId}/tools`); } catch (e) { ElMessage.error(e.message); } }
function openCreate() { editingAppId.value = ''; form.value = { name: '', slug: '', description: '', documentIds: [], tools: [], rateLimitPerMinute: 30, maxResultChars: 12000 }; dialog.value = true; }
async function openEdit(app) { editingAppId.value = app.id; form.value = { name: app.name || '', slug: app.slug || '', description: app.description || '', documentIds: [...(app.documentIds || [])].map(String), tools: (app.tools || []).map((tool) => ({ serviceId: tool.sourceServiceId, toolName: tool.sourceToolName, publicToolName: tool.publicToolName })), rateLimitPerMinute: Number(app.rateLimitPerMinute || 30), maxResultChars: Number(app.maxResultChars || 12000) }; dialog.value = true; await Promise.all(form.value.tools.map((tool) => loadTools(tool.serviceId))); }
function addTool() { form.value.tools.push({ serviceId: '', toolName: '', publicToolName: '' }); }
function queryApps() { search.value = searchInput.value; statusFilter.value = statusInput.value; currentPage.value = 1; }
function resetFilters() { serviceFilter.value = ''; searchInput.value = ''; statusInput.value = 'all'; queryApps(); }
function statusLabel(status) { return { draft: '草稿', published: '已发布', paused: '已暂停', revoked: '已撤销' }[status] || status; }
function statusType(status) { return status === 'published' ? 'success' : status === 'draft' ? 'info' : status === 'paused' ? 'warning' : 'danger'; }
async function save() { try { const editing = Boolean(editingAppId.value); const { slug, ...editableFields } = form.value; const payload = { ...(editing ? editableFields : { ...editableFields, slug }), tools: form.value.tools.map(({ publicToolName, ...tool }) => publicToolName?.trim() ? { ...tool, publicToolName: publicToolName.trim() } : tool) }; const row = await request(editing ? `/api/mcp/apps/${editingAppId.value}` : '/api/mcp/apps', { method: editing ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }); dialog.value = false; await load(); ElMessage.success(editing ? `MCP 应用已更新：${row.name}` : `已创建 MCP 应用：${row.name}`); } catch (e) { ElMessage.error(e.message); } }
async function status(app, action) { try { if (action === 'pause') await ElMessageBox.confirm(`暂停“${app.name}”后，${app.endpoint} 将立即拒绝所有外部调用，已生成的 API Key 也暂时不可用。`, '确认暂停 MCP 应用', { confirmButtonText: '确认暂停', cancelButtonText: '取消', type: 'warning' }); await request(`/api/mcp/apps/${app.id}/${action}`, { method: 'POST' }); await load(); ElMessage.success(action === 'publish' ? 'MCP 应用已发布' : 'MCP 应用已暂停'); } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message); } }
async function removeApp(app) {
  if (deletingId.value) return;
  deletingId.value = app.id;
  try {
    await ElMessageBox.confirm(
      `确定永久删除“${app.name}”（${app.slug}）吗？该应用的访问地址和所有 API Key 将失效，审计记录、文档和工具绑定将一并删除。原始文档和 MCP 服务会保留。此操作无法撤销。`,
      '删除 MCP 应用',
      { type: 'warning', confirmButtonText: '永久删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' },
    );
    await request(`/api/mcp/apps/${encodeURIComponent(app.id)}`, { method: 'DELETE' });
    apps.value = apps.value.filter((item) => item.id !== app.id);
    const lastPage = Math.max(1, Math.ceil(filteredApps.value.length / pageSize.value));
    currentPage.value = Math.min(currentPage.value, lastPage);
    ElMessage.success('MCP 应用已删除');
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(error instanceof Error ? error.message : 'MCP 应用删除失败');
    }
  } finally {
    deletingId.value = '';
  }
}

async function credential(app) { try { const result = await request(`/api/mcp/apps/${app.id}/credentials`, { method: 'POST' }); apiKey.value = result.apiKey; keyDialog.value = true; await load(); } catch (e) { ElMessage.error(e.message); } }
async function copyApiKey() { if (!apiKey.value) return; try { if (navigator.clipboard?.writeText && window.isSecureContext) await navigator.clipboard.writeText(apiKey.value); else { const input = document.createElement('textarea'); input.value = apiKey.value; input.setAttribute('readonly', ''); input.style.position = 'fixed'; input.style.opacity = '0'; document.body.appendChild(input); input.select(); const copied = document.execCommand('copy'); document.body.removeChild(input); if (!copied) throw new Error('浏览器未允许访问剪贴板'); } ElMessage.success('API Key 已复制到剪贴板'); } catch (error) { ElMessage.error(error instanceof Error ? `复制失败：${error.message}` : '复制失败，请手动复制 API Key'); } }
async function showAudit(app) { try { audit.value = await request(`/api/mcp/apps/${app.id}/audit-logs`); auditDialog.value = true; } catch (e) { ElMessage.error(e.message); } }
onMounted(load);
</script>

<template>
  <section class="system-list-page mcp-list-page published-mcp-page">
    <div class="mcp-list-heading"><h2>MCP 应用发布</h2></div>
    <div class="system-list-page-toolbar mcp-list-toolbar">
      <div class="system-role-toolbar-actions system-filter-actions mcp-filter-actions">
        <el-input v-model="searchInput" clearable placeholder="搜索应用名称或标识" :prefix-icon="Search" @keyup.enter="queryApps" />
        <el-select v-model="statusInput" aria-label="按发布状态筛选"><el-option label="全部状态" value="all" /><el-option label="草稿" value="draft" /><el-option label="已发布" value="published" /><el-option label="已暂停" value="paused" /><el-option label="已撤销" value="revoked" /></el-select>
        <el-button type="primary" @click="queryApps">查询</el-button><el-button @click="resetFilters">重置</el-button>
        <el-button class="system-create-role-button" type="primary" size="small" @click="openCreate"><el-icon><CirclePlus /></el-icon><span>创建应用</span></el-button>
      </div>
    </div>
    <el-alert v-if="serviceFilter" type="info" title="仅显示关联应用。编辑应用，在外部 MCP 工具中移除对应服务的工具并保存即可解绑。" @close="resetFilters" />
    <div v-loading="loading" class="mcp-table-wrapper">
      <el-table :data="pagedApps" class="system-data-table mcp-data-table" empty-text="暂无匹配的 MCP 应用">
        <el-table-column prop="name" label="应用" min-width="160" />
        <el-table-column label="应用说明" min-width="220" show-overflow-tooltip><template #default="{ row }">{{ row.description || '-' }}</template></el-table-column>
        <el-table-column label="发布状态" width="110"><template #default="{ row }"><el-tag :type="statusType(row.status)" effect="light">{{ statusLabel(row.status) }}</el-tag></template></el-table-column>
        <el-table-column label="资源范围" width="130"><template #default="{ row }">{{ row.documentIds?.length || 0 }} 篇文档 · {{ row.tools?.length || 0 }} 个工具</template></el-table-column>
        <el-table-column label="公开 Endpoint" min-width="220" show-overflow-tooltip><template #default="{ row }"><code>{{ row.endpoint }}</code></template></el-table-column>
        <el-table-column label="操作" min-width="310"><template #default="{ row }"><div class="mcp-table-actions"><el-button type="primary" link @click="openEdit(row)">编辑</el-button><el-button type="primary" link @click="credential(row)">生成 Key</el-button><el-button v-if="row.status !== 'published'" type="primary" link @click="status(row, 'publish')">发布</el-button><el-button v-else type="primary" link @click="status(row, 'pause')">暂停</el-button><el-button type="primary" link @click="showAudit(row)">审计</el-button>
          <el-button type="danger" link :loading="deletingId === row.id" :disabled="!!deletingId" @click="removeApp(row)">删除</el-button>
        </div></template></el-table-column>
      </el-table>
      <div class="system-pagination mcp-pagination"><span>共 {{ filteredApps.length }} 条</span><el-pagination v-model:current-page="currentPage" v-model:page-size="pageSize" :page-sizes="[10, 20, 50]" :total="filteredApps.length" layout="sizes, prev, pager, next, jumper" /></div>
    </div>
    <el-dialog v-model="dialog" :title="dialogTitle" width="min(92vw, 720px)" class="mcp-service-dialog" top="20px"><el-form label-position="top" class="mcp-service-form"><div class="mcp-form-section-heading"><strong>基础信息</strong><span>定义一个独立、可撤销的对外 MCP Endpoint</span></div><div class="mcp-form-grid two-columns"><el-form-item label="应用名称" required><el-input v-model="form.name" /></el-form-item><el-form-item label="唯一标识" required><el-input v-model="form.slug" placeholder="例如 product-support" :disabled="Boolean(editingAppId)" /></el-form-item></div><el-form-item label="应用说明"><el-input v-model="form.description" type="textarea" :rows="2" /></el-form-item><div class="mcp-form-section-heading"><strong>资源范围</strong><span>只允许公开已授权文档和服务白名单允许的工具</span></div><el-form-item label="文档范围" required><el-select v-model="form.documentIds" multiple filterable placeholder="请选择指定文档" class="mcp-full-width"><el-option v-for="doc in documents" :key="doc.id" :label="doc.title" :value="String(doc.id)" /></el-select></el-form-item><el-form-item label="外部 MCP 工具"><div class="tool-bindings"><div v-for="(tool, index) in form.tools" :key="index" class="tool-binding"><el-select v-model="tool.serviceId" filterable placeholder="选择已连接服务" @change="loadTools(tool.serviceId)"><el-option v-for="service in services.filter(s => s.enabled && s.trusted && s.status === 'ready')" :key="service.id" :label="service.name" :value="service.id" /></el-select><el-select v-model="tool.toolName" filterable placeholder="选择服务允许工具"><el-option v-for="candidate in (serviceTools[tool.serviceId] || []).filter(c => { const service = services.find(s => s.id === tool.serviceId); return !service?.blockedTools?.includes(c.name) && (!(service?.allowedTools?.length) || service.allowedTools.includes(c.name)); })" :key="candidate.name" :label="candidate.name" :value="candidate.name" /></el-select><el-input v-model="tool.publicToolName" placeholder="公开名（可选）" /><el-button text type="danger" @click="form.tools.splice(index, 1)">删除</el-button></div><el-button plain @click="addTool">添加工具</el-button></div></el-form-item><el-form-item label="每分钟调用"><el-input-number v-model="form.rateLimitPerMinute" :min="1" :max="300" /></el-form-item></el-form><template #footer><el-button @click="dialog=false">取消</el-button><el-button type="primary" @click="save">{{ editingAppId ? '保存修改' : '创建草稿' }}</el-button></template></el-dialog>
    <el-dialog v-model="keyDialog" title="MCP 应用 API Key" width="560px" :close-on-click-modal="false"><el-alert type="warning" :closable="false" title="此 Key 仅显示一次。请立即保存；遗失后只能生成新 Key 并撤销旧 Key。" /><el-input class="key-value" :model-value="apiKey" readonly><template #append><el-button @click="copyApiKey">复制</el-button></template></el-input></el-dialog>
    <el-dialog v-model="auditDialog" title="最近调用审计" width="760px"><el-table :data="audit"><el-table-column prop="createdAt" label="时间" min-width="160" /><el-table-column prop="toolName" label="工具" /><el-table-column prop="status" label="状态" /><el-table-column prop="durationMs" label="耗时(ms)" /></el-table></el-dialog>
  </section>
</template>

<style scoped>
.key-value{margin-top:16px}code{font-size:12px;word-break:break-all}.tool-bindings{width:100%}.tool-binding{display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:8px;margin-bottom:8px}@media(max-width:700px){.tool-binding{grid-template-columns:1fr}}
</style>
