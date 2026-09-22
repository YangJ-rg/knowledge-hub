<script setup>
import {
  ArrowDown,
  Bell,
  ChatDotRound,
  Collection,
  DataAnalysis,
  Document,
  House,
  Menu,
  Search,
  Setting,
  Share,
  SwitchButton,
  User,
} from "@element-plus/icons-vue";
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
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
  { key: "documents", label: "知识管理", path: "/documents/mine", icon: Document },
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
  { key: "system", label: "系统管理", path: "/system/mcp", icon: Setting },
];

const authUser = computed(() => getAuthSession()?.user ?? null);
const permissionsLoaded = ref(false);
const currentAccess = ref(null);
const pendingReviewCount = ref(0);
const pendingReviewItems = ref([]);
const reviewNotificationVisible = ref(false);
let reviewNotificationTimer = null;
const canReviewDocuments = computed(
  () =>
    currentAccess.value?.isSystemAdmin ||
    currentAccess.value?.permissionCodes?.includes("document:review"),
);
const showReviewNotification = computed(
  () => canReviewDocuments.value && pendingReviewCount.value > 0,
);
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
  if (canReviewDocuments.value) void loadReviewNotification();
}

async function loadReviewNotification() {
  if (!canReviewDocuments.value) {
    pendingReviewCount.value = 0;
    pendingReviewItems.value = [];
    return;
  }
  try {
    const response = await fetch("/api/documents/review-notification", {
      cache: "no-store",
    });
    if (!response.ok) throw new Error("审核通知加载失败");
    const payload = await response.json();
    pendingReviewCount.value = Math.max(0, Number(payload?.pendingCount) || 0);
    pendingReviewItems.value = Array.isArray(payload?.items) ? payload.items : [];
  } catch {
    // 通知失败不影响导航与用户菜单，也不在无数据时误显示红点。
    pendingReviewCount.value = 0;
    pendingReviewItems.value = [];
  }
}

function openReviewWorkbench(documentId = "") {
  reviewNotificationVisible.value = false;
  // 使用完整 href 重新进入应用，避免弹层关闭与单页 hash 监听同一时序时
  // 出现地址未切换的情况。
  window.location.assign(reviewWorkbenchPath(documentId));
}

function reviewWorkbenchPath(documentId = "") {
  const target = documentId
    ? `?documentId=${encodeURIComponent(documentId)}`
    : "";
  return `#/documents/review${target}`;
}

function formatNotificationTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "刚刚";
  const diffMinutes = Math.max(0, Math.floor((Date.now() - date.getTime()) / 60_000));
  if (diffMinutes < 1) return "刚刚";
  if (diffMinutes < 60) return `${diffMinutes} 分钟前`;
  if (diffMinutes < 24 * 60) return `${Math.floor(diffMinutes / 60)} 小时前`;
  return `${Math.floor(diffMinutes / (24 * 60))} 天前`;
}

async function handleCommand(command) {
  if (command !== "logout") return;
  await logoutAuthSession();
  ElMessage.success("已退出登录");
  window.location.hash = "/login";
}

onMounted(() => {
  void loadCurrentAccess();
  reviewNotificationTimer = window.setInterval(loadReviewNotification, 30_000);
});

onBeforeUnmount(() => {
  if (reviewNotificationTimer) window.clearInterval(reviewNotificationTimer);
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
      <el-popover v-if="showReviewNotification" v-model:visible="reviewNotificationVisible" placement="bottom-end" :width="360" trigger="click" popper-class="review-notification-popper">
        <template #reference><button class="header-notification" type="button" aria-label="查看待审核文档"><el-badge is-dot type="danger"><el-icon :size="19"><Bell /></el-icon></el-badge></button></template>
        <section class="review-notification-panel" aria-label="待审核文档通知">
          <header><strong>待审核文档</strong><span>{{ pendingReviewCount }} 条</span></header>
          <div class="review-notification-list"><a v-for="item in pendingReviewItems" :key="item.id" :href="reviewWorkbenchPath(item.id)" @click.prevent.stop="openReviewWorkbench(item.id)"><strong>{{ item.title }}</strong><span>{{ item.submitterUsername || '已删除用户' }} 提交于 {{ formatNotificationTime(item.updatedAt) }}</span></a></div>
          <el-button type="primary" link @click="openReviewWorkbench()">查看全部待审核</el-button>
        </section>
      </el-popover>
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
