<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  CirclePlus,
  Connection,
  DataAnalysis,
  Key,
  Search,
} from '@element-plus/icons-vue';
import AppHeader from '../components/AppHeader.vue';
import McpConfigurationPanel from '../components/McpConfigurationPanel.vue';
import PublishedMcpAppPanel from '../components/PublishedMcpAppPanel.vue';
import SkillManagementPanel from '../components/SkillManagementPanel.vue';

defineOptions({ name: 'SystemManagementPage' });

const systemSections = [
  { key: 'mcp', label: 'MCP服务列表', icon: Connection, path: '/system/mcp' },
  { key: 'published-mcp', label: 'MCP 应用发布', icon: Connection, path: '/system/published-mcp' },
  { key: 'skills', label: 'Skill 管理', icon: Key, path: '/system/skills' },
  { key: 'agent-audit', label: 'Agent 审计', icon: DataAnalysis, path: '/system/agent-audit' },
];

const systemRoutePath = window.location.hash.replace(/^#\//, '').split('?')[0];
const systemRouteTab = systemRoutePath.startsWith('system/')
  ? systemRoutePath.slice('system/'.length)
  : new URLSearchParams(window.location.hash.split('?')[1] || '').get('tab');
const systemTabs = new Set(systemSections.map((item) => item.key));
const activeTab = ref(systemTabs.has(systemRouteTab) ? systemRouteTab : 'mcp');
const users = ref([]);
const roles = ref([]);
const permissions = ref([]);
const agentAuditLogs = ref([]);
const agentAuditTotal = ref(0);
const agentAuditPage = ref(1);
const agentAuditPageSize = ref(10);
const agentAuditKeywordInput = ref('');
const agentAuditStatusInput = ref('all');
const selectedUserId = ref('');
const selectedRoleCode = ref('');
const assignmentRoleCode = ref('');
const selectedPermissionCodes = ref([]);
const loading = ref(false);
const rolePermissionsLoading = ref(false);
const savingPermissions = ref(false);
const assigningRole = ref(false);
const roleDialogVisible = ref(false);
const rolePermissionDialogVisible = ref(false);
const userRoleDialogVisible = ref(false);
const creatingRole = ref(false);
const roleEditDialogVisible = ref(false);
const updatingRole = ref(false);
const deletingRole = ref(false);
const errorMessage = ref('');
const roleForm = ref({ code: '', name: '', description: '' });
const roleEditForm = ref({ code: '', name: '', description: '' });
const roleFormPermissionCodes = ref([]);
const userSearchInput = ref('');
const userStatusInput = ref('all');
const userSearch = ref('');
const userStatusFilter = ref('all');
const roleSearchInput = ref('');
const roleTypeInput = ref('all');
const roleSearch = ref('');
const roleTypeFilter = ref('all');
const userRolesPage = ref(1);
const rolesPage = ref(1);
const userRolesPageSize = ref(10);
const rolesPageSize = ref(10);

const selectedUser = computed(() =>
  users.value.find((item) => String(item.id) === String(selectedUserId.value)),
);
const selectedRole = computed(() =>
  roles.value.find((item) => item.code === selectedRoleCode.value),
);
const enabledRoles = computed(() => roles.value.filter((role) => role.enabled));
const permissionGroups = computed(() => {
  const groups = new Map();
  permissions.value.forEach((permission) => {
    const key = permission.resource || 'other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(permission);
  });
  return [...groups.entries()].map(([resource, items]) => ({ resource, items }));
});
const permissionCount = computed(() => selectedPermissionCodes.value.length);
const enabledPermissions = computed(() => permissions.value.filter((permission) => permission.enabled));
const visibleUsers = computed(() => users.value.filter((user) => !isDemoUser(user)));
const filteredUsers = computed(() => {
  const keyword = userSearch.value.trim().toLowerCase();
  return visibleUsers.value.filter((user) => {
    const matchesStatus =
      userStatusFilter.value === 'all' || user.status === userStatusFilter.value;
    const haystack = `${user.username || ''} ${user.displayName || ''} ${user.email || ''}`.toLowerCase();
    return matchesStatus && (!keyword || haystack.includes(keyword));
  });
});
const filteredRoles = computed(() => {
  const keyword = roleSearch.value.trim().toLowerCase();
  return roles.value.filter((role) => {
    const matchesType =
      roleTypeFilter.value === 'all' ||
      (roleTypeFilter.value === 'system' ? role.isSystem : !role.isSystem);
    const haystack = `${role.name || ''} ${role.code || ''} ${role.description || ''}`.toLowerCase();
    return matchesType && (!keyword || haystack.includes(keyword));
  });
});
const pagedUserRoles = computed(() => {
  const start = (userRolesPage.value - 1) * userRolesPageSize.value;
  return filteredUsers.value.slice(start, start + userRolesPageSize.value);
});
const pagedRoles = computed(() => {
  const start = (rolesPage.value - 1) * rolesPageSize.value;
  return filteredRoles.value.slice(start, start + rolesPageSize.value);
});
function isDemoUser(user) {
  const username = String(user?.username || '').trim().toLowerCase();
  const displayName = String(user?.displayName || '').trim().toLowerCase();
  // 权限中心不展示项目早期演示账号，真实注册用户不受影响。
  return (
    username === '10001' ||
    displayName === '张管理员' ||
    /^(demo|test|guest)([-_].*)?\d*$/i.test(username) ||
    /演示|测试|示例/.test(`${username} ${displayName}`)
  );
}

function displayRoleName(roleCode) {
  return roles.value.find((role) => role.code === roleCode)?.name || roleCode;
}

function canEditRolePermissions(role) {
  // 默认全权限角色和其他系统角色均由后端策略维护，界面只允许配置自定义角色。
  return Boolean(role && !role.isSystem);
}

function queryUserFilters() {
  userSearch.value = userSearchInput.value;
  userStatusFilter.value = userStatusInput.value;
  userRolesPage.value = 1;
}

function resetUserFilters() {
  userSearchInput.value = '';
  userStatusInput.value = 'all';
  queryUserFilters();
}

function queryRoleFilters() {
  roleSearch.value = roleSearchInput.value;
  roleTypeFilter.value = roleTypeInput.value;
  rolesPage.value = 1;
}

function resetRoleFilters() {
  roleSearchInput.value = '';
  roleTypeInput.value = 'all';
  queryRoleFilters();
}

function resourceLabel(resource) {
  return {
    dashboard: '首页大盘',
    document: '文档管理',
    index: '索引与管线',
    graph: '知识图谱',
    chat: '智能问答',
    search: '智能搜索',
    memory: '用户记忆',
    code: '代码库',
    evaluation: '质量评估',
    docs: '说明文档',
    system: '系统管理',
  }[resource] || resource;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = Array.isArray(payload.message)
      ? payload.message[0]
      : payload.message;
    throw new Error(message || '请求失败，请稍后重试');
  }
  return payload;
}

async function loadData() {
  loading.value = true;
  errorMessage.value = '';
  try {
    const [userData, roleData, permissionData] = await Promise.all([
      requestJson('/api/rbac/users'),
      requestJson('/api/rbac/roles'),
      requestJson('/api/rbac/permissions'),
    ]);
    users.value = Array.isArray(userData) ? userData : [];
    roles.value = Array.isArray(roleData) ? roleData : [];
    permissions.value = Array.isArray(permissionData) ? permissionData : [];
    if (
      !visibleUsers.value.some(
        (item) => String(item.id) === String(selectedUserId.value),
      ) &&
      visibleUsers.value.length
    ) {
      selectedUserId.value = String(visibleUsers.value[0].id);
    }
    if (!selectedRoleCode.value && roles.value.length) {
      selectedRoleCode.value = roles.value[0].code;
    }
    await loadRolePermissions();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '权限数据加载失败';
  } finally {
    loading.value = false;
  }
}

async function loadAgentAuditLogs() {
  try {
    const params = new URLSearchParams({
      page: String(agentAuditPage.value),
      pageSize: String(agentAuditPageSize.value),
    });
    if (agentAuditKeywordInput.value.trim())
      params.set('keyword', agentAuditKeywordInput.value.trim());
    if (agentAuditStatusInput.value !== 'all')
      params.set('status', agentAuditStatusInput.value);
    const data = await requestJson(
      `/api/security/agent-audit-logs?${params.toString()}`,
    );
    agentAuditLogs.value = Array.isArray(data.items) ? data.items : [];
    agentAuditTotal.value = Number(data.total || 0);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : 'Agent 审计记录加载失败');
  }
}

function queryAgentAuditFilters() {
  agentAuditPage.value = 1;
  void loadAgentAuditLogs();
}

function resetAgentAuditFilters() {
  agentAuditKeywordInput.value = '';
  agentAuditStatusInput.value = 'all';
  agentAuditPage.value = 1;
  void loadAgentAuditLogs();
}

const linkedService = ref('');
function showLinkedApps(id) {
  switchSection('published-mcp');
  linkedService.value = id;
}
function switchSection(key) {
  linkedService.value = '';
  activeTab.value = key;
  const target = systemSections.find((item) => item.key === key)?.path;
  if (target && window.location.hash !== `#${target}`) window.location.hash = target;
  if (key === 'agent-audit') void loadAgentAuditLogs();
}

onMounted(() => {
  if (activeTab.value === 'agent-audit') void loadAgentAuditLogs();
});

function auditStatusLabel(status) {
  return {
    started: '处理中',
    completed: '已完成',
    blocked: '已拦截',
    failed: '失败',
    aborted: '已中止',
  }[status] || status;
}

function auditStatusType(status) {
  return status === 'completed'
    ? 'success'
    : status === 'started'
      ? 'primary'
      : status === 'aborted'
        ? 'info'
        : 'danger';
}

function formatDateTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).format(date);
}

function formatAuditLatency(value) {
  const milliseconds = Number(value);
  if (value == null || !Number.isFinite(milliseconds)) return '-';
  if (milliseconds < 1000) return `${Math.max(0, Math.round(milliseconds))} ms`;
  if (milliseconds < 60000) return `${(milliseconds / 1000).toFixed(1)} 秒`;
  return `${Math.floor(milliseconds / 60000)} 分 ${((milliseconds % 60000) / 1000).toFixed(1)} 秒`;
}

async function loadRolePermissions() {
  if (!selectedRoleCode.value) {
    selectedPermissionCodes.value = [];
    return;
  }
  rolePermissionsLoading.value = true;
  try {
    const data = await requestJson(
      `/api/rbac/roles/${encodeURIComponent(selectedRoleCode.value)}/permissions`,
    );
    selectedPermissionCodes.value = Array.isArray(data)
      ? data.map((item) => item.code)
      : [];
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '角色权限加载失败');
    selectedPermissionCodes.value = [];
  } finally {
    rolePermissionsLoading.value = false;
  }
}

function selectRole(role) {
  selectedRoleCode.value = role.code;
  void loadRolePermissions();
}

function openUserRoleDialog(user) {
  if (!user) return;
  selectedUserId.value = String(user.id);
  assignmentRoleCode.value = '';
  userRoleDialogVisible.value = true;
}

async function openRolePermissionDialog(role) {
  if (!role) return;
  selectedRoleCode.value = role.code;
  rolePermissionDialogVisible.value = true;
  await loadRolePermissions();
}

async function assignRole() {
  if (!selectedUser.value) return false;
  if (!assignmentRoleCode.value) {
    ElMessage.warning('请先选择要分配的角色');
    return false;
  }
  const hasRole = (selectedUser.value.roles || []).some(
    (role) => role.code === assignmentRoleCode.value && role.scopeType === 'global',
  );
  if (hasRole) {
    ElMessage.info('该用户已拥有此角色');
    return false;
  }
  assigningRole.value = true;
  try {
    await requestJson(`/api/rbac/users/${encodeURIComponent(selectedUser.value.id)}/roles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ roleCode: assignmentRoleCode.value, scopeType: 'global' }),
    });
    await reloadUsersKeepingSelection();
    assignmentRoleCode.value = '';
    ElMessage.success('角色已分配');
    return true;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '角色分配失败');
    return false;
  } finally {
    assigningRole.value = false;
  }
}

async function confirmUserRoleAssignment() {
  const assigned = await assignRole();
  if (assigned) userRoleDialogVisible.value = false;
}

async function revokeRole(role) {
  if (!selectedUser.value) return;
  if (role.code === 'default_user') {
    ElMessage.warning('注册用户的默认全权限角色不能移除');
    return;
  }
  try {
    await requestJson(
      `/api/rbac/users/${encodeURIComponent(selectedUser.value.id)}/roles/${encodeURIComponent(role.code)}?scopeType=global`,
      { method: 'DELETE' },
    );
    await reloadUsersKeepingSelection();
    ElMessage.success(`已移除角色：${role.name || role.code}`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '角色移除失败');
  }
}

async function reloadUsersKeepingSelection() {
  const data = await requestJson('/api/rbac/users');
  users.value = Array.isArray(data) ? data : [];
  if (!visibleUsers.value.some((item) => String(item.id) === String(selectedUserId.value))) {
    selectedUserId.value = visibleUsers.value[0] ? String(visibleUsers.value[0].id) : '';
  }
}

function openRoleDialog() {
  roleForm.value = { code: '', name: '', description: '' };
  roleFormPermissionCodes.value = [];
  roleDialogVisible.value = true;
}

function selectAllRoleFormPermissions() {
  roleFormPermissionCodes.value = enabledPermissions.value.map((permission) => permission.code);
}

async function createRole() {
  const form = roleForm.value;
  if (!/^[a-z][a-z0-9_-]*$/.test(form.code.trim())) {
    ElMessage.warning('角色编码需以小写字母开头，仅支持小写字母、数字、下划线和短横线');
    return;
  }
  if (!form.name.trim()) {
    ElMessage.warning('请输入角色名称');
    return;
  }
  creatingRole.value = true;
  try {
    const role = await requestJson('/api/rbac/roles', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: form.code.trim(),
        name: form.name.trim(),
        description: form.description.trim() || undefined,
      }),
    });
    if (roleFormPermissionCodes.value.length) {
      await requestJson(`/api/rbac/roles/${encodeURIComponent(role.code)}/permissions`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ permissionCodes: roleFormPermissionCodes.value }),
      });
    }
    roles.value = [...roles.value, role];
    selectedRoleCode.value = role.code;
    roleDialogVisible.value = false;
    await loadRolePermissions();
    ElMessage.success('角色及功能权限创建成功');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '角色创建失败');
  } finally {
    creatingRole.value = false;
  }
}

function openEditRole(role) {
  if (!role || role.isSystem) return;
  roleEditForm.value = {
    code: role.code,
    name: role.name || '',
    description: role.description || '',
  };
  roleEditDialogVisible.value = true;
}

async function updateRole() {
  const form = roleEditForm.value;
  if (!form.name.trim()) {
    ElMessage.warning('请输入角色名称');
    return;
  }
  updatingRole.value = true;
  try {
    const updatedRole = await requestJson(
      `/api/rbac/roles/${encodeURIComponent(form.code)}`,
      {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: form.name.trim(),
          description: form.description.trim() || undefined,
        }),
      },
    );
    // 先更新当前内存状态，再重新拉取完整 RBAC 数据，保证角色列表、用户角色标签和权限矩阵同步刷新。
    roles.value = roles.value.map((role) =>
      role.code === form.code ? { ...role, ...updatedRole } : role,
    );
    selectedRoleCode.value = form.code;
    roleEditDialogVisible.value = false;
    await loadData();
    ElMessage.success('角色名称已更新');
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '角色更新失败');
  } finally {
    updatingRole.value = false;
  }
}

async function deleteRole(role) {
  if (!role || role.isSystem) return;
  try {
    await ElMessageBox.confirm(
      `确认删除角色“${role.name || role.code}”吗？删除后将无法恢复，且该角色的功能权限配置会一并移除。`,
      '删除角色',
      {
        type: 'warning',
        confirmButtonText: '确认删除',
        cancelButtonText: '取消',
        confirmButtonClass: 'el-button--danger',
      },
    );
  } catch {
    return;
  }
  deletingRole.value = true;
  try {
    await requestJson(`/api/rbac/roles/${encodeURIComponent(role.code)}`, {
      method: 'DELETE',
    });
    const deletedIndex = roles.value.findIndex((item) => item.code === role.code);
    roles.value = roles.value.filter((item) => item.code !== role.code);
    if (selectedRoleCode.value === role.code) {
      const nextRole = roles.value[deletedIndex] || roles.value[deletedIndex - 1] || roles.value[0];
      selectedRoleCode.value = nextRole?.code || '';
      await loadRolePermissions();
    }
    ElMessage.success(`角色“${role.name || role.code}”已删除`);
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '角色删除失败');
  } finally {
    deletingRole.value = false;
  }
}

async function saveRolePermissions() {
  if (!canEditRolePermissions(selectedRole.value)) return;
  savingPermissions.value = true;
  try {
    await requestJson(
      `/api/rbac/roles/${encodeURIComponent(selectedRole.value.code)}/permissions`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ permissionCodes: selectedPermissionCodes.value }),
      },
    );
    ElMessage.success('角色功能权限已保存');
    await loadData();
    rolePermissionDialogVisible.value = false;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '角色权限保存失败');
  } finally {
    savingPermissions.value = false;
  }
}

function selectAllPermissions() {
  selectedPermissionCodes.value = permissions.value
    .filter((permission) => permission.enabled)
    .map((permission) => permission.code);
}

function clearPermissions() {
  selectedPermissionCodes.value = [];
}

</script>

<template>
  <el-container class="app-shell">
    <AppHeader active="system" />
    <el-main class="system-management-main">
      <div class="system-management-workspace">
        <aside class="system-sidebar">
          <h1>系统管理</h1>
          <button
            v-for="item in systemSections"
            :key="item.key"
            type="button"
            class="system-side-item"
            :class="{ active: activeTab === item.key }"
            @click="switchSection(item.key)"
          >
            <el-icon :size="18"><component :is="item.icon" /></el-icon>
            <span>{{ item.label }}</span>
          </button>
        </aside>

        <main class="system-workspace-main">
          <div class="system-management-shell">
            <el-alert
              v-if="errorMessage"
              class="system-error"
              type="error"
              :closable="false"
              show-icon
              :title="errorMessage"
            />

            <div v-loading="loading" class="system-content-card">
              <template v-if="activeTab === 'user-roles'">
                <section class="system-list-page">
                  <h2 class="system-list-page-title">用户角色</h2>
                  <div class="system-list-page-toolbar">
                    <div class="user-directory-toolbar system-filter-actions">
                      <el-input v-model="userSearchInput" clearable placeholder="搜索用户名、姓名或邮箱" :prefix-icon="Search" @keyup.enter="queryUserFilters" />
                      <el-select v-model="userStatusInput" aria-label="按账号状态筛选">
                        <el-option label="全部状态" value="all" />
                        <el-option label="正常账号" value="active" />
                        <el-option label="已停用" value="disabled" />
                      </el-select>
                      <el-button type="primary" @click="queryUserFilters">查询</el-button>
                      <el-button @click="resetUserFilters">重置</el-button>
                    </div>
                  </div>
                  <el-table :data="pagedUserRoles" class="system-data-table user-roles-table" empty-text="暂无匹配的用户">
                    <el-table-column label="用户" min-width="220">
                      <template #default="{ row }">
                        <div class="registered-user-cell">
                          <span class="system-user-avatar">{{ (row.displayName || row.username || '用').slice(0, 1) }}</span>
                          <span><strong>{{ row.displayName || row.username }}</strong><small>{{ row.email || `@${row.username}` }}</small></span>
                        </div>
                      </template>
                    </el-table-column>
                    <el-table-column prop="username" label="登录账号" min-width="140" />
                    <el-table-column label="账号状态" width="110">
                      <template #default="{ row }"><el-tag :type="row.status === 'active' ? 'success' : 'info'" effect="light">{{ row.status === 'active' ? '正常' : '已停用' }}</el-tag></template>
                    </el-table-column>
                    <el-table-column label="当前角色" min-width="240">
                      <template #default="{ row }">
                        <div v-if="row.roles?.length" class="registered-user-roles">
                          <el-tag v-for="role in row.roles.slice(0, 3)" :key="`${row.id}-${role.code}`" size="small" effect="plain">{{ role.name || displayRoleName(role.code) }}</el-tag>
                          <small v-if="row.roles.length > 3">+{{ row.roles.length - 3 }}</small>
                        </div>
                        <span v-else class="registered-user-empty">待分配</span>
                      </template>
                    </el-table-column>
                    <el-table-column label="操作" width="130">
                      <template #default="{ row }"><el-button type="primary" link @click="openUserRoleDialog(row)">配置角色</el-button></template>
                    </el-table-column>
                  </el-table>
                  <div class="system-pagination">
                    <span>共 {{ filteredUsers.length }} 条</span>
                    <el-pagination v-model:current-page="userRolesPage" v-model:page-size="userRolesPageSize" :page-sizes="[10, 20, 50]" :total="filteredUsers.length" layout="sizes, prev, pager, next, jumper" />
                  </div>
                </section>
              </template>

              <template v-else-if="activeTab === 'roles'">
                <section class="system-list-page">
                  <h2 class="system-list-page-title">角色权限</h2>
                  <div class="system-list-page-toolbar">
                    <div class="system-role-toolbar-actions system-filter-actions">
                      <el-input v-model="roleSearchInput" clearable placeholder="搜索角色名称、编码" :prefix-icon="Search" @keyup.enter="queryRoleFilters" />
                      <el-select v-model="roleTypeInput" aria-label="按角色类型筛选">
                        <el-option label="全部类型" value="all" />
                        <el-option label="系统内置" value="system" />
                        <el-option label="自定义角色" value="custom" />
                      </el-select>
                      <el-button type="primary" @click="queryRoleFilters">查询</el-button>
                      <el-button @click="resetRoleFilters">重置</el-button>
                      <el-button class="system-create-role-button" type="primary" size="small" @click="openRoleDialog"><el-icon><CirclePlus /></el-icon><span>新建角色</span></el-button>
                    </div>
                  </div>
                  <el-table :data="pagedRoles" class="system-data-table" stripe highlight-current-row :row-class-name="({ row }) => row.code === selectedRoleCode ? 'is-selected-row' : ''" @row-click="selectRole">
                    <el-table-column label="角色" min-width="230">
                      <template #default="{ row }"><div class="registered-user-cell"><span class="system-role-symbol"><el-icon><Key /></el-icon></span><span><strong>{{ row.name }}</strong><small>{{ row.code }}</small></span></div></template>
                    </el-table-column>
                    <el-table-column label="角色类型" width="130"><template #default="{ row }"><el-tag :type="row.isSystem ? 'warning' : 'success'" effect="light">{{ row.isSystem ? '系统内置' : '自定义角色' }}</el-tag></template></el-table-column>
                    <el-table-column label="状态" width="100"><template #default="{ row }"><el-tag :type="row.enabled ? 'success' : 'info'" effect="plain">{{ row.enabled ? '启用' : '停用' }}</el-tag></template></el-table-column>
                    <el-table-column label="说明" min-width="260"><template #default="{ row }"><span class="role-description-cell">{{ row.description || '未填写角色说明' }}</span></template></el-table-column>
                    <el-table-column label="操作" width="220">
                      <template #default="{ row }">
                        <el-button type="primary" link @click.stop="openRolePermissionDialog(row)">配置权限</el-button>
                        <el-button v-if="!row.isSystem" type="primary" link @click.stop="openEditRole(row)">编辑</el-button>
                        <el-button v-if="!row.isSystem" type="danger" link :loading="deletingRole" @click.stop="deleteRole(row)">删除</el-button>
                      </template>
                    </el-table-column>
                  </el-table>
                  <div class="system-pagination">
                    <span>共 {{ filteredRoles.length }} 条</span>
                    <el-pagination v-model:current-page="rolesPage" v-model:page-size="rolesPageSize" :page-sizes="[10, 20, 50]" :total="filteredRoles.length" layout="sizes, prev, pager, next, jumper" />
                  </div>
                </section>
              </template>

              <template v-else-if="activeTab === 'agent-audit'">
                <section class="system-list-page">
                  <h2 class="system-list-page-title">Agent 审计</h2>
                  <div class="system-list-page-toolbar">
                    <div class="agent-audit-toolbar system-filter-actions">
                      <el-input v-model="agentAuditKeywordInput" clearable placeholder="搜索问题摘要或用户 ID" :prefix-icon="Search" @keyup.enter="queryAgentAuditFilters" />
                      <el-select v-model="agentAuditStatusInput" aria-label="按审计状态筛选">
                        <el-option label="全部状态" value="all" />
                        <el-option label="处理中" value="started" />
                        <el-option label="已完成" value="completed" />
                        <el-option label="已拦截" value="blocked" />
                        <el-option label="失败" value="failed" />
                        <el-option label="已中止" value="aborted" />
                      </el-select>
                      <el-button type="primary" @click="queryAgentAuditFilters">查询</el-button>
                      <el-button @click="resetAgentAuditFilters">重置</el-button>
                    </div>
                  </div>
                  <el-table :data="agentAuditLogs" class="system-data-table" empty-text="暂无审计记录">
                    <el-table-column prop="queryPreview" label="问题摘要" min-width="250" show-overflow-tooltip />
                    <el-table-column prop="userId" label="用户 ID" min-width="150" show-overflow-tooltip />
                    <el-table-column label="状态" width="100">
                      <template #default="{ row }"><el-tag :type="auditStatusType(row.status)" effect="light">{{ auditStatusLabel(row.status) }}</el-tag></template>
                    </el-table-column>
                    <el-table-column prop="riskLevel" label="风险等级" width="100" />
                    <el-table-column prop="retrievalPlan" label="检索计划" width="130"><template #default="{ row }">{{ row.retrievalPlan || '-' }}</template></el-table-column>
                    <el-table-column prop="toolCallCount" label="Agent 步骤" width="105" />
                    <el-table-column prop="mcpToolCallCount" label="MCP 调用" width="105" />
                    <el-table-column label="MCP 工具" min-width="180" show-overflow-tooltip>
                      <template #default="{ row }">
                        {{ (row.metadata?.mcpCalls || []).map((item) => `${item.tool}${item.status === 'failed' ? '（失败）' : ''}`).join('、') || '-' }}
                      </template>
                    </el-table-column>
                    <el-table-column prop="latencyMs" label="总耗时" width="130"><template #default="{ row }">{{ formatAuditLatency(row.latencyMs) }}</template></el-table-column>
                    <el-table-column label="请求时间（北京时间）" min-width="190"><template #default="{ row }">{{ formatDateTime(row.createdAt) }}</template></el-table-column>
                  </el-table>
                  <div class="system-pagination">
                    <span>共 {{ agentAuditTotal }} 条</span>
                    <el-pagination v-model:current-page="agentAuditPage" v-model:page-size="agentAuditPageSize" :page-sizes="[10, 20, 50]" :total="agentAuditTotal" layout="sizes, prev, pager, next, jumper" @current-change="loadAgentAuditLogs" @size-change="agentAuditPage = 1; loadAgentAuditLogs()" />
                  </div>
                </section>
              </template>

              <template v-else-if="activeTab === 'mcp'">
                <McpConfigurationPanel @view-apps="showLinkedApps" />
              </template>

              <template v-else-if="activeTab === 'published-mcp'">
                <PublishedMcpAppPanel :linked-service="linkedService" />
              </template>

              <template v-else-if="activeTab === 'skills'">
                <SkillManagementPanel />
              </template>

              <template v-else>
                <el-empty description="暂无可用管理模块" />
              </template>
            </div>
          </div>
        </main>
      </div>
    </el-main>

    <el-dialog
      v-model="userRoleDialogVisible"
      class="system-user-role-dialog"
      title="配置用户角色"
      width="min(92vw, 620px)"
      destroy-on-close
    >
      <template v-if="selectedUser">
        <div class="dialog-user-summary">
          <span class="system-user-avatar">{{ (selectedUser.displayName || selectedUser.username || '用').slice(0, 1) }}</span>
          <div><strong>{{ selectedUser.displayName || selectedUser.username }}</strong><small>{{ selectedUser.email || `@${selectedUser.username}` }}</small></div>
          <el-tag :type="selectedUser.status === 'active' ? 'success' : 'info'">{{ selectedUser.status === 'active' ? '账号正常' : '已停用' }}</el-tag>
        </div>
        <div class="dialog-section-title"><strong>已分配角色</strong><span>全局角色将作用于该用户可访问的项目功能</span></div>
        <div v-if="selectedUser.roles?.length" class="system-role-tags dialog-role-tags">
          <el-tag v-for="role in selectedUser.roles" :key="`${role.code}-${role.scopeType}`" :closable="role.code !== 'default_user'" :disable-transitions="true" effect="light" @close="revokeRole(role)">
            {{ role.name || displayRoleName(role.code) }}<small v-if="role.scopeType !== 'global'"> · {{ role.scopeType }}</small>
          </el-tag>
        </div>
        <el-empty v-else description="暂未分配角色" :image-size="56" />
        <div class="system-assign-row dialog-assign-row">
          <el-select v-model="assignmentRoleCode" placeholder="选择要分配的角色" filterable clearable>
            <el-option v-for="role in enabledRoles" :key="role.code" :label="`${role.name}（${role.code}）`" :value="role.code" />
          </el-select>
        </div>
      </template>
      <template #footer>
        <div class="user-role-dialog-footer">
          <el-button type="primary" :loading="assigningRole" @click="confirmUserRoleAssignment">确定</el-button>
          <el-button @click="userRoleDialogVisible = false">关闭</el-button>
        </div>
      </template>
    </el-dialog>

    <el-dialog
      v-model="rolePermissionDialogVisible"
      class="system-role-permission-dialog"
      :title="selectedRole ? `配置权限 · ${selectedRole.name}` : '配置角色权限'"
      width="min(92vw, 720px)"
      destroy-on-close
    >
      <template v-if="selectedRole">
        <div class="dialog-role-summary">
          <div><strong>{{ selectedRole.name }}</strong><small>{{ selectedRole.description || '配置该角色可以访问的项目功能。' }}</small></div>
          <el-tag :type="canEditRolePermissions(selectedRole) ? 'success' : 'warning'">{{ canEditRolePermissions(selectedRole) ? '可配置' : '系统角色' }}</el-tag>
        </div>
        <div v-loading="rolePermissionsLoading" class="permission-matrix dialog-permission-matrix">
          <div class="permission-matrix-toolbar"><span>已选择 <strong>{{ permissionCount }}</strong> / {{ permissions.length }} 项权限</span><div><el-button text size="small" :disabled="!canEditRolePermissions(selectedRole)" @click="selectAllPermissions">全选</el-button><el-button text size="small" :disabled="!canEditRolePermissions(selectedRole)" @click="clearPermissions">清空</el-button></div></div>
          <el-select v-model="selectedPermissionCodes" class="permission-multi-select" multiple filterable collapse-tags collapse-tags-tooltip :disabled="!canEditRolePermissions(selectedRole)" placeholder="请选择该角色可访问的功能权限">
            <el-option-group v-for="group in permissionGroups" :key="group.resource" :label="`${resourceLabel(group.resource)}（${group.items.length}）`">
              <el-option v-for="permission in group.items" :key="permission.code" :label="`${permission.name} · ${permission.code}`" :value="permission.code" :disabled="!permission.enabled" />
            </el-option-group>
          </el-select>
        </div>
        <div v-if="selectedRole.isSystem && !canEditRolePermissions(selectedRole)" class="system-readonly-tip dialog-readonly-tip"><el-icon><Key /></el-icon><span>系统内置角色由平台维护，不能在此修改。</span></div>
      </template>
      <template #footer>
        <el-button @click="rolePermissionDialogVisible = false">取消</el-button>
        <el-button v-if="canEditRolePermissions(selectedRole)" type="primary" :loading="savingPermissions" @click="saveRolePermissions">保存权限配置</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="roleDialogVisible" title="新建自定义角色" width="min(92vw, 520px)">
      <el-form label-position="top" class="role-create-form">
        <el-form-item label="角色编码" required><el-input v-model="roleForm.code" placeholder="例如：content_reviewer" maxlength="80" show-word-limit /></el-form-item>
        <el-form-item label="角色名称" required><el-input v-model="roleForm.name" placeholder="例如：内容审核员" maxlength="100" /></el-form-item>
        <el-form-item label="角色说明"><el-input v-model="roleForm.description" type="textarea" :rows="3" maxlength="500" show-word-limit placeholder="描述该角色的职责范围和适用场景" /></el-form-item>
        <el-form-item label="功能权限"><div class="permission-select-form-row"><el-select v-model="roleFormPermissionCodes" multiple filterable collapse-tags collapse-tags-tooltip placeholder="选择角色权限"><el-option-group v-for="group in permissionGroups" :key="group.resource" :label="`${resourceLabel(group.resource)}（${group.items.length}）`"><el-option v-for="permission in group.items" :key="permission.code" :label="`${permission.name} · ${permission.code}`" :value="permission.code" :disabled="!permission.enabled" /></el-option-group></el-select><el-button text type="primary" @click="selectAllRoleFormPermissions">全选</el-button></div></el-form-item>
      </el-form>
      <template #footer><el-button @click="roleDialogVisible = false">取消</el-button><el-button class="system-create-role-submit" type="primary" :loading="creatingRole" @click="createRole">创建角色</el-button></template>
    </el-dialog>

    <el-dialog v-model="roleEditDialogVisible" title="编辑角色名称" width="min(92vw, 520px)">
      <el-form label-position="top" class="role-create-form">
        <el-form-item label="角色编码"><el-input v-model="roleEditForm.code" disabled /></el-form-item>
        <el-form-item label="角色名称" required><el-input v-model="roleEditForm.name" placeholder="例如：内容审核员" maxlength="100" /></el-form-item>
        <el-form-item label="角色说明"><el-input v-model="roleEditForm.description" type="textarea" :rows="3" maxlength="500" show-word-limit placeholder="描述该角色的职责范围和适用场景" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="roleEditDialogVisible = false">取消</el-button><el-button type="primary" :loading="updatingRole" @click="updateRole">保存修改</el-button></template>
    </el-dialog>
  </el-container>
</template>
