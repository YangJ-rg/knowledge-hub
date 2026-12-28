<script setup>
import { apiErrorMessage } from '../lib/apiError';
import { t, formatDate, formatNumber } from '../i18n';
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
const dialogTitle = computed(() => editingAppId.value ? t('admin.app.edit') : t('admin.app.create'));
const filteredApps = computed(() => { const keyword = search.value.trim().toLowerCase(); return apps.value.filter((app) => (!serviceFilter.value || app.tools?.some(tool => tool.sourceServiceId === serviceFilter.value)) && (statusFilter.value === 'all' || app.status === statusFilter.value) && (!keyword || `${app.name || ''} ${app.slug || ''} ${app.description || ''}`.toLowerCase().includes(keyword))); });
const pagedApps = computed(() => filteredApps.value.slice((currentPage.value - 1) * pageSize.value, currentPage.value * pageSize.value));
async function request(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(apiErrorMessage(body?.message, t('admin.requestFailed')));
  }
  return body;
}
async function load() { loading.value = true; try { [apps.value, documents.value, services.value] = await Promise.all([request('/api/mcp/apps'), request('/api/documents?page=1&pageSize=100'), request('/api/mcp/services')]); documents.value = documents.value.items || []; if (currentPage.value > Math.max(1, Math.ceil(filteredApps.value.length / pageSize.value))) currentPage.value = 1; } catch (e) { ElMessage.error(e.message); } finally { loading.value = false; } }
async function loadTools(serviceId) { if (!serviceId || serviceTools.value[serviceId]) return; try { serviceTools.value[serviceId] = await request(`/api/mcp/services/${serviceId}/tools`); } catch (e) { ElMessage.error(e.message); } }
function openCreate() { editingAppId.value = ''; form.value = { name: '', slug: '', description: '', documentIds: [], tools: [], rateLimitPerMinute: 30, maxResultChars: 12000 }; dialog.value = true; }
async function openEdit(app) { editingAppId.value = app.id; form.value = { name: app.name || '', slug: app.slug || '', description: app.description || '', documentIds: [...(app.documentIds || [])].map(String), tools: (app.tools || []).map((tool) => ({ serviceId: tool.sourceServiceId, toolName: tool.sourceToolName, publicToolName: tool.publicToolName })), rateLimitPerMinute: Number(app.rateLimitPerMinute || 30), maxResultChars: Number(app.maxResultChars || 12000) }; dialog.value = true; await Promise.all(form.value.tools.map((tool) => loadTools(tool.serviceId))); }
function addTool() { form.value.tools.push({ serviceId: '', toolName: '', publicToolName: '' }); }
function queryApps() { search.value = searchInput.value; statusFilter.value = statusInput.value; currentPage.value = 1; }
function resetFilters() { serviceFilter.value = ''; searchInput.value = ''; statusInput.value = 'all'; queryApps(); }
function statusLabel(status) { return { draft: t('admin.draft'), published: t('admin.published'), paused: t('admin.paused'), revoked: t('admin.revoked') }[status] || status; }
function statusType(status) { return status === 'published' ? 'success' : status === 'draft' ? 'info' : status === 'paused' ? 'warning' : 'danger'; }
async function save() { try { const editing = Boolean(editingAppId.value); const { slug, ...editableFields } = form.value; const payload = { ...(editing ? editableFields : { ...editableFields, slug }), tools: form.value.tools.map(({ publicToolName, ...tool }) => publicToolName?.trim() ? { ...tool, publicToolName: publicToolName.trim() } : tool) }; const row = await request(editing ? `/api/mcp/apps/${editingAppId.value}` : '/api/mcp/apps', { method: editing ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }); dialog.value = false; await load(); ElMessage.success(editing ? t('admin.app.updated', { name: row.name }) : t('admin.app.created', { name: row.name })); } catch (e) { ElMessage.error(e.message); } }
async function status(app, action) { try { if (action === 'pause') await ElMessageBox.confirm(t('admin.app.pausePrompt', { name: app.name, endpoint: app.endpoint }), t('admin.app.pauseTitle'), { confirmButtonText: t('admin.pauseConfirm'), cancelButtonText: t('admin.cancel'), type: 'warning' }); await request(`/api/mcp/apps/${app.id}/${action}`, { method: 'POST' }); await load(); ElMessage.success(action === 'publish' ? t('admin.app.published') : t('admin.app.paused')); } catch (e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(e.message); } }
async function removeApp(app) {
  if (deletingId.value) return;
  deletingId.value = app.id;
  try {
    await ElMessageBox.confirm(
      t('admin.app.deletePrompt', { name: app.name, slug: app.slug }),
      t('admin.app.deleteTitle'),
      { type: 'warning', confirmButtonText: t('admin.deleteForever'), cancelButtonText: t('admin.cancel'), confirmButtonClass: 'el-button--danger' },
    );
    await request(`/api/mcp/apps/${encodeURIComponent(app.id)}`, { method: 'DELETE' });
    apps.value = apps.value.filter((item) => item.id !== app.id);
    const lastPage = Math.max(1, Math.ceil(filteredApps.value.length / pageSize.value));
    currentPage.value = Math.min(currentPage.value, lastPage);
    ElMessage.success(t('admin.app.deleted'));
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(error instanceof Error ? error.message : t('admin.app.deleteFailed'));
    }
  } finally {
    deletingId.value = '';
  }
}

async function credential(app) { try { const result = await request(`/api/mcp/apps/${app.id}/credentials`, { method: 'POST' }); apiKey.value = result.apiKey; keyDialog.value = true; await load(); } catch (e) { ElMessage.error(e.message); } }
async function copyApiKey() { if (!apiKey.value) return; try { if (navigator.clipboard?.writeText && window.isSecureContext) await navigator.clipboard.writeText(apiKey.value); else { const input = document.createElement('textarea'); input.value = apiKey.value; input.setAttribute('readonly', ''); input.style.position = 'fixed'; input.style.opacity = '0'; document.body.appendChild(input); input.select(); const copied = document.execCommand('copy'); document.body.removeChild(input); if (!copied) throw new Error(t('admin.clipboardDenied')); } ElMessage.success(t('admin.keyCopied')); } catch (error) { ElMessage.error(error instanceof Error ? t('admin.copyFailure', { error: error.message }) : t('admin.copyManually')); } }
async function showAudit(app) { try { audit.value = await request(`/api/mcp/apps/${app.id}/audit-logs`); auditDialog.value = true; } catch (e) { ElMessage.error(e.message); } }
onMounted(load);
</script>

<template>
  <section class="system-list-page mcp-list-page published-mcp-page">
    <div class="mcp-list-heading"><h2>{{ t('admin.app.title') }}</h2></div>
    <div class="system-list-page-toolbar mcp-list-toolbar">
      <div class="system-role-toolbar-actions system-filter-actions mcp-filter-actions">
        <el-input v-model="searchInput" clearable :placeholder="t('admin.app.search')" :prefix-icon="Search" @keyup.enter="queryApps" />
        <el-select v-model="statusInput" :aria-label="t('admin.app.filter')"><el-option :label="t('admin.allStatuses')" value="all" /><el-option :label="t('admin.draft')" value="draft" /><el-option :label="t('admin.published')" value="published" /><el-option :label="t('admin.paused')" value="paused" /><el-option :label="t('admin.revoked')" value="revoked" /></el-select>
        <el-button type="primary" @click="queryApps">{{ t('admin.search') }}</el-button><el-button @click="resetFilters">{{ t('admin.reset') }}</el-button>
        <el-button class="system-create-role-button" type="primary" size="small" @click="openCreate"><el-icon><CirclePlus /></el-icon><span>{{ t('admin.app.add') }}</span></el-button>
      </div>
    </div>
    <el-alert v-if="serviceFilter" type="info" :title="t('admin.app.linked')" @close="resetFilters" />
    <div v-loading="loading" class="mcp-table-wrapper">
      <el-table :data="pagedApps" class="system-data-table mcp-data-table" :empty-text="t('admin.app.empty')">
        <el-table-column prop="name" :label="t('admin.app.app')" min-width="160" />
        <el-table-column :label="t('admin.description')" min-width="220" show-overflow-tooltip><template #default="{ row }">{{ row.description || '-' }}</template></el-table-column>
        <el-table-column :label="t('admin.app.status')" width="110"><template #default="{ row }"><el-tag :type="statusType(row.status)" effect="light">{{ statusLabel(row.status) }}</el-tag></template></el-table-column>
        <el-table-column :label="t('admin.scope')" width="130"><template #default="{ row }">{{ t('admin.resources', { documents: formatNumber(row.documentIds?.length || 0), tools: formatNumber(row.tools?.length || 0) }) }}</template></el-table-column>
        <el-table-column :label="t('admin.app.endpoint')" min-width="220" show-overflow-tooltip><template #default="{ row }"><code>{{ row.endpoint }}</code></template></el-table-column>
        <el-table-column :label="t('admin.actions')" min-width="310"><template #default="{ row }"><div class="mcp-table-actions"><el-button type="primary" link @click="openEdit(row)">{{ t('admin.edit') }}</el-button><el-button type="primary" link @click="credential(row)">{{ t('admin.app.generate') }}</el-button><el-button v-if="row.status !== 'published'" type="primary" link @click="status(row, 'publish')">{{ t('admin.publish') }}</el-button><el-button v-else type="primary" link @click="status(row, 'pause')">{{ t('admin.pause') }}</el-button><el-button type="primary" link @click="showAudit(row)">{{ t('admin.audit') }}</el-button>
          <el-button type="danger" link :loading="deletingId === row.id" :disabled="!!deletingId" @click="removeApp(row)">{{ t('admin.delete') }}</el-button>
        </div></template></el-table-column>
      </el-table>
      <div class="system-pagination mcp-pagination"><span>{{ t('admin.total', { count: formatNumber(filteredApps.length) }) }}</span><el-pagination v-model:current-page="currentPage" v-model:page-size="pageSize" :page-sizes="[10, 20, 50]" :total="filteredApps.length" layout="sizes, prev, pager, next, jumper" /></div>
    </div>
    <el-dialog v-model="dialog" :title="dialogTitle" width="min(92vw, 720px)" class="mcp-service-dialog" top="20px"><el-form label-position="top" class="mcp-service-form"><div class="mcp-form-section-heading"><strong>{{ t('admin.basics') }}</strong><span>{{ t('admin.app.hint') }}</span></div><div class="mcp-form-grid two-columns"><el-form-item :label="t('admin.app.name')" required><el-input v-model="form.name" /></el-form-item><el-form-item :label="t('admin.slug')" required><el-input v-model="form.slug" :placeholder="t('admin.app.slugExample')" :disabled="Boolean(editingAppId)" /></el-form-item></div><el-form-item :label="t('admin.description')"><el-input v-model="form.description" type="textarea" :rows="2" /></el-form-item><div class="mcp-form-section-heading"><strong>{{ t('admin.scope') }}</strong><span>{{ t('admin.app.scopeHint') }}</span></div><el-form-item :label="t('admin.documents')" required><el-select v-model="form.documentIds" multiple filterable :placeholder="t('admin.chooseDocuments')" class="mcp-full-width"><el-option v-for="doc in documents" :key="doc.id" :label="doc.title" :value="String(doc.id)" /></el-select></el-form-item><el-form-item :label="t('admin.app.tools')"><div class="tool-bindings"><div v-for="(tool, index) in form.tools" :key="index" class="tool-binding"><el-select v-model="tool.serviceId" filterable :placeholder="t('admin.app.chooseService')" @change="loadTools(tool.serviceId)"><el-option v-for="service in services.filter(s => s.enabled && s.trusted && s.status === 'ready')" :key="service.id" :label="service.name" :value="service.id" /></el-select><el-select v-model="tool.toolName" filterable :placeholder="t('admin.chooseTool')"><el-option v-for="candidate in (serviceTools[tool.serviceId] || []).filter(c => { const service = services.find(s => s.id === tool.serviceId); return !service?.blockedTools?.includes(c.name) && (!(service?.allowedTools?.length) || service.allowedTools.includes(c.name)); })" :key="candidate.name" :label="candidate.name" :value="candidate.name" /></el-select><el-input v-model="tool.publicToolName" :placeholder="t('admin.app.publicName')" /><el-button text type="danger" @click="form.tools.splice(index, 1)">{{ t('admin.delete') }}</el-button></div><el-button plain @click="addTool">{{ t('admin.addTool') }}</el-button></div></el-form-item><el-form-item :label="t('admin.app.rate')"><el-input-number v-model="form.rateLimitPerMinute" :min="1" :max="300" /></el-form-item></el-form><template #footer><el-button @click="dialog=false">{{ t('admin.cancel') }}</el-button><el-button type="primary" @click="save">{{ editingAppId ? t('admin.saveChanges') : t('admin.app.draft') }}</el-button></template></el-dialog>
    <el-dialog v-model="keyDialog" :title="t('admin.app.key')" width="min(94vw, 560px)" :close-on-click-modal="false"><el-alert type="warning" :closable="false" :title="t('admin.app.keyHint')" /><el-input class="key-value" :model-value="apiKey" readonly><template #append><el-button @click="copyApiKey">{{ t('admin.copy') }}</el-button></template></el-input></el-dialog>
    <el-dialog v-model="auditDialog" :title="t('admin.app.audit')" width="min(94vw, 760px)"><el-table :data="audit"><el-table-column prop="createdAt" :formatter="row => formatDate(row.createdAt)" :label="t('admin.time')" min-width="160" /><el-table-column prop="toolName" :label="t('admin.tool')" /><el-table-column prop="status" :label="t('admin.status')" /><el-table-column prop="durationMs" :formatter="row => row.durationMs == null ? '-' : formatNumber(row.durationMs)" :label="t('admin.durationMs')" /></el-table></el-dialog>
  </section>
</template>

<style scoped>
.key-value{margin-top:16px}code{font-size:12px;word-break:break-all}.tool-bindings{width:100%}.tool-binding{display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:8px;margin-bottom:8px}@media(max-width:700px){.tool-binding{grid-template-columns:1fr}}
@media (max-width: 700px) {
  .system-list-page, .mcp-table-wrapper, .system-list-page-toolbar { min-width: 0; max-width: 100%; }
  .system-list-page .system-filter-actions { display: flex; flex-wrap: wrap; width: 100%; gap: 8px; }
  .system-filter-actions > :is(.el-input, .el-select) { flex: 1 1 100%; width: 100%; min-width: 0; }
  .system-filter-actions :deep(.el-button) { max-width: 100%; height: auto; white-space: normal; margin-left: 0; }
  .mcp-list-heading h2, .mcp-form-section-heading, .mcp-tool-title-row { white-space: normal; overflow-wrap: anywhere; flex-wrap: wrap; }
  .mcp-form-grid.two-columns { grid-template-columns: minmax(0, 1fr); }
  .system-pagination { max-width: 100%; overflow-x: auto; flex-wrap: wrap; }
  :deep(.el-table) { max-width: 100%; }
  :deep(.el-checkbox) { height: auto; white-space: normal; }
}
</style>
