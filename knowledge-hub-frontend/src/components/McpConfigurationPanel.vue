<script setup>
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
const errorMessage = ref("");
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
  agentAllowedToolsText: "",
  agentToolPoliciesText: "",
});

const form = ref(emptyForm());
const dialogTitle = computed(() =>
  mode.value === "create" ? "添加 MCP 服务" : "编辑 MCP 服务",
);
const isEditing = computed(() => mode.value === "edit");
const availableFormTools = computed(() => {
  const tools = new Map(
    formDiscoveredTools.value.map((tool) => [tool.name, tool]),
  );
  for (const name of [
    ...splitLines(form.value.allowedToolsText),
    ...splitLines(form.value.blockedToolsText),
    ...splitLines(form.value.agentAllowedToolsText),
  ]) {
    if (!tools.has(name))
      tools.set(name, {
        name,
        description: "已保存的工具；可重新发现以更新工具目录",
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
      const message = Array.isArray(payload.message)
        ? payload.message[0]
        : payload.message;
      throw new Error(message || "请求失败，请稍后重试");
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
  errorMessage.value = "";
  try {
    const data = await requestJson("/api/mcp/services", { cache: "no-store" });
    services.value = Array.isArray(data) ? data : [];
    if (
      currentPage.value >
      Math.max(1, Math.ceil(filteredServices.value.length / pageSize.value))
    )
      currentPage.value = 1;
  } catch (error) {
    errorMessage.value =
      error instanceof Error ? error.message : "MCP 服务加载失败";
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
    agentAllowedToolsText: joinLines(service.agentAllowedTools),
    agentToolPoliciesText: Object.keys(service.agentToolPolicies || {}).length
      ? JSON.stringify(service.agentToolPolicies, null, 2)
      : "",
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
        `已保留现有工具配置，自动发现失败：${error instanceof Error ? error.message : "请重试"}`,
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
  const tools = splitLines(form.value.allowedToolsText);
  const agentTools = splitLines(form.value.agentAllowedToolsText).filter((name) =>
    tools.includes(name),
  );
  const agentToolPolicies = Object.fromEntries(
    agentTools.map((name) => [name, { riskLevel: "read_only" }]),
  );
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
    agentAllowedTools: agentTools,
    agentToolPolicies,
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
    ElMessage.warning("请先填写 MCP 服务的 Endpoint，才能发现工具");
    return;
  }
  if (form.value.transport === "stdio" && !form.value.command.trim()) {
    ElMessage.warning("请先填写 stdio 服务的启动命令，才能发现工具");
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
    // 新发现的工具默认加入服务白名单和 AI 问答工具池；阻止列表仍然优先。
    form.value.allowedToolsText = [...names]
      .filter((name) => !splitLines(form.value.blockedToolsText).includes(name))
      .join("\n");
    form.value.blockedToolsText = splitLines(form.value.blockedToolsText)
      .filter((name) => names.has(name))
      .join("\n");
    form.value.agentAllowedToolsText = form.value.allowedToolsText;
    ensureAgentPolicies(splitLines(form.value.allowedToolsText));
    ElMessage.success(`已发现 ${formDiscoveredTools.value.length} 个 MCP 工具`);
  } catch (error) {
    if (revision === discoveryRevision && dialogVisible.value) {
      ElMessage.error(
        error instanceof Error ? error.message : "MCP 工具发现失败",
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
  if (target === "agentAllowedToolsText") {
    const allowed = new Set(selectedToolNames(form.value.allowedToolsText));
    for (const value of selectedValues(values)) allowed.add(value);
    form.value.allowedToolsText = [...allowed].join("\n");
  }
  if (target === "allowedToolsText") {
    const allowed = new Set(selectedValues(values));
    const agentTools = selectedToolNames(
      form.value.agentAllowedToolsText,
    ).filter((name) => allowed.has(name));
    form.value.agentAllowedToolsText = agentTools.join("\n");
    ensureAgentPolicies(agentTools);
  }
}

function ensureAgentPolicies(names) {
  let policies = {};
  try {
    policies = form.value.agentToolPoliciesText.trim()
      ? JSON.parse(form.value.agentToolPoliciesText)
      : {};
  } catch {
    policies = {};
  }
  const next = {};
  for (const name of selectedValues(names)) {
    next[name] = { ...(policies[name] || {}), riskLevel: "read_only" };
  }
  form.value.agentToolPoliciesText = Object.keys(next).length
    ? JSON.stringify(next, null, 2)
    : "";
}

function validateForm() {
  if (!form.value.name.trim() || !form.value.slug.trim()) {
    ElMessage.warning("请填写服务名称和唯一标识");
    return false;
  }
  if (
    form.value.transport === "streamable_http" &&
    !form.value.endpoint.trim()
  ) {
    ElMessage.warning("Streamable HTTP 服务必须填写 Endpoint");
    return false;
  }
  if (form.value.transport === "stdio" && !form.value.command.trim()) {
    ElMessage.warning("stdio 服务必须填写启动命令");
    return false;
  }
  if (form.value.agentToolPoliciesText.trim()) {
    try {
      const policies = JSON.parse(form.value.agentToolPoliciesText);
      if (!policies || Array.isArray(policies) || typeof policies !== "object")
        throw new Error();
      for (const policy of Object.values(policies)) {
        if (
          !policy ||
          typeof policy !== "object" ||
          policy.riskLevel !== "read_only"
        ) {
          ElMessage.warning("AI 工具策略只允许 riskLevel 为 read_only");
          return false;
        }
      }
    } catch {
      ElMessage.warning("AI 工具策略必须是有效 JSON 对象");
      return false;
    }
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
        `${id ? "MCP 服务配置已更新" : "MCP 服务已添加"}，已同步 ${syncResult.toolCount || 0} 个工具能力`,
      );
    } catch (syncError) {
      ElMessage.warning(
        `${id ? "MCP 服务配置已更新" : "MCP 服务已添加"}，但工具目录同步失败：${syncError instanceof Error ? syncError.message : "请稍后重试"}`,
      );
    }
    dialogVisible.value = false;
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : "MCP 服务保存失败",
    );
  } finally {
    saving.value = false;
  }
}

async function removeService(service) {
  try {
    await ElMessageBox.confirm(
      `确定删除“${service.name}”吗？删除后将同时移除该服务的连接配置。`,
      "删除 MCP 服务",
      {
        type: "warning",
        confirmButtonText: "确认删除",
        cancelButtonText: "取消",
      },
    );
    await requestJson(`/api/mcp/services/${encodeURIComponent(service.id)}`, {
      method: "DELETE",
    });
    ElMessage.success("MCP 服务已删除");
    await loadServices();
  } catch (error) {
    if (error === "cancel" || error === "close") return;
    ElMessage.error(
      error instanceof Error ? error.message : "MCP 服务删除失败",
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
      `MCP 协议测试成功（发现 ${result.toolCount ?? 0} 个工具，耗时 ${result.durationMs ?? "-"} ms）`,
    );
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : "MCP 服务测试失败",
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
      `MCP Client 已建立连接，已同步 ${syncResult.toolCount || 0} 个工具能力`,
    );
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : "MCP Client 连接失败",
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
    ElMessage.success("MCP Client 连接已关闭");
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : "关闭 MCP 连接失败",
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
      error instanceof Error ? error.message : "MCP 工具发现失败",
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
    ElMessage.success(`已同步 ${result.toolCount || 0} 个工具能力目录`);
    await loadServices();
  } catch (error) {
    ElMessage.error(
      error instanceof Error ? error.message : "工具能力同步失败",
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
  if (!schema || typeof schema !== "object") return "该工具没有声明输入参数。";
  try {
    return JSON.stringify(schema, null, 2);
  } catch {
    return "参数 Schema 无法展示。";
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
      ready: "已连接",
      connecting: "连接中",
      error: "异常",
      disabled: "已停用",
    }[status] ||
    status ||
    "未知"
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
      <h2>MCP 服务</h2>
    </div>
    <div class="system-list-page-toolbar mcp-list-toolbar">
      <div
        class="system-role-toolbar-actions system-filter-actions mcp-filter-actions"
      >
        <el-input
          v-model="searchInput"
          clearable
          placeholder="搜索服务名称、标识或地址"
          @keyup.enter="queryServices"
        />
        <el-select v-model="transportInput" aria-label="按传输协议筛选">
          <el-option label="全部协议" value="all" />
          <el-option label="Streamable HTTP" value="streamable_http" />
          <el-option label="stdio" value="stdio" />
        </el-select>
        <el-select v-model="statusInput" aria-label="按连接状态筛选">
          <el-option label="全部状态" value="all" />
          <el-option label="已连接" value="ready" />
          <el-option label="连接中" value="connecting" />
          <el-option label="异常" value="error" />
          <el-option label="已停用" value="disabled" />
        </el-select>
        <el-select v-model="enabledInput" aria-label="按启用状态筛选">
          <el-option label="全部开关" value="all" />
          <el-option label="已启用" value="enabled" />
          <el-option label="已停用" value="disabled" />
        </el-select>
        <el-button type="primary" @click="queryServices">查询</el-button>
        <el-button @click="resetServiceFilters">重置</el-button>
        <el-button
          class="system-create-role-button"
          type="primary"
          size="small"
          @click="openCreate"
          ><el-icon><CirclePlus /></el-icon><span>添加服务</span></el-button
        >
      </div>
    </div>

    <div v-loading="loading" class="mcp-table-wrapper">
      <el-table
        :data="pagedServices"
        class="system-data-table mcp-data-table"
        empty-text="暂无匹配的 MCP 服务"
      >
        <el-table-column label="服务" min-width="220">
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
        <el-table-column label="协议" width="145"
          ><template #default="{ row }"
            ><el-tag size="small" effect="plain">{{
              transportLabel(row.transport)
            }}</el-tag></template
          ></el-table-column
        >
        <el-table-column label="连接状态" width="110"
          ><template #default="{ row }"
            ><el-tag :type="statusType(row.status)" effect="light">{{
              statusLabel(row.status)
            }}</el-tag></template
          ></el-table-column
        >
        <el-table-column label="服务地址" min-width="240" show-overflow-tooltip
          ><template #default="{ row }">{{
            row.transport === "streamable_http"
              ? row.endpoint || "-"
              : row.command || "-"
          }}</template></el-table-column
        >
        <el-table-column label="运行策略" width="180"
          ><template #default="{ row }"
            ><span class="mcp-policy-cell"
              >{{ row.enabled ? "已启用" : "已停用" }} · {{ row.trusted ? "已信任" : "未信任" }} · {{ row.agentEnabled ? "AI 已启用" : "AI 已关闭" }}<br />{{
                row.agentAllowedTools?.length ||
                row.allowedTools?.length ||
                "全部"
              }}
              个工具可供 AI</span
            ></template
          ></el-table-column
        >
        <el-table-column label="操作" min-width="290">
          <template #default="{ row }">
            <div class="mcp-table-actions">
              <el-button type="primary" link @click="openEdit(row)"
                ><el-icon><Edit /></el-icon>编辑</el-button
              >
              <el-button
                type="primary"
                link
                :loading="testLoadingId === row.id"
                @click="testService(row)"
                ><el-icon><VideoPlay /></el-icon>测试</el-button
              >
              <el-button
                v-if="row.status !== 'ready'"
                type="primary"
                link
                :loading="connectLoadingId === row.id"
                :disabled="row.status === 'connecting'"
                @click="connectService(row)"
                ><el-icon><Link /></el-icon>{{ row.status === 'connecting' ? '连接中' : '连接' }}</el-button
              >
              <el-button
                type="primary"
                link
                :loading="syncLoadingId === row.id"
                @click="syncServiceTools(row)"
                ><el-icon><RefreshRight /></el-icon>同步工具</el-button
              >
              <el-button type="primary" link @click="showTools(row)"
                ><el-icon><Tools /></el-icon>工具</el-button
              >
              <el-button
                v-if="row.status === 'ready'"
                type="primary"
                link
                :loading="connectLoadingId === row.id"
                @click="closeService(row)"
                >断开</el-button
              >
              <el-button type="danger" link @click="removeService(row)"
                ><el-icon><Delete /></el-icon>删除</el-button
              >
            </div>
          </template>
        </el-table-column>
      </el-table>
      <div class="system-pagination mcp-pagination">
        <span>共 {{ filteredServices.length }} 条</span>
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
          <strong>基础信息</strong><span>用于识别和管理外部 MCP 服务</span>
        </div>
        <div class="mcp-form-grid two-columns">
          <el-form-item label="服务名称" required
            ><el-input
              v-model="form.name"
              maxlength="120"
              placeholder="例如：团队工具服务"
          /></el-form-item>
          <el-form-item label="唯一标识" required
            ><el-input
              v-model="form.slug"
              maxlength="80"
              placeholder="例如：team-tools"
              :disabled="isEditing"
          /></el-form-item>
        </div>
        <el-form-item label="服务说明"
          ><el-input
            v-model="form.description"
            type="textarea"
            :rows="2"
            maxlength="500"
            show-word-limit
            placeholder="描述服务用途和适用场景"
        /></el-form-item>

        <div class="mcp-form-section-heading">
          <strong>连接方式</strong><span>根据服务部署方式填写对应参数</span>
        </div>
        <div class="mcp-form-grid two-columns">
          <el-form-item label="传输协议" required
            ><el-select v-model="form.transport" class="mcp-full-width"
              ><el-option
                label="Streamable HTTP"
                value="streamable_http" /><el-option
                label="stdio（本机进程）"
                value="stdio" /></el-select
          ></el-form-item>
          <el-form-item label="认证方式"
            ><el-select v-model="form.authType" class="mcp-full-width"
              ><el-option label="无需认证" value="none" /><el-option
                label="API Key"
                value="api_key" /><el-option
                label="Bearer Token"
                value="bearer" /></el-select
          ></el-form-item>
        </div>
        <el-form-item v-if="form.transport === 'streamable_http'" required>
          <template #label>Endpoint（MCP 服务地址）</template>
          <el-input
            v-model="form.endpoint"
            placeholder="https://mcp.example.com/mcp 或 http://localhost:3000/mcp"
          >
            <template #append
              ><el-button :loading="formToolsLoading" @click="discoverFormTools"
                >发现工具</el-button
              ></template
            >
          </el-input>
          <div class="mcp-form-help">
            Endpoint 是 MCP 服务对外提供
            <strong>Streamable HTTP</strong> 协议的完整
            URL，不是网站首页、OpenAPI 地址或普通业务 API。请向 MCP
            服务提供方获取，通常以 <code>/mcp</code> 结尾；例如
            <code>https://mcp.example.com/mcp</code
            >。点击“发现工具”会用当前地址和认证密钥临时连接，不会保存表单。
          </div>
        </el-form-item>
        <template v-else>
          <div class="mcp-form-grid two-columns">
            <el-form-item label="启动命令" required
              ><el-input v-model="form.command" placeholder="例如：npx"
            /></el-form-item>
            <el-form-item label="工作目录"
              ><el-input
                v-model="form.cwd"
                placeholder="可选，例如：/opt/mcp-server"
            /></el-form-item>
          </div>
          <el-form-item label="命令参数"
            ><el-input
              v-model="form.argsText"
              type="textarea"
              :rows="3"
              placeholder="每行一个参数，例如：&#10;-y&#10;@acme/mcp-server"
            />
            <div class="mcp-form-help">
              stdio
              服务由后端启动本机进程。只应使用已审查的内部命令；填写完成后点击下方“发现工具”。
            </div></el-form-item
          >
        </template>
        <el-form-item
          :label="form.authType === 'none' ? '服务密钥（可选）' : '认证密钥'"
        >
          <el-input
            v-model="form.secret"
            type="password"
            show-password
            autocomplete="new-password"
            :placeholder="
              isEditing && selectedService?.secretConfigured
                ? '已配置密钥，留空表示保持不变'
                : '仅保存密文，不会回显'
            "
          />
        </el-form-item>
        <div v-if="form.transport === 'stdio'" class="mcp-discover-row">
          <el-button
            type="primary"
            plain
            :loading="formToolsLoading"
            @click="discoverFormTools"
            >连接并发现 MCP 工具</el-button
          ><span>发现仅使用当前表单中的连接参数，不会创建或修改服务。</span>
        </div>

        <div class="mcp-form-section-heading">
          <strong>运行策略</strong><span>配置调用限制和工具访问范围</span>
        </div>
        <div class="mcp-form-grid two-columns">
          <el-form-item label="请求超时（毫秒）"
            ><el-input-number
              v-model="form.timeoutMs"
              :min="1000"
              :max="120000"
              :step="1000"
              class="mcp-full-width"
          /></el-form-item>
          <el-form-item label="最大并发调用"
            ><el-input-number
              v-model="form.maxConcurrency"
              :min="1"
              :max="32"
              class="mcp-full-width"
          /></el-form-item>
        </div>
        <div class="mcp-form-help">
          MCP 服务保存后默认启用并信任，允许 AI 自动调用已加入白名单的只读工具。
        </div>
        <div class="mcp-tools-discovery-note">
          <strong>如何获取工具？</strong>
          编辑已启用的服务时会自动读取工具目录，并保留已保存的选项；新增服务或修改连接参数后，请点击“发现工具”。系统通过
          MCP 的
          <code>tools/list</code>
          获取工具名，避免手工输入错误。服务已保存后，也可以在列表点击“工具”重新查看目录。
        </div>
        <div class="mcp-form-grid two-columns mcp-tools-policy-grid">
          <el-form-item label="允许的工具（服务白名单）">
            <el-select
              class="mcp-full-width"
              multiple
              filterable
              clearable
              :model-value="selectedToolNames(form.allowedToolsText)"
              placeholder="先发现工具，再选择允许调用的工具"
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
                  tool.description || "无工具说明"
                }}</small></el-option
              >
            </el-select>
            <div class="mcp-form-help">
              仅选择业务允许调用的工具。留空表示服务级不限制；生产环境建议始终使用明确白名单。
            </div>
          </el-form-item>
          <el-form-item label="阻止的工具（服务黑名单）">
            <el-select
              class="mcp-full-width"
              multiple
              filterable
              clearable
              :model-value="selectedToolNames(form.blockedToolsText)"
              placeholder="先发现工具，再选择禁止调用的工具"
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
                  tool.description || "无工具说明"
                }}</small></el-option
              >
            </el-select>
            <div class="mcp-form-help">
              黑名单优先于白名单；将写入、删除、发送消息等工具加入这里。
            </div>
          </el-form-item>
        </div>
      </el-form>
      <template #footer
        ><el-button @click="dialogVisible = false">取消</el-button
        ><el-button type="primary" :loading="saving" @click="saveService"
          >保存配置</el-button
        ></template
      >
    </el-dialog>

    <el-dialog
      v-model="toolsVisible"
      :title="
        selectedService ? `工具目录 · ${selectedService.name}` : '工具目录'
      "
      width="min(92vw, 680px)"
      class="mcp-tools-dialog"
    >
      <div v-loading="toolsLoading" class="mcp-tools-list">
        <div v-if="!toolsLoading && selectedTools.length" class="mcp-tools-overview">
          <span class="mcp-tools-overview-icon"><el-icon><Tools /></el-icon></span>
          <span>
            <strong>{{ selectedTools.length }} 个可用工具</strong>
            <small>查看工具能力说明及调用参数结构</small>
          </span>
        </div>
        <el-empty
          v-if="!toolsLoading && !selectedTools.length"
          description="未发现可用工具"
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
              >可用</el-tag>
            </div>
            <p>{{ tool.description || "该工具未提供说明" }}</p>
            <el-tag
              v-if="toolCatalogByName[tool.name]?.schemaValid === false"
              type="danger"
              size="small"
              effect="light"
            >Schema 无效：{{ (toolCatalogByName[tool.name].schemaErrors || []).join("；") }}</el-tag>
            <el-tag
              v-else-if="toolCatalogByName[tool.name]?.active === false"
              type="info"
              size="small"
              effect="plain"
            >已失效</el-tag>
            <div
              v-if="toolCatalogByName[tool.name]?.capabilityText"
              class="mcp-tool-capability"
              ><span>AI 能力索引</span><p>{{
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
            >查看参数</el-button>
            <el-tag v-else size="small" effect="plain">无参数</el-tag>
          </div>
        </div>
      </div>
      <template #footer
        ><el-button @click="toolsVisible = false">关闭</el-button></template
      >
    </el-dialog>

    <el-dialog
      v-model="toolSchemaVisible"
      :title="selectedTool ? `工具参数 · ${selectedTool.name}` : '工具参数'"
      width="min(92vw, 680px)"
      class="mcp-tool-schema-dialog"
    >
      <div v-if="selectedTool" class="mcp-tool-schema-content">
        <p class="mcp-tool-schema-description">
          {{ selectedTool.description || "该工具未提供说明" }}
        </p>
        <pre class="mcp-tool-schema-pre">{{
          formatToolSchema(selectedTool.inputSchema)
        }}</pre>
      </div>
      <template #footer
        ><el-button @click="toolSchemaVisible = false"
          >关闭</el-button
        ></template
      >
    </el-dialog>
  </section>
</template>
