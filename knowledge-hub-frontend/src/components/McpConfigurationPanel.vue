<script setup>
import { apiErrorMessage } from '../lib/apiError';
import { t, formatNumber } from '../i18n';
const emit = defineEmits(['view-apps']);
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  CirclePlus,
  Connection,
  Delete,
  Edit,
  Link,
  RefreshRight,
  Tools,
  VideoPlay,
} from "@element-plus/icons-vue";

defineOptions({ name: "McpConfigurationPanel" });

const services = ref([]);
const loading = ref(false);
const saving = ref(false);
const dialogVisible = ref(false);
const toolsVisible = ref(false);
const toolSchemaVisible = ref(false);
const toolsLoading = ref(false);
const syncLoadingId = ref("");
const formToolsLoading = ref(false);
const formDiscoveredTools = ref([]);
const selectedService = ref(null);
const selectedTools = ref([]);
const selectedTool = ref(null);
const toolCatalogByName = ref({});
const testLoadingId = ref("");
const connectLoadingId = ref("");
const serviceError = ref(null);
const errorMessage = computed(() => serviceError.value == null ? '' : serviceError.value.message || t('admin.mcp.loadFailed'));
const mode = ref("create");
const searchInput = ref("");
const transportInput = ref("all");
const statusInput = ref("all");
const enabledInput = ref("all");
const search = ref("");
const transportFilter = ref("all");
const statusFilter = ref("all");
const enabledFilter = ref("all");
const currentPage = ref(1);
const pageSize = ref(10);
let discoveryRevision = 0;

const emptyForm = () => ({
  name: "",
  slug: "",
  description: "",
  transport: "streamable_http",
  endpoint: "",
  command: "",
  argsText: "",
  cwd: "",
  authType: "none",
  secret: "",
  timeoutMs: 15000,
  maxConcurrency: 2,
  allowedToolsText: "",
  blockedToolsText: "",
});

const form = ref(emptyForm());
const dialogTitle = computed(() =>
  mode.value === "create" ? t('admin.mcp.create') : t('admin.mcp.edit'),
);
const isEditing = computed(() => mode.value === "edit");
const availableFormTools = computed(() => {
  const tools = new Map(
    formDiscoveredTools.value.map((tool) => [tool.name, tool]),
  );
  for (const name of [
    ...splitLines(form.value.allowedToolsText),
    ...splitLines(form.value.blockedToolsText),
  ]) {
    if (!tools.has(name))
      tools.set(name, {
        name,
        description: t('admin.mcp.savedTool'),
      });
  }
  return [...tools.values()];
});
const filteredServices = computed(() => {
  const keyword = search.value.trim().toLowerCase();
  return services.value.filter((service) => {
    const matchesTransport =
      transportFilter.value === "all" ||
      service.transport === transportFilter.value;
    const matchesStatus =
      statusFilter.value === "all" || service.status === statusFilter.value;
    const matchesEnabled =
      enabledFilter.value === "all" ||
      (enabledFilter.value === "enabled" ? service.enabled : !service.enabled);
    const haystack =
      `${service.name || ""} ${service.slug || ""} ${service.description || ""} ${service.endpoint || ""} ${service.command || ""}`.toLowerCase();
    return (
      matchesTransport &&
      matchesStatus &&
      matchesEnabled &&
      (!keyword || haystack.includes(keyword))
    );
  });
});
const pagedServices = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value;
  return filteredServices.value.slice(start, start + pageSize.value);
});

function requestJson(url, options = {}) {
  return fetch(url, options).then(async (response) => {
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = payload?.message;
      const error = new Error();
      Object.defineProperty(error, 'message', {
        get: () => apiErrorMessage(message, t('admin.retryLater')),
      });
      error.code = payload?.code;
      throw error;
    }
    return payload;
  });
}

function splitLines(value) {
  return String(value || "")
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function joinLines(value) {
  return Array.isArray(value) ? value.join("\n") : "";
}

function selectedValues(value) {
  return Array.isArray(value) ? value : [];
}

async function loadServices() {
  loading.value = true;
  serviceError.value = null;
  try {
    const data = await requestJson("/api/mcp/services", { cache: "no-store" });
    services.value = Array.isArray(data) ? data : [];
    if (
      currentPage.value >
      Math.max(1, Math.ceil(filteredServices.value.length / pageSize.value))
    )
      currentPage.value = 1;
  } catch (error) {
    serviceError.value = error instanceof Error ? error : {};
  } finally {
    loading.value = false;
  }
}

function queryServices() {
  search.value = searchInput.value;
  transportFilter.value = transportInput.value;
  statusFilter.value = statusInput.value;
  enabledFilter.value = enabledInput.value;
  currentPage.value = 1;
}

function resetServiceFilters() {
  searchInput.value = "";
  transportInput.value = "all";
  statusInput.value = "all";
  enabledInput.value = "all";
  queryServices();
}

function openCreate() {
  discoveryRevision += 1;
  mode.value = "create";
  selectedService.value = null;
  form.value = emptyForm();
  formToolsLoading.value = false;
  formDiscoveredTools.value = [];
  dialogVisible.value = true;
}

function openEdit(service) {
  discoveryRevision += 1;
  mode.value = "edit";
  selectedService.value = service;
  formToolsLoading.value = false;
  formDiscoveredTools.value = [];
  form.value = {
    ...emptyForm(),
    name: service.name || "",
    slug: service.slug || "",
    description: service.description || "",
    transport: service.transport || "streamable_http",
    endpoint: service.endpoint || "",
    command: service.command || "",
    argsText: joinLines(service.args),
    cwd: service.cwd || "",
    authType: service.authType || "none",
    timeoutMs: Number(service.timeoutMs || 15000),
    maxConcurrency: Number(service.maxConcurrency || 2),
    allowedToolsText: joinLines(service.allowedTools),
    blockedToolsText: joinLines(service.blockedTools),
    secret: "",
  };
  dialogVisible.value = true;
  if (service.enabled) void loadSavedTools(service);
}

async function loadSavedTools(service) {
  const revision = ++discoveryRevision;
  formToolsLoading.value = true;
  try {
    const data = await requestJson(
      `/api/mcp/services/${encodeURIComponent(service.id)}/tools`,
    );
    if (
      revision === discoveryRevision &&
      dialogVisible.value &&
      usesSavedConnection()
    ) {
      formDiscoveredTools.value = Array.isArray(data) ? data : [];
    }
  } catch (error) {
    if (
      revision === discoveryRevision &&
      dialogVisible.value &&
      selectedService.value?.id === service.id
    ) {
      ElMessage.warning(
        t('admin.mcp.discoveryWarning', { error: error instanceof Error ? error.message : t('admin.mcp.retry') }),
      );
    }
  } finally {
    if (revision === discoveryRevision) formToolsLoading.value = false;
  }
}

function usesSavedConnection() {
  const saved = selectedService.value;
  if (
    mode.value !== "edit" ||
    !saved?.id ||
    !saved.enabled ||
    form.value.secret.trim()
  )
    return false;
  if (
    form.value.transport !== saved.transport ||
    form.value.authType !== saved.authType
  )
    return false;
  return form.value.transport === "streamable_http"
    ? form.value.endpoint.trim() === (saved.endpoint || "")
    : form.value.command.trim() === (saved.command || "") &&
        form.value.cwd.trim() === (saved.cwd || "") &&
        JSON.stringify(splitLines(form.value.argsText)) ===
          JSON.stringify(saved.args || []);
}

function buildPayload() {
  const payload = {
    name: form.value.name.trim(),
    slug: form.value.slug.trim(),
    description: form.value.description.trim() || undefined,
    transport: form.value.transport,
    authType: form.value.authType,
    timeoutMs: Number(form.value.timeoutMs),
    maxConcurrency: Number(form.value.maxConcurrency),
    allowedTools: splitLines(form.value.allowedToolsText),
    blockedTools: splitLines(form.value.blockedToolsText),
  };
  if (form.value.transport === "streamable_http") {
    payload.endpoint = form.value.endpoint.trim();
  } else {
    payload.command = form.value.command.trim();
    payload.args = splitLines(form.value.argsText);
    payload.cwd = form.value.cwd.trim() || undefined;
  }
  if (form.value.secret.trim()) payload.secret = form.value.secret.trim();
  return payload;
}

function buildDiscoveryPayload() {
  const payload = {
    name: form.value.name.trim() || "temporary-discovery",
    slug: form.value.slug.trim() || "temporary-discovery",
    transport: form.value.transport,
    authType: form.value.authType,
    timeoutMs: Number(form.value.timeoutMs),
  };
  if (form.value.transport === "streamable_http") {
    payload.endpoint = form.value.endpoint.trim();
  } else {
    payload.command = form.value.command.trim();
    payload.args = splitLines(form.value.argsText);
    payload.cwd = form.value.cwd.trim() || undefined;
  }
  if (form.value.secret.trim()) payload.secret = form.value.secret.trim();
  return payload;
}

async function discoverFormTools() {
  if (
    form.value.transport === "streamable_http" &&
    !form.value.endpoint.trim()
  ) {
    ElMessage.warning(t('admin.mcp.endpointRequired'));
    return;
  }
  if (form.value.transport === "stdio" && !form.value.command.trim()) {
    ElMessage.warning(t('admin.mcp.commandRequired'));
    return;
  }
  const revision = ++discoveryRevision;
  formToolsLoading.value = true;
  try {
    const data = usesSavedConnection()
      ? await requestJson(
          `/api/mcp/services/${encodeURIComponent(selectedService.value.id)}/tools`,
        )
      : await requestJson("/api/mcp/services/discover-tools", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(buildDiscoveryPayload()),
        });
    if (revision !== discoveryRevision || !dialogVisible.value) return;
    formDiscoveredTools.value = Array.isArray(data) ? data : [];
    const names = new Set(formDiscoveredTools.value.map((tool) => tool.name));
    // 新发现的工具默认加入服务白名单；阻止列表仍然优先。
    form.value.allowedToolsText = [...names]
      .filter((name) => !splitLines(form.value.blockedToolsText).includes(name))
      .join("\n");
    form.value.blockedToolsText = splitLines(form.value.blockedToolsText)
      .filter((name) => names.has(name))
      .join("\n");
    ElMessage.success(t('admin.mcp.discovered', { count: formatNumber(formDiscoveredTools.value.length) }));
  } catch (error) {
    if (revision === discoveryRevision && dialogVisible.value) {
      ElMessage.error(
        error instanceof Error ? error.message : t('admin.mcp.discoveryFailed'),
      );
    }
  } finally {
    if (revision === discoveryRevision) formToolsLoading.value = false;
  }
}

function selectedToolNames(text) {
  return splitLines(text);
}

function setSelectedToolNames(target, values) {
  form.value[target] = selectedValues(values).join("\n");
}

function validateForm() {
  if (!form.value.name.trim() || !form.value.slug.trim()) {
    ElMessage.warning(t('admin.mcp.nameRequired'));
    return false;
  }
  if (
    form.value.transport === "streamable_http" &&
    !form.value.endpoint.trim()
  ) {
    ElMessage.warning(t('admin.mcp.httpRequired'));
    return false;
  }
  if (form.value.transport === "stdio" && !form.value.command.trim()) {
    ElMessage.warning(t('admin.mcp.stdioRequired'));
    return false;
  }
  return true;
}

async function saveService() {
  if (!validateForm()) return;
  saving.value = true;
  try {
    const id = selectedService.value?.id;
    const saved = await requestJson(
      id ? `/api/mcp/services/${encodeURIComponent(id)}` : "/api/mcp/services",
      {
        method: id ? "PATCH" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildPayload()),
      },
    );
    try {
      const syncResult = await requestJson(
        `/api/mcp/services/${encodeURIComponent(saved.id || id)}/sync-tools`,
        { method: "POST" },
      );
      ElMessage.success(
        t('admin.mcp.synced', { result: id ? t('admin.mcp.updated') : t('admin.mcp.created'), count: formatNumber(syncResult.toolCount || 0) }),
      );
    } catch (syncError) {
      ElMessage.warning(
        t('admin.mcp.syncWarning', { result: id ? t('admin.mcp.updated') : t('admin.mcp.created'), error: syncError instanceof Error ? syncError.message : t('admin.mcp.retryLater') }),
      );
    }
    dialogVisible.value = false;
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : t('admin.mcp.saveFailed'),
    );
  } finally {
    saving.value = false;
  }
}

async function removeService(service) {
  try {
    await ElMessageBox.confirm(
      t('admin.mcp.deletePrompt', { name: service.name }),
      t('admin.mcp.deleteTitle'),
      {
        type: "warning",
        confirmButtonText: t('admin.confirmDelete'),
        cancelButtonText: t('admin.cancel'),
      },
    );
    await requestJson(`/api/mcp/services/${encodeURIComponent(service.id)}`, {
      method: "DELETE",
    });
    ElMessage.success(t('admin.mcp.deleted'));
    await loadServices();
  } catch (error) {
    if (error === "cancel" || error === "close") return;
    if (error?.code === "MCP_SERVICE_IN_USE") {
      const view = await ElMessageBox.confirm(error.message, t('admin.mcp.inUse'), {
        type: "warning",
        confirmButtonText: t('admin.mcp.viewApps'),
        cancelButtonText: t('admin.cancel'),
      }).then(() => true, () => false);
      if (view) emit('view-apps', service.id);
      return;
    }
    ElMessage.error(
      error instanceof Error ? error.message : t('admin.mcp.deleteFailed'),
    );
  }
}

async function testService(service) {
  testLoadingId.value = service.id;
  try {
    const result = await requestJson(
      `/api/mcp/services/${encodeURIComponent(service.id)}/test`,
      { method: "POST" },
    );
    ElMessage.success(
      t('admin.mcp.testSuccess', { count: formatNumber(result.toolCount ?? 0), duration: result.durationMs == null ? '-' : formatNumber(result.durationMs) }),
    );
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : t('admin.mcp.testFailed'),
    );
    await loadServices();
  } finally {
    testLoadingId.value = "";
  }
}

async function connectService(service) {
  connectLoadingId.value = service.id;
  try {
    await requestJson(
      `/api/mcp/services/${encodeURIComponent(service.id)}/connect`,
      { method: "POST" },
    );
    const syncResult = await requestJson(
      `/api/mcp/services/${encodeURIComponent(service.id)}/sync-tools`,
      { method: "POST" },
    );
    ElMessage.success(
      t('admin.mcp.connectedSummary', { count: formatNumber(syncResult.toolCount || 0) }),
    );
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : t('admin.mcp.connectFailed'),
    );
    await loadServices();
  } finally {
    connectLoadingId.value = "";
  }
}

async function closeService(service) {
  connectLoadingId.value = service.id;
  try {
    await requestJson(
      `/api/mcp/services/${encodeURIComponent(service.id)}/close`,
      { method: "POST" },
    );
    ElMessage.success(t('admin.mcp.disconnected'));
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : t('admin.mcp.disconnectFailed'),
    );
  } finally {
    connectLoadingId.value = "";
  }
}

async function showTools(service) {
  selectedService.value = service;
  toolsVisible.value = true;
  toolsLoading.value = true;
  selectedTools.value = [];
  toolCatalogByName.value = {};
  try {
    const data = await requestJson(
      `/api/mcp/services/${encodeURIComponent(service.id)}/tools`,
    );
    selectedTools.value = Array.isArray(data) ? data : [];
    const catalog = await requestJson(
      `/api/mcp/services/${encodeURIComponent(service.id)}/tool-catalog`,
    );
    toolCatalogByName.value = Object.fromEntries(
      (Array.isArray(catalog) ? catalog : []).map((item) => [
        item.toolName,
        item,
      ]),
    );
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : t('admin.mcp.discoveryFailed'),
    );
  } finally {
    toolsLoading.value = false;
  }
}

async function syncServiceTools(service) {
  syncLoadingId.value = service.id;
  try {
    const result = await requestJson(
      `/api/mcp/services/${encodeURIComponent(service.id)}/sync-tools`,
      { method: "POST" },
    );
    ElMessage.success(t('admin.mcp.syncedTools', { count: formatNumber(result.toolCount || 0) }));
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : t('admin.mcp.syncFailed'),
    );
  } finally {
    syncLoadingId.value = "";
  }
}

function showToolSchema(tool) {
  selectedTool.value = tool;
  toolSchemaVisible.value = true;
}

function formatToolSchema(schema) {
  if (!schema || typeof schema !== "object") return t('admin.mcp.noInput');
  try {
    return JSON.stringify(schema, null, 2);
  } catch {
    return t('admin.mcp.noSchema');
  }
}

function statusType(status) {
  return (
    {
      ready: "success",
      connecting: "warning",
      error: "danger",
      disabled: "info",
    }[status] || "info"
  );
}

function statusLabel(status) {
  return (
    {
      ready: t('admin.mcp.ready'),
      connecting: t('admin.mcp.connecting'),
      error: t('admin.mcp.error'),
      disabled: t('admin.disabled'),
    }[status] ||
    status ||
    t('admin.mcp.unknown')
  );
}

function transportLabel(transport) {
  return transport === "stdio" ? "stdio" : "Streamable HTTP";
}

onMounted(() => {
  void loadServices();
});
</script>

<template>
  <section class="system-list-page mcp-list-page">
    <el-alert
      v-if="errorMessage"
      class="mcp-error-alert"
      type="error"
      :closable="false"
      show-icon
      :title="errorMessage"
    />
    <div class="mcp-list-heading">
      <h2>{{ t('admin.mcp.title') }}</h2>
    </div>
    <div class="system-list-page-toolbar mcp-list-toolbar">
      <div
        class="system-role-toolbar-actions system-filter-actions mcp-filter-actions"
      >
        <el-input
          v-model="searchInput"
          clearable
          :placeholder="t('admin.mcp.search')"
          @keyup.enter="queryServices"
        />
        <el-select v-model="transportInput" :aria-label="t('admin.mcp.filterTransport')">
          <el-option :label="t('admin.mcp.allTransports')" value="all" />
          <el-option label="Streamable HTTP" value="streamable_http" />
          <el-option label="stdio" value="stdio" />
        </el-select>
        <el-select v-model="statusInput" :aria-label="t('admin.mcp.filterConnection')">
          <el-option :label="t('admin.allStatuses')" value="all" />
          <el-option :label="t('admin.mcp.ready')" value="ready" />
          <el-option :label="t('admin.mcp.connecting')" value="connecting" />
          <el-option :label="t('admin.mcp.error')" value="error" />
          <el-option :label="t('admin.disabled')" value="disabled" />
        </el-select>
        <el-select v-model="enabledInput" :aria-label="t('admin.mcp.filterEnabled')">
          <el-option :label="t('admin.mcp.allSwitches')" value="all" />
          <el-option :label="t('admin.enabled')" value="enabled" />
          <el-option :label="t('admin.disabled')" value="disabled" />
        </el-select>
        <el-button type="primary" @click="queryServices">{{ t('admin.search') }}</el-button>
        <el-button @click="resetServiceFilters">{{ t('admin.reset') }}</el-button>
        <el-button
          class="system-create-role-button"
          type="primary"
          size="small"
          @click="openCreate"
          ><el-icon><CirclePlus /></el-icon><span>{{ t('admin.mcp.add') }}</span></el-button
        >
      </div>
    </div>

    <div v-loading="loading" class="mcp-table-wrapper">
      <el-table
        :data="pagedServices"
        class="system-data-table mcp-data-table"
        :empty-text="t('admin.mcp.empty')"
      >
        <el-table-column :label="t('admin.service')" min-width="220">
          <template #default="{ row }">
            <div class="registered-user-cell mcp-service-cell">
              <span class="mcp-service-symbol"
                ><el-icon><Connection /></el-icon
              ></span>
              <span
                ><strong>{{ row.name }}</strong
                ><small>{{ row.slug }}</small></span
              >
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="t('admin.mcp.protocol')" width="145"
          ><template #default="{ row }"
            ><el-tag size="small" effect="plain">{{
              transportLabel(row.transport)
            }}</el-tag></template
          ></el-table-column
        >
        <el-table-column :label="t('admin.mcp.connection')" width="110"
          ><template #default="{ row }"
            ><el-tag :type="statusType(row.status)" effect="light">{{
              statusLabel(row.status)
            }}</el-tag></template
          ></el-table-column
        >
        <el-table-column :label="t('admin.mcp.address')" min-width="240" show-overflow-tooltip
          ><template #default="{ row }">{{
            row.transport === "streamable_http"
              ? row.endpoint || "-"
              : row.command || "-"
          }}</template></el-table-column
        >
        <el-table-column :label="t('admin.mcp.policy')" width="180"
          ><template #default="{ row }"
            ><span class="mcp-policy-cell"
              >{{ row.enabled ? t('admin.enabled') : t('admin.disabled') }} · {{ row.trusted ? t('admin.mcp.trusted') : t('admin.mcp.untrusted') }}<br />{{ t('admin.mcp.allowedCount', { count: row.allowedTools?.length ? formatNumber(row.allowedTools.length) : t('admin.mcp.all') }) }}</span
            ></template
          ></el-table-column
        >
        <el-table-column :label="t('admin.actions')" min-width="290">
          <template #default="{ row }">
            <div class="mcp-table-actions">
              <el-button type="primary" link @click="openEdit(row)"
                ><el-icon><Edit /></el-icon>{{ t('admin.edit') }}</el-button
              >
              <el-button
                type="primary"
                link
                :loading="testLoadingId === row.id"
                @click="testService(row)"
                ><el-icon><VideoPlay /></el-icon>{{ t('admin.mcp.test') }}</el-button
              >
              <el-button
                v-if="row.status !== 'ready'"
                type="primary"
                link
                :loading="connectLoadingId === row.id"
                :disabled="row.status === 'connecting'"
                @click="connectService(row)"
                ><el-icon><Link /></el-icon>{{ row.status === 'connecting' ? t('admin.mcp.connecting') : t('admin.mcp.connect') }}</el-button
              >
              <el-button
                type="primary"
                link
                :loading="syncLoadingId === row.id"
                @click="syncServiceTools(row)"
                ><el-icon><RefreshRight /></el-icon>{{ t('admin.mcp.sync') }}</el-button
              >
              <el-button type="primary" link @click="showTools(row)"
                ><el-icon><Tools /></el-icon>{{ t('admin.tool') }}</el-button
              >
              <el-button
                v-if="row.status === 'ready'"
                type="primary"
                link
                :loading="connectLoadingId === row.id"
                @click="closeService(row)"
                >{{ t('admin.mcp.disconnect') }}</el-button
              >
              <el-button type="danger" link @click="removeService(row)"
                ><el-icon><Delete /></el-icon>{{ t('admin.delete') }}</el-button
              >
            </div>
          </template>
        </el-table-column>
      </el-table>
      <div class="system-pagination mcp-pagination">
        <span>{{ t('admin.total', { count: formatNumber(filteredServices.length) }) }}</span>
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="[10, 20, 50]"
          :total="filteredServices.length"
          layout="sizes, prev, pager, next, jumper"
        />
      </div>
    </div>

    <el-dialog
      v-model="dialogVisible"
      :title="dialogTitle"
      width="min(92vw, 720px)"
      destroy-on-close
      class="mcp-service-dialog"
      top="20px"
    >
      <el-form label-position="top" class="mcp-service-form">
        <div class="mcp-form-section-heading">
          <strong>{{ t('admin.basics') }}</strong><span>{{ t('admin.mcp.basics') }}</span>
        </div>
        <div class="mcp-form-grid two-columns">
          <el-form-item :label="t('admin.mcp.name')" required
            ><el-input
              v-model="form.name"
              maxlength="120"
              :placeholder="t('admin.mcp.nameExample')"
          /></el-form-item>
          <el-form-item :label="t('admin.slug')" required
            ><el-input
              v-model="form.slug"
              maxlength="80"
              :placeholder="t('admin.mcp.slugExample')"
              :disabled="isEditing"
          /></el-form-item>
        </div>
        <el-form-item :label="t('admin.mcp.description')"
          ><el-input
            v-model="form.description"
            type="textarea"
            :rows="2"
            maxlength="500"
            show-word-limit
            :placeholder="t('admin.mcp.descriptionHint')"
        /></el-form-item>

        <div class="mcp-form-section-heading">
          <strong>{{ t('admin.mcp.connectionMethod') }}</strong><span>{{ t('admin.mcp.connectionHint') }}</span>
        </div>
        <div class="mcp-form-grid two-columns">
          <el-form-item :label="t('admin.mcp.transport')" required
            ><el-select v-model="form.transport" class="mcp-full-width"
              ><el-option
                label="Streamable HTTP"
                value="streamable_http" /><el-option
                :label="t('admin.mcp.stdio')"
                value="stdio" /></el-select
          ></el-form-item>
          <el-form-item :label="t('admin.mcp.auth')"
            ><el-select v-model="form.authType" class="mcp-full-width"
              ><el-option :label="t('admin.mcp.noAuth')" value="none" /><el-option
                label="API Key"
                value="api_key" /><el-option
                label="Bearer Token"
                value="bearer" /></el-select
          ></el-form-item>
        </div>
        <el-form-item v-if="form.transport === 'streamable_http'" required>
          <template #label>{{ t('admin.mcp.endpoint') }}</template>
          <el-input
            v-model="form.endpoint"
            :placeholder="t('admin.mcp.endpointExample')"
          >
            <template #append
              ><el-button :loading="formToolsLoading" @click="discoverFormTools"
                >{{ t('admin.mcp.discover') }}</el-button
              ></template
            >
          </el-input>
          <div class="mcp-form-help">
            {{ t('admin.mcp.endpointHelpStart') }}
            <strong>Streamable HTTP</strong> {{ t('admin.mcp.endpointHelpMiddle') }} <code>/mcp</code> {{ t('admin.mcp.endpointHelpExample') }}
            <code>https://mcp.example.com/mcp</code
            >{{ t('admin.mcp.endpointHelpEnd') }}
          </div>
        </el-form-item>
        <template v-else>
          <div class="mcp-form-grid two-columns">
            <el-form-item :label="t('admin.mcp.command')" required
              ><el-input v-model="form.command" :placeholder="t('admin.mcp.commandHint')"
            /></el-form-item>
            <el-form-item :label="t('admin.mcp.directory')"
              ><el-input
                v-model="form.cwd"
                :placeholder="t('admin.mcp.directoryHint')"
            /></el-form-item>
          </div>
          <el-form-item :label="t('admin.mcp.args')"
            ><el-input
              v-model="form.argsText"
              type="textarea"
              :rows="3"
              :placeholder="t('admin.mcp.argsExample')"
            />
            <div class="mcp-form-help">
              {{ t('admin.mcp.stdioHelp') }}
            </div></el-form-item
          >
        </template>
        <el-form-item
          :label="form.authType === 'none' ? t('admin.mcp.key') : t('admin.mcp.authKey')"
        >
          <el-input
            v-model="form.secret"
            type="password"
            show-password
            autocomplete="new-password"
            :placeholder="
              isEditing && selectedService?.secretConfigured
                ? t('admin.mcp.keepKey')
                : t('admin.mcp.encrypted')
            "
          />
        </el-form-item>
        <div v-if="form.transport === 'stdio'" class="mcp-discover-row">
          <el-button
            type="primary"
            plain
            :loading="formToolsLoading"
            @click="discoverFormTools"
            >{{ t('admin.mcp.discoverAction') }}</el-button
          ><span>{{ t('admin.mcp.discoverHint') }}</span>
        </div>

        <div class="mcp-form-section-heading">
          <strong>{{ t('admin.mcp.policy') }}</strong><span>{{ t('admin.mcp.limits') }}</span>
        </div>
        <div class="mcp-form-grid two-columns">
          <el-form-item :label="t('admin.mcp.timeout')"
            ><el-input-number
              v-model="form.timeoutMs"
              :min="1000"
              :max="120000"
              :step="1000"
              class="mcp-full-width"
          /></el-form-item>
          <el-form-item :label="t('admin.mcp.concurrency')"
            ><el-input-number
              v-model="form.maxConcurrency"
              :min="1"
              :max="32"
              class="mcp-full-width"
          /></el-form-item>
        </div>
        <div class="mcp-form-help">
          {{ t('admin.mcp.trustHint') }}
        </div>
        <div class="mcp-tools-discovery-note">
          <strong>{{ t('admin.mcp.howTo') }}</strong>
          {{ t('admin.mcp.howToStart') }}
          <code>tools/list</code>
          {{ t('admin.mcp.howToEnd') }}
        </div>
        <div class="mcp-form-grid two-columns mcp-tools-policy-grid">
          <el-form-item :label="t('admin.mcp.allow')">
            <el-select
              class="mcp-full-width"
              multiple
              filterable
              clearable
              :model-value="selectedToolNames(form.allowedToolsText)"
              :placeholder="t('admin.mcp.allowHint')"
              @update:model-value="
                setSelectedToolNames('allowedToolsText', $event)
              "
            >
              <el-option
                v-for="tool in availableFormTools"
                :key="tool.name"
                :label="tool.name"
                :value="tool.name"
                ><span>{{ tool.name }}</span
                ><small class="mcp-tool-option-description">{{
                  tool.description || t('admin.mcp.noDescription')
                }}</small></el-option
              >
            </el-select>
            <div class="mcp-form-help">
              {{ t('admin.mcp.allowHelp') }}
            </div>
          </el-form-item>
          <el-form-item :label="t('admin.mcp.block')">
            <el-select
              class="mcp-full-width"
              multiple
              filterable
              clearable
              :model-value="selectedToolNames(form.blockedToolsText)"
              :placeholder="t('admin.mcp.blockHint')"
              @update:model-value="
                setSelectedToolNames('blockedToolsText', $event)
              "
            >
              <el-option
                v-for="tool in availableFormTools"
                :key="tool.name"
                :label="tool.name"
                :value="tool.name"
                ><span>{{ tool.name }}</span
                ><small class="mcp-tool-option-description">{{
                  tool.description || t('admin.mcp.noDescription')
                }}</small></el-option
              >
            </el-select>
            <div class="mcp-form-help">
              {{ t('admin.mcp.blockHelp') }}
            </div>
          </el-form-item>
        </div>
      </el-form>
      <template #footer
        ><el-button @click="dialogVisible = false">{{ t('admin.cancel') }}</el-button
        ><el-button type="primary" :loading="saving" @click="saveService"
          >{{ t('admin.mcp.save') }}</el-button
        ></template
      >
    </el-dialog>

    <el-dialog
      v-model="toolsVisible"
      :title="
        selectedService ? t('admin.mcp.catalogTitle', { name: selectedService.name }) : t('admin.mcp.catalog')
      "
      width="min(92vw, 680px)"
      class="mcp-tools-dialog"
    >
      <div v-loading="toolsLoading" class="mcp-tools-list">
        <div v-if="!toolsLoading && selectedTools.length" class="mcp-tools-overview">
          <span class="mcp-tools-overview-icon"><el-icon><Tools /></el-icon></span>
          <span>
            <strong>{{ t('admin.mcp.availableTools', { count: formatNumber(selectedTools.length) }) }}</strong>
            <small>{{ t('admin.mcp.catalogHint') }}</small>
          </span>
        </div>
        <el-empty
          v-if="!toolsLoading && !selectedTools.length"
          :description="t('admin.mcp.noTools')"
          :image-size="60"
        />
        <div
          v-for="tool in selectedTools"
          :key="tool.name"
          class="mcp-tool-item"
        >
          <div class="mcp-tool-content">
            <div class="mcp-tool-title-row">
              <strong>{{ tool.name }}</strong>
              <el-tag
                v-if="toolCatalogByName[tool.name]?.schemaValid !== false && toolCatalogByName[tool.name]?.active !== false"
                type="success"
                size="small"
                effect="plain"
              >{{ t('admin.mcp.available') }}</el-tag>
            </div>
            <p>{{ tool.description || t('admin.mcp.missingDescription') }}</p>
            <el-tag
              v-if="toolCatalogByName[tool.name]?.schemaValid === false"
              type="danger"
              size="small"
              effect="light"
            >{{ t('admin.mcp.invalidSchema') }}{{ (toolCatalogByName[tool.name].schemaErrors || []).join(t('admin.mcp.errorSeparator')) }}</el-tag>
            <el-tag
              v-else-if="toolCatalogByName[tool.name]?.active === false"
              type="info"
              size="small"
              effect="plain"
            >{{ t('admin.mcp.expired') }}</el-tag>
            <div
              v-if="toolCatalogByName[tool.name]?.capabilityText"
              class="mcp-tool-capability"
              ><span>{{ t('admin.mcp.index') }}</span><p>{{
                toolCatalogByName[tool.name].capabilityText
              }}</p></div
            >
          </div>
          <div class="mcp-tool-action">
            <el-button
              v-if="tool.inputSchema"
              class="mcp-tool-schema-button"
              size="small"
              plain
              type="primary"
              @click="showToolSchema(tool)"
            >{{ t('admin.mcp.showParams') }}</el-button>
            <el-tag v-else size="small" effect="plain">{{ t('admin.mcp.noParams') }}</el-tag>
          </div>
        </div>
      </div>
      <template #footer
        ><el-button @click="toolsVisible = false">{{ t('admin.close') }}</el-button></template
      >
    </el-dialog>

    <el-dialog
      v-model="toolSchemaVisible"
      :title="selectedTool ? t('admin.mcp.paramsTitle', { name: selectedTool.name }) : t('admin.mcp.params')"
      width="min(92vw, 680px)"
      class="mcp-tool-schema-dialog"
    >
      <div v-if="selectedTool" class="mcp-tool-schema-content">
        <p class="mcp-tool-schema-description">
          {{ selectedTool.description || t('admin.mcp.missingDescription') }}
        </p>
        <pre class="mcp-tool-schema-pre">{{
          formatToolSchema(selectedTool.inputSchema)
        }}</pre>
      </div>
      <template #footer
        ><el-button @click="toolSchemaVisible = false"
          >{{ t('admin.close') }}</el-button
        ></template
      >
    </el-dialog>
  </section>
</template>

<style scoped>
@media (max-width: 700px) {
  .system-list-page, .mcp-table-wrapper, .system-list-page-toolbar { min-width: 0; max-width: 100%; }
  .mcp-list-toolbar .mcp-filter-actions {
    display: flex;
    flex-wrap: wrap;
    min-width: 0;
    width: 100%;
    gap: 10px;
  }
  .system-filter-actions > :is(.el-input, .el-select) { flex: 1 1 100%; width: 100%; min-width: 0; }
  .mcp-list-toolbar .mcp-filter-actions > .el-button {
    box-sizing: border-box;
    flex: 1 0 auto;
    min-width: 0;
    max-width: 100%;
    height: auto;
    min-height: 44px;
    margin: 0;
    padding: 10px 12px;
    white-space: normal;
  }
  .mcp-filter-actions > .el-button :deep(span) {
    min-width: 0;
    line-height: 1.4;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .mcp-list-heading h2, .mcp-form-section-heading, .mcp-tool-title-row { white-space: normal; overflow-wrap: anywhere; flex-wrap: wrap; }
  .mcp-form-grid.two-columns { grid-template-columns: minmax(0, 1fr); }
  .system-pagination { max-width: 100%; overflow-x: auto; flex-wrap: wrap; }
  :deep(.el-table) { max-width: 100%; }
  :deep(.el-checkbox) { height: auto; white-space: normal; }
}
@media (max-width: 700px) {
  .mcp-form-help, .mcp-tools-discovery-note, .mcp-tool-item { overflow-wrap: anywhere; }
  .mcp-tool-item, .mcp-discover-row, .mcp-tool-action { flex-wrap: wrap; }
  .mcp-tool-content { min-width: 0; }
  .mcp-discover-row :deep(.el-button) { white-space: normal; height: auto; }
}
</style>
