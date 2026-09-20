<script setup>
import {
  ArrowDown,
  ChatDotRound,
  Collection,
  DataAnalysis,
  Document,
  House,
  Menu,
  Reading,
  Search,
  Setting,
  Share,
  SwitchButton,
  User,
} from "@element-plus/icons-vue";
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { getAuthSession, logoutAuthSession } from "../lib/auth.js";
import { canAccessModule, fetchCurrentAccess } from "../lib/moduleAccess.js";

defineProps({
  active: {
    type: String,
    default: "home",
  },
});

const navItems = [
  { key: "home", label: "首页大盘", path: "/home", icon: House },
  { key: "documents", label: "知识管理", path: "/documents", icon: Document },
  { key: "search", label: "智能搜索", path: "/search", icon: Search },
  { key: "ai", label: "AI智能问答", path: "/ai", icon: ChatDotRound },
  { key: "graph", label: "知识图谱", path: "/graph", icon: Share },
  { key: "memories", label: "用户记忆", path: "/memories", icon: User },
  {
    key: "evaluation",
    label: "质量评估",
    path: "/evaluation",
    icon: DataAnalysis,
  },
  { key: "docs", label: "说明文档", path: "/docs", icon: Reading },
  { key: "system", label: "系统管理", path: "/system", icon: Setting },
];

const authUser = computed(() => getAuthSession()?.user ?? null);
const permissionsLoaded = ref(false);
const currentAccess = ref(null);
const avatarText = computed(() => {
  const name = authUser.value?.name || authUser.value?.username || "用户";
  return String(name).trim().slice(0, 1).toUpperCase();
});
const avatarStyle = computed(() => {
  const source = String(
    authUser.value?.id || authUser.value?.username || "user",
  );
  let hash = 0;
  for (const char of source) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  const hues = [211, 225, 194, 262, 178, 28];
  const hue = hues[hash % hues.length];
  return {
    background: `linear-gradient(135deg, hsl(${hue} 92% 62%), hsl(${(hue + 28) % 360} 82% 46%))`,
  };
});

function navigate(path) {
  window.location.hash = path;
}

function canSeeNav(item) {
  return canAccessModule(
    item.key,
    permissionsLoaded.value ? currentAccess.value : null,
  );
}

async function loadCurrentAccess() {
  if (!authUser.value) return;
  try {
    currentAccess.value = await fetchCurrentAccess();
  } catch {
    // 权限信息获取失败时按最小权限处理，避免把受限模块暴露给用户。
    currentAccess.value = {
      roleCodes: [],
      permissionCodes: [],
      isSystemAdmin: false,
    };
  } finally {
    permissionsLoaded.value = true;
  }
}

async function handleCommand(command) {
  if (command !== "logout") return;
  await logoutAuthSession();
  ElMessage.success("已退出登录");
  window.location.hash = "/login";
}

onMounted(() => {
  void loadCurrentAccess();
});
</script>

<template>
  <el-header class="topbar" height="52px">
    <button class="brand brand-button" type="button" @click="navigate('/home')">
      <span class="brand-mark">
        <el-icon :size="22"><Collection /></el-icon>
      </span>
      <strong>企业智能知识库系统</strong>
    </button>

    <nav class="topnav" aria-label="主导航">
      <template v-for="item in navItems" :key="item.key">
        <el-button
          v-if="canSeeNav(item)"
          text
          :class="['nav-item', { active: item.key === active }]"
          :aria-current="item.key === active ? 'page' : undefined"
          @click="navigate(item.path)"
        >
          <el-icon class="nav-item-icon"><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
        </el-button>
      </template>
    </nav>

    <div class="header-account">
      <el-dropdown
        v-if="authUser"
        trigger="hover"
        placement="bottom-end"
        @command="handleCommand"
      >
        <button class="header-profile" type="button" aria-label="打开用户菜单">
          <span class="header-avatar" :style="avatarStyle">{{
            avatarText
          }}</span>
          <span class="header-user-name">{{
            authUser.name || authUser.username
          }}</span>
          <el-icon class="header-profile-arrow"><ArrowDown /></el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item command="logout">
              <el-icon><SwitchButton /></el-icon>
              退出登录
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>

    <el-dropdown class="app-mobile-nav" trigger="click" @command="navigate">
      <el-button class="app-mobile-nav-button" text aria-label="打开主导航">
        <el-icon :size="20"><Menu /></el-icon>
      </el-button>
      <template #dropdown>
        <el-dropdown-menu>
          <template v-for="item in navItems" :key="item.key">
            <el-dropdown-item
              v-if="canSeeNav(item)"
              :command="item.path"
              :class="{ 'is-active': item.key === active }"
            >
              <el-icon><component :is="item.icon" /></el-icon>
              <span>{{ item.label }}</span>
            </el-dropdown-item>
          </template>
        </el-dropdown-menu>
      </template>
    </el-dropdown>
  </el-header>
</template>
