<script setup>
import { t, locale, formatNumber } from "../i18n";
import LanguageSwitch from "./LanguageSwitch.vue";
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
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import { reviewNotification, subscribeReviews } from "../lib/reviewNotifications";
import { ElMessage } from "element-plus";
import { getAuthSession, logoutAuthSession } from "../lib/auth.js";
import { canAccessModule, fetchCurrentAccess } from "../lib/moduleAccess.js";

defineProps({
  active: {
    type: String,
    default: "home",
  },
});

const navItems = computed(() => [
  { key: "home", label: t('core.nav.home'), path: "/home", icon: House },
  { key: "documents", label: t('core.nav.documents'), path: "/documents/mine", icon: Document },
  { key: "search", label: t('core.nav.search'), path: "/search", icon: Search },
  { key: "ai", label: t('core.nav.ai'), path: "/ai", icon: ChatDotRound },
  { key: "graph", label: t('core.nav.graph'), path: "/graph", icon: Share },
  { key: "memories", label: t('core.nav.memories'), path: "/memories", icon: User },
  {
    key: "evaluation",
    label: t('core.nav.evaluation'),
    path: "/evaluation",
    icon: DataAnalysis,
  },
  { key: "system", label: t('core.nav.system'), path: "/system/mcp", icon: Setting },
]);

const authUser = computed(() => getAuthSession()?.user ?? null);
const permissionsLoaded = ref(false);
const currentAccess = ref(null);
const pendingReviewCount = computed(() => Math.max(0, Number(reviewNotification.value?.pendingCount) || 0));
const pendingReviewItems = computed(() => reviewNotification.value?.items ?? []);
const reviewNotificationVisible = ref(false);
const reviewTrigger = ref(null);
let unsubscribeReviews;
let mounted = false;
const canReviewDocuments = computed(
  () =>
    currentAccess.value?.isSystemAdmin ||
    currentAccess.value?.permissionCodes?.includes("document:review"),
);
const showReviewNotification = computed(
  () => canReviewDocuments.value && pendingReviewCount.value > 0,
);
const avatarText = computed(() => {
  const name = authUser.value?.name || authUser.value?.username || t('core.user');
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
  if (mounted && canReviewDocuments.value) unsubscribeReviews = subscribeReviews();
}

async function dismissReviews(event) {
  if (!reviewNotificationVisible.value || event.defaultPrevented) return;
  event.preventDefault();
  event.stopPropagation();
  reviewNotificationVisible.value = false;
  await nextTick();
  reviewTrigger.value?.focus({ preventScroll: true });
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
  const minutes = Math.floor((Date.now() - new Date(value).getTime()) / 60_000);
  if (!Number.isFinite(minutes) || minutes < 1) return t('core.justNow');
  const formatter = new Intl.RelativeTimeFormat(locale.value);
  if (minutes < 60) return formatter.format(-minutes, 'minute');
  if (minutes < 1440) return formatter.format(-Math.floor(minutes / 60), 'hour');
  return formatter.format(-Math.floor(minutes / 1440), 'day');
}

async function handleCommand(command) {
  if (command !== "logout") return;
  try {
    await logoutAuthSession();
    ElMessage.success(t('core.loggedOut'));
  } catch {
    ElMessage.error(t('core.network'));
  }
  window.location.hash = "/login";
}

onMounted(() => {
  mounted = true;
  void loadCurrentAccess();
});

onBeforeUnmount(() => {
  mounted = false;
  unsubscribeReviews?.();
});
</script>

<template>
  <el-header class="topbar" height="52px">
    <button class="brand brand-button" :aria-label="t('core.brand')" type="button" @click="navigate('/home')">
      <span class="brand-mark">
        <el-icon :size="22"><Collection /></el-icon>
      </span>
      <strong>{{ t('core.brand') }}</strong>
    </button>

    <nav class="topnav" :aria-label="t('core.navigation')">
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
        <template #reference>
          <button
            ref="reviewTrigger"
            class="header-notification"
            type="button"
            :aria-label="t('core.reviewOpen')"
            :aria-expanded="reviewNotificationVisible"
            @keydown.esc="dismissReviews"
          >
            <el-badge is-dot type="danger"><el-icon :size="19"><Bell /></el-icon></el-badge>
          </button>
        </template>
        <section
          class="review-notification-panel"
          :aria-label="t('core.reviewNotice')"
          @keydown.esc="dismissReviews"
        >
          <header><strong>{{ t('core.pending') }}</strong><span>{{ t('core.reviewCount', { count: formatNumber(pendingReviewCount) }) }}</span></header>
          <div class="review-notification-list"><a v-for="item in pendingReviewItems" :key="item.id" :href="reviewWorkbenchPath(item.id)" @click.prevent.stop="openReviewWorkbench(item.id)"><strong>{{ item.title }}</strong><span>{{ t('core.reviewBy', { name: item.submitterUsername || t('core.deletedUser'), time: formatNotificationTime(item.updatedAt) }) }}</span></a></div>
          <el-button type="primary" link @click="openReviewWorkbench()">{{ t('core.reviewAll') }}</el-button>
        </section>
      </el-popover>
      <LanguageSwitch />
      <el-dropdown
        v-if="authUser"
        :trigger="['hover', 'click']"
        placement="bottom-end"
        @command="handleCommand"
      >
        <button class="header-profile" type="button" :aria-label="t('core.userMenu')">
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
              {{ t('core.logout') }}
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>

    <el-dropdown class="app-mobile-nav" trigger="click" @command="navigate">
      <el-button class="app-mobile-nav-button" text :aria-label="t('core.openNavigation')">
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
