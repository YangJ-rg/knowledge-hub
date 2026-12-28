<script setup>
import { apiErrorMessage } from '../lib/apiError';
import { t, formatNumber } from '../i18n';
import { computed, ref } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import {
  CirclePlus,
  Connection,
  DataAnalysis,
  Key,
  Search,
} from '@element-plus/icons-vue';
import AgentLogMonitor from '../components/AgentLogMonitor.vue';
import AppHeader from '../components/AppHeader.vue';
import McpConfigurationPanel from '../components/McpConfigurationPanel.vue';
import PublishedMcpAppPanel from '../components/PublishedMcpAppPanel.vue';
import SkillManagementPanel from '../components/SkillManagementPanel.vue';

defineOptions({ name: 'SystemManagementPage' });

const systemSections = computed(() => [
  { key: 'mcp', label: t('admin.rbac.mcp'), icon: Connection, path: '/system/mcp' },
  { key: 'published-mcp', label: t('admin.app.title'), icon: Connection, path: '/system/published-mcp' },
  { key: 'skills', label: t('admin.skill.title'), icon: Key, path: '/system/skills' },
  { key: 'agent-audit', label: t('admin.rbac.agent'), icon: DataAnalysis, path: '/system/agent-audit' },
]);

const systemRoutePath = window.location.hash.replace(/^#\//, '').split('?')[0];
const systemRouteTab = systemRoutePath.startsWith('system/')
  ? systemRoutePath.slice('system/'.length)
  : new URLSearchParams(window.location.hash.split('?')[1] || '').get('tab');
const systemTabs = new Set(systemSections.value.map((item) => item.key));
const activeTab = ref(systemTabs.has(systemRouteTab) ? systemRouteTab : 'mcp');
const users = ref([]);
const roles = ref([]);
const permissions = ref([]);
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
const loadError = ref(null);
const errorMessage = computed(() => loadError.value == null ? '' : loadError.value.message || t('admin.rbac.loadFailed'));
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
    dashboard: t('admin.rbac.dashboard'),
    document: t('admin.rbac.documents'),
    index: t('admin.rbac.index'),
    graph: t('admin.graph'),
    chat: t('admin.rbac.chat'),
    search: t('admin.rbac.search'),
    memory: t('admin.rbac.memory'),
    code: t('admin.rbac.code'),
    evaluation: t('admin.quality'),
    docs: t('admin.rbac.docs'),
    system: t('admin.system'),
  }[resource] || resource;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = payload?.message;
    const error = new Error();
    Object.defineProperty(error, 'message', {
      get: () => apiErrorMessage(message, t('admin.retryLater')),
    });
    throw error;
  }
  return payload;
}

async function loadData() {
  loading.value = true;
  loadError.value = null;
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
    loadError.value = error instanceof Error ? error : {};
  } finally {
    loading.value = false;
  }
}

const linkedService = ref('');
function showLinkedApps(id) {
  switchSection('published-mcp');
  linkedService.value = id;
}
function switchSection(key) {
  linkedService.value = '';
  activeTab.value = key;
  const target = systemSections.value.find((item) => item.key === key)?.path;
  if (target && window.location.hash !== `#${target}`) window.location.hash = target;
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
    ElMessage.error(error instanceof Error ? error.message : t('admin.rbac.permissionsFailed'));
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
    ElMessage.warning(t('admin.rbac.selectRole'));
    return false;
  }
  const hasRole = (selectedUser.value.roles || []).some(
    (role) => role.code === assignmentRoleCode.value && role.scopeType === 'global',
  );
  if (hasRole) {
    ElMessage.info(t('admin.rbac.alreadyAssigned'));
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
    ElMessage.success(t('admin.rbac.assigned'));
    return true;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('admin.rbac.assignFailed'));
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
    ElMessage.warning(t('admin.rbac.defaultRole'));
    return;
  }
  try {
    await requestJson(
      `/api/rbac/users/${encodeURIComponent(selectedUser.value.id)}/roles/${encodeURIComponent(role.code)}?scopeType=global`,
      { method: 'DELETE' },
    );
    await reloadUsersKeepingSelection();
    ElMessage.success(t('admin.rbac.removed', { name: role.name || role.code }));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('admin.rbac.removeFailed'));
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
    ElMessage.warning(t('admin.rbac.codeError'));
    return;
  }
  if (!form.name.trim()) {
    ElMessage.warning(t('admin.rbac.nameRequired'));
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
    ElMessage.success(t('admin.rbac.created'));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('admin.rbac.createFailed'));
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
    ElMessage.warning(t('admin.rbac.nameRequired'));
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
    ElMessage.success(t('admin.rbac.updated'));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('admin.rbac.updateFailed'));
  } finally {
    updatingRole.value = false;
  }
}

async function deleteRole(role) {
  if (!role || role.isSystem) return;
  try {
    await ElMessageBox.confirm(
      t('admin.rbac.deletePrompt', { name: role.name || role.code }),
      t('admin.rbac.deleteTitle'),
      {
        type: 'warning',
        confirmButtonText: t('admin.confirmDelete'),
        cancelButtonText: t('admin.cancel'),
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
    ElMessage.success(t('admin.rbac.deleted', { name: role.name || role.code }));
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('admin.rbac.deleteFailed'));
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
    ElMessage.success(t('admin.rbac.saved'));
    await loadData();
    rolePermissionDialogVisible.value = false;
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : t('admin.rbac.saveFailed'));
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
          <h1>{{ t('admin.system') }}</h1>
          <button
            v-for="item in systemSections"
            :key="item.key"
            type="button"
            class="system-side-item"
            :aria-label="item.label"
            :aria-current="activeTab === item.key ? 'page' : undefined"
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
                  <h2 class="system-list-page-title">{{ t('admin.rbac.userRoles') }}</h2>
                  <div class="system-list-page-toolbar">
                    <div class="user-directory-toolbar system-filter-actions">
                      <el-input v-model="userSearchInput" clearable :placeholder="t('admin.rbac.userSearch')" :prefix-icon="Search" @keyup.enter="queryUserFilters" />
                      <el-select v-model="userStatusInput" :aria-label="t('admin.rbac.statusFilter')">
                        <el-option :label="t('admin.allStatuses')" value="all" />
                        <el-option :label="t('admin.rbac.activeAccount')" value="active" />
                        <el-option :label="t('admin.disabled')" value="disabled" />
                      </el-select>
                      <el-button type="primary" @click="queryUserFilters">{{ t('admin.search') }}</el-button>
                      <el-button @click="resetUserFilters">{{ t('admin.reset') }}</el-button>
                    </div>
                  </div>
                  <el-table :data="pagedUserRoles" class="system-data-table user-roles-table" :empty-text="t('admin.rbac.noUsers')">
                    <el-table-column :label="t('admin.user')" min-width="220">
                      <template #default="{ row }">
                        <div class="registered-user-cell">
                          <span class="system-user-avatar">{{ (row.displayName || row.username || t('admin.rbac.userFallback')).slice(0, 1) }}</span>
                          <span><strong>{{ row.displayName || row.username }}</strong><small>{{ row.email || `@${row.username}` }}</small></span>
                        </div>
                      </template>
                    </el-table-column>
                    <el-table-column prop="username" :label="t('admin.rbac.username')" min-width="140" />
                    <el-table-column :label="t('admin.rbac.status')" width="110">
                      <template #default="{ row }"><el-tag :type="row.status === 'active' ? 'success' : 'info'" effect="light">{{ row.status === 'active' ? t('admin.rbac.active') : t('admin.disabled') }}</el-tag></template>
                    </el-table-column>
                    <el-table-column :label="t('admin.rbac.currentRoles')" min-width="240">
                      <template #default="{ row }">
                        <div v-if="row.roles?.length" class="registered-user-roles">
                          <el-tag v-for="role in row.roles.slice(0, 3)" :key="`${row.id}-${role.code}`" size="small" effect="plain">{{ role.name || displayRoleName(role.code) }}</el-tag>
                          <small v-if="row.roles.length > 3">+{{ formatNumber(row.roles.length - 3) }}</small>
                        </div>
                        <span v-else class="registered-user-empty">{{ t('admin.rbac.unassigned') }}</span>
                      </template>
                    </el-table-column>
                    <el-table-column :label="t('admin.actions')" width="130">
                      <template #default="{ row }"><el-button type="primary" link @click="openUserRoleDialog(row)">{{ t('admin.rbac.configure') }}</el-button></template>
                    </el-table-column>
                  </el-table>
                  <div class="system-pagination">
                    <span>{{ t('admin.total', { count: formatNumber(filteredUsers.length) }) }}</span>
                    <el-pagination v-model:current-page="userRolesPage" v-model:page-size="userRolesPageSize" :page-sizes="[10, 20, 50]" :total="filteredUsers.length" layout="sizes, prev, pager, next, jumper" />
                  </div>
                </section>
              </template>

              <template v-else-if="activeTab === 'roles'">
                <section class="system-list-page">
                  <h2 class="system-list-page-title">{{ t('admin.rbac.permissions') }}</h2>
                  <div class="system-list-page-toolbar">
                    <div class="system-role-toolbar-actions system-filter-actions">
                      <el-input v-model="roleSearchInput" clearable :placeholder="t('admin.rbac.roleSearch')" :prefix-icon="Search" @keyup.enter="queryRoleFilters" />
                      <el-select v-model="roleTypeInput" :aria-label="t('admin.rbac.typeFilter')">
                        <el-option :label="t('admin.rbac.allTypes')" value="all" />
                        <el-option :label="t('admin.rbac.builtIn')" value="system" />
                        <el-option :label="t('admin.rbac.custom')" value="custom" />
                      </el-select>
                      <el-button type="primary" @click="queryRoleFilters">{{ t('admin.search') }}</el-button>
                      <el-button @click="resetRoleFilters">{{ t('admin.reset') }}</el-button>
                      <el-button class="system-create-role-button" type="primary" size="small" @click="openRoleDialog"><el-icon><CirclePlus /></el-icon><span>{{ t('admin.rbac.newRole') }}</span></el-button>
                    </div>
                  </div>
                  <el-table :data="pagedRoles" class="system-data-table" stripe highlight-current-row :row-class-name="({ row }) => row.code === selectedRoleCode ? 'is-selected-row' : ''" @row-click="selectRole">
                    <el-table-column :label="t('admin.rbac.role')" min-width="230">
                      <template #default="{ row }"><div class="registered-user-cell"><span class="system-role-symbol"><el-icon><Key /></el-icon></span><span><strong>{{ row.name }}</strong><small>{{ row.code }}</small></span></div></template>
                    </el-table-column>
                    <el-table-column :label="t('admin.rbac.type')" width="130"><template #default="{ row }"><el-tag :type="row.isSystem ? 'warning' : 'success'" effect="light">{{ row.isSystem ? t('admin.rbac.builtIn') : t('admin.rbac.custom') }}</el-tag></template></el-table-column>
                    <el-table-column :label="t('admin.status')" width="100"><template #default="{ row }"><el-tag :type="row.enabled ? 'success' : 'info'" effect="plain">{{ row.enabled ? t('admin.eval.active') : t('admin.eval.disable') }}</el-tag></template></el-table-column>
                    <el-table-column :label="t('admin.rbac.description')" min-width="260"><template #default="{ row }"><span class="role-description-cell">{{ row.description || t('admin.rbac.emptyDescription') }}</span></template></el-table-column>
                    <el-table-column :label="t('admin.actions')" min-width="275">
                      <template #default="{ row }">
                        <el-button type="primary" link @click.stop="openRolePermissionDialog(row)">{{ t('admin.rbac.configurePermissions') }}</el-button>
                        <el-button v-if="!row.isSystem" type="primary" link @click.stop="openEditRole(row)">{{ t('admin.edit') }}</el-button>
                        <el-button v-if="!row.isSystem" type="danger" link :loading="deletingRole" @click.stop="deleteRole(row)">{{ t('admin.delete') }}</el-button>
                      </template>
                    </el-table-column>
                  </el-table>
                  <div class="system-pagination">
                    <span>{{ t('admin.total', { count: formatNumber(filteredRoles.length) }) }}</span>
                    <el-pagination v-model:current-page="rolesPage" v-model:page-size="rolesPageSize" :page-sizes="[10, 20, 50]" :total="filteredRoles.length" layout="sizes, prev, pager, next, jumper" />
                  </div>
                </section>
              </template>

              <AgentLogMonitor v-else-if="activeTab === 'agent-audit'" />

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
                <el-empty :description="t('admin.rbac.noModules')" />
              </template>
            </div>
          </div>
        </main>
      </div>
    </el-main>

    <el-dialog
      v-model="userRoleDialogVisible"
      class="system-user-role-dialog"
      :title="t('admin.rbac.configureUser')"
      width="min(92vw, 620px)"
      destroy-on-close
    >
      <template v-if="selectedUser">
        <div class="dialog-user-summary">
          <span class="system-user-avatar">{{ (selectedUser.displayName || selectedUser.username || t('admin.rbac.userFallback')).slice(0, 1) }}</span>
          <div><strong>{{ selectedUser.displayName || selectedUser.username }}</strong><small>{{ selectedUser.email || `@${selectedUser.username}` }}</small></div>
          <el-tag :type="selectedUser.status === 'active' ? 'success' : 'info'">{{ selectedUser.status === 'active' ? t('admin.rbac.accountOk') : t('admin.disabled') }}</el-tag>
        </div>
        <div class="dialog-section-title"><strong>{{ t('admin.rbac.assignedRoles') }}</strong><span>{{ t('admin.rbac.globalHint') }}</span></div>
        <div v-if="selectedUser.roles?.length" class="system-role-tags dialog-role-tags">
          <el-tag v-for="role in selectedUser.roles" :key="`${role.code}-${role.scopeType}`" :closable="role.code !== 'default_user'" :disable-transitions="true" effect="light" @close="revokeRole(role)">
            {{ role.name || displayRoleName(role.code) }}<small v-if="role.scopeType !== 'global'"> · {{ role.scopeType }}</small>
          </el-tag>
        </div>
        <el-empty v-else :description="t('admin.rbac.noRoles')" :image-size="56" />
        <div class="system-assign-row dialog-assign-row">
          <el-select v-model="assignmentRoleCode" :placeholder="t('admin.rbac.chooseRole')" filterable clearable>
            <el-option v-for="role in enabledRoles" :key="role.code" :label="t('admin.namedCode', { name: role.name, code: role.code })" :value="role.code" />
          </el-select>
        </div>
      </template>
      <template #footer>
        <div class="user-role-dialog-footer">
          <el-button type="primary" :loading="assigningRole" @click="confirmUserRoleAssignment">{{ t('admin.rbac.confirm') }}</el-button>
          <el-button @click="userRoleDialogVisible = false">{{ t('admin.close') }}</el-button>
        </div>
      </template>
    </el-dialog>

    <el-dialog
      v-model="rolePermissionDialogVisible"
      class="system-role-permission-dialog"
      :title="selectedRole ? t('admin.rbac.permissionTitle', { name: selectedRole.name }) : t('admin.rbac.rolePermissions')"
      width="min(92vw, 720px)"
      destroy-on-close
    >
      <template v-if="selectedRole">
        <div class="dialog-role-summary">
          <div><strong>{{ selectedRole.name }}</strong><small>{{ selectedRole.description || t('admin.rbac.hint') }}</small></div>
          <el-tag :type="canEditRolePermissions(selectedRole) ? 'success' : 'warning'">{{ canEditRolePermissions(selectedRole) ? t('admin.rbac.editable') : t('admin.rbac.systemRole') }}</el-tag>
        </div>
        <div v-loading="rolePermissionsLoading" class="permission-matrix dialog-permission-matrix">
          <div class="permission-matrix-toolbar"><span>{{ t('admin.rbac.selected') }} <strong>{{ formatNumber(permissionCount) }}</strong> / {{ formatNumber(permissions.length) }} {{ t('admin.rbac.count') }}</span><div><el-button text size="small" :disabled="!canEditRolePermissions(selectedRole)" @click="selectAllPermissions">{{ t('admin.rbac.all') }}</el-button><el-button text size="small" :disabled="!canEditRolePermissions(selectedRole)" @click="clearPermissions">{{ t('admin.rbac.clear') }}</el-button></div></div>
          <el-select v-model="selectedPermissionCodes" class="permission-multi-select" multiple filterable collapse-tags collapse-tags-tooltip :disabled="!canEditRolePermissions(selectedRole)" :placeholder="t('admin.rbac.selectPermissions')">
            <el-option-group v-for="group in permissionGroups" :key="group.resource" :label="t('admin.namedCode', { name: resourceLabel(group.resource), code: formatNumber(group.items.length) })">
              <el-option v-for="permission in group.items" :key="permission.code" :label="`${permission.name} · ${permission.code}`" :value="permission.code" :disabled="!permission.enabled" />
            </el-option-group>
          </el-select>
        </div>
        <div v-if="selectedRole.isSystem && !canEditRolePermissions(selectedRole)" class="system-readonly-tip dialog-readonly-tip"><el-icon><Key /></el-icon><span>{{ t('admin.rbac.systemHint') }}</span></div>
      </template>
      <template #footer>
        <el-button @click="rolePermissionDialogVisible = false">{{ t('admin.cancel') }}</el-button>
        <el-button v-if="canEditRolePermissions(selectedRole)" type="primary" :loading="savingPermissions" @click="saveRolePermissions">{{ t('admin.rbac.savePermissions') }}</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="roleDialogVisible" :title="t('admin.rbac.customRole')" width="min(92vw, 520px)">
      <el-form label-position="top" class="role-create-form">
        <el-form-item :label="t('admin.rbac.codeLabel')" required><el-input v-model="roleForm.code" :placeholder="t('admin.rbac.codeExample')" maxlength="80" show-word-limit /></el-form-item>
        <el-form-item :label="t('admin.rbac.name')" required><el-input v-model="roleForm.name" :placeholder="t('admin.rbac.nameExample')" maxlength="100" /></el-form-item>
        <el-form-item :label="t('admin.rbac.roleDescription')"><el-input v-model="roleForm.description" type="textarea" :rows="3" maxlength="500" show-word-limit :placeholder="t('admin.rbac.descriptionHint')" /></el-form-item>
        <el-form-item :label="t('admin.rbac.features')"><div class="permission-select-form-row"><el-select v-model="roleFormPermissionCodes" multiple filterable collapse-tags collapse-tags-tooltip :placeholder="t('admin.rbac.choosePermissions')"><el-option-group v-for="group in permissionGroups" :key="group.resource" :label="t('admin.namedCode', { name: resourceLabel(group.resource), code: formatNumber(group.items.length) })"><el-option v-for="permission in group.items" :key="permission.code" :label="`${permission.name} · ${permission.code}`" :value="permission.code" :disabled="!permission.enabled" /></el-option-group></el-select><el-button text type="primary" @click="selectAllRoleFormPermissions">{{ t('admin.rbac.all') }}</el-button></div></el-form-item>
      </el-form>
      <template #footer><el-button @click="roleDialogVisible = false">{{ t('admin.cancel') }}</el-button><el-button class="system-create-role-submit" type="primary" :loading="creatingRole" @click="createRole">{{ t('admin.rbac.createRole') }}</el-button></template>
    </el-dialog>

    <el-dialog v-model="roleEditDialogVisible" :title="t('admin.rbac.editName')" width="min(92vw, 520px)">
      <el-form label-position="top" class="role-create-form">
        <el-form-item :label="t('admin.rbac.codeLabel')"><el-input v-model="roleEditForm.code" disabled /></el-form-item>
        <el-form-item :label="t('admin.rbac.name')" required><el-input v-model="roleEditForm.name" :placeholder="t('admin.rbac.nameExample')" maxlength="100" /></el-form-item>
        <el-form-item :label="t('admin.rbac.roleDescription')"><el-input v-model="roleEditForm.description" type="textarea" :rows="3" maxlength="500" show-word-limit :placeholder="t('admin.rbac.descriptionHint')" /></el-form-item>
      </el-form>
      <template #footer><el-button @click="roleEditDialogVisible = false">{{ t('admin.cancel') }}</el-button><el-button type="primary" :loading="updatingRole" @click="updateRole">{{ t('admin.saveChanges') }}</el-button></template>
    </el-dialog>
  </el-container>
</template>

<style scoped>
.system-management-workspace, .system-workspace-main, .system-management-shell,
.system-content-card, .system-list-page { min-width: 0; max-width: 100%; }
.system-sidebar h1, .system-sidebar .system-side-item span { white-space: normal; overflow-wrap: anywhere; }
.system-sidebar .system-side-item { height: auto; min-height: 42px; }
@media (max-width: 700px) {
  .system-management-main { padding: 10px; overflow: auto; }
  .system-management-workspace { display: flex; flex-direction: column; height: auto; }
  .system-management-workspace .system-sidebar {
    display: grid;
    width: 100%;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    position: static;
    height: auto;
    flex: none;
    box-sizing: border-box;
  }
  .system-sidebar h1 { grid-column: 1 / -1; }
  .system-sidebar::after { display: none; }
  .system-sidebar .system-side-item {
    box-sizing: border-box;
    min-width: 0;
    width: 100%;
    min-height: 44px;
    padding: 8px;
    gap: 6px;
    justify-content: center;
  }
  .system-sidebar .system-side-item > .el-icon { flex: none; }
  .system-sidebar .system-side-item > span {
    display: block;
    min-width: 0;
    line-height: 1.4;
    text-align: start;
  }
  .system-workspace-main { width: 100%; overflow-x: auto; }
  .system-filter-actions, .system-list-page-toolbar, .dialog-section-title,
  .permission-matrix-toolbar, .dialog-user-summary, .dialog-role-summary {
    flex-wrap: wrap;
    min-width: 0;
    gap: 8px;
    height: auto;
    overflow-wrap: anywhere;
  }
  .system-filter-actions > :is(.el-input, .el-select) { width: 100%; min-width: 0; flex: 1 1 100%; }
  .system-pagination { max-width: 100%; overflow-x: auto; }
  .system-filter-actions .el-button { white-space: normal; height: auto; margin-left: 0; }
}
</style>
