<script setup>
import {
  computed,
  defineAsyncComponent,
  onMounted,
  onUnmounted,
  ref,
  watchEffect,
} from "vue";
import { t } from "./i18n";
import LanguageSwitch from "./components/LanguageSwitch.vue";
import LoginPage from "./views/LoginPage.vue";
import AccessDeniedPage from "./views/AccessDeniedPage.vue";
import { getAuthSession } from "./lib/auth.js";
import {
  canAccessModule,
  fetchCurrentAccess,
  moduleRequiresPermission,
} from "./lib/moduleAccess.js";

const AiQaPage = defineAsyncComponent(() => import("./views/AiQaPage.vue"));
const DocumentManagementPage = defineAsyncComponent(
  () => import("./views/DocumentManagementPage.vue"),
);
const DocumentationPage = defineAsyncComponent(
  () => import("./views/DocumentationPage.vue"),
);
const HomeDashboardPage = defineAsyncComponent(
  () => import("./views/HomeDashboardPage.vue"),
);
const KnowledgeGraphPage = defineAsyncComponent(
  () => import("./views/KnowledgeGraphPage.vue"),
);
const MemoryManagementPage = defineAsyncComponent(
  () => import("./views/MemoryManagementPage.vue"),
);
const QualityEvaluationPage = defineAsyncComponent(
  () => import("./views/QualityEvaluationPage.vue"),
);
const SmartSearchPage = defineAsyncComponent(
  () => import("./views/SmartSearchPage.vue"),
);
const SystemManagementPage = defineAsyncComponent(
  () => import("./views/SystemManagementPage.vue"),
);

const currentPage = ref(getPageFromHash());
const currentAccess = ref(null);
const accessUserId = ref("");
const accessLoaded = ref(false);
const accessError = ref(false);
const accessChecking = ref(
  hasValidSession() && moduleRequiresPermission(currentPage.value),
);
const currentComponent = computed(() => {
  if (accessChecking.value || accessError.value) return null;
  if (currentPage.value === "login" || currentPage.value === "register")
    return LoginPage;
  if (currentPage.value === "access-denied") return AccessDeniedPage;
  if (!canAccessModule(currentPage.value, currentAccess.value))
    return AccessDeniedPage;
  if (currentPage.value === "documents") return DocumentManagementPage;
  if (currentPage.value === "search") return SmartSearchPage;
  if (currentPage.value === "ai") return AiQaPage;
  if (currentPage.value === "memories") return MemoryManagementPage;
  if (currentPage.value === "graph") return KnowledgeGraphPage;
  if (currentPage.value === "evaluation") return QualityEvaluationPage;
  if (currentPage.value === "system") return SystemManagementPage;
  if (currentPage.value === "docs") return DocumentationPage;
  if (!canAccessModule(currentPage.value, currentAccess.value))
    return AccessDeniedPage;
  return HomeDashboardPage;
});

watchEffect(() => {
  const page = currentPage.value;
  const title = accessError.value ? t('core.accessError')
    : page === 'access-denied' || currentComponent.value === AccessDeniedPage
      ? t('core.denied')
      : t('core.nav.' + page);
  document.title = title + ' · ' + t('core.brand');
});

function getPageFromHash() {
  const route = window.location.hash
    .replace("#/", "")
    .split("?")[0]
    .split("/")[0];
  if (route === "register") return "register";
  if (route === "access-denied") return "access-denied";
  if (route === "login") return hasValidSession() ? "home" : "login";
  if (!hasValidSession()) return "login";
  if (route) return route;
  return "home";
}

function handleHashChange() {
  const nextPage = getPageFromHash();
  const requestedRoute = window.location.hash.replace("#/", "").split("?")[0];
  if (
    !hasValidSession() &&
    requestedRoute !== "login" &&
    requestedRoute !== "register"
  ) {
    window.location.hash = "/login";
    return;
  }
  currentPage.value = nextPage;
  accessError.value = false;
  if (nextPage === "login" || nextPage === "register") {
    resetAccess();
    return;
  }
  const session = getAuthSession();
  if (
    !accessLoaded.value ||
    accessUserId.value !== String(session?.user?.id || "")
  ) {
    accessChecking.value = moduleRequiresPermission(nextPage);
    void loadCurrentAccess();
    return;
  }
  enforceCurrentPageAccess();
}

function handleForbidden(event) {
  if (currentPage.value === "login" || currentPage.value === "register") return;
  const url = String(event?.detail?.url || "");
  if (url.includes("/api/rbac/me") || accessChecking.value) return;
  // 不再使用覆盖在业务页面上的权限遮罩，直接离开无权限模块。
  currentPage.value = "access-denied";
  accessChecking.value = false;
  if (window.location.hash !== "#/access-denied")
    window.location.hash = "/access-denied";
}

function resetAccess() {
  currentAccess.value = null;
  accessUserId.value = "";
  accessLoaded.value = false;
  accessError.value = false;
  accessChecking.value = false;
}

function handleStorageChange(event) {
  if (event.key !== "kh_login_session") return;
  handleHashChange();
}

function hasValidSession() {
  const session = getAuthSession();
  return Boolean(session?.accessToken && session?.user?.id);
}

function enforceCurrentPageAccess() {
  if (!canAccessModule(currentPage.value, currentAccess.value)) {
    currentPage.value = "access-denied";
    if (window.location.hash !== "#/access-denied")
      window.location.hash = "/access-denied";
  }
  accessChecking.value = false;
}

async function loadCurrentAccess() {
  const session = getAuthSession();
  const userId = String(session?.user?.id || "");
  if (!session?.accessToken || !userId) {
    resetAccess();
    return;
  }
  accessUserId.value = userId;
  accessError.value = false;
  let loaded = false;
  for (let attempt = 0; attempt < 3 && !loaded; attempt += 1) {
    try {
      currentAccess.value = await fetchCurrentAccess();
      loaded = true;
    } catch {
      if (attempt < 2) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, 250 * (attempt + 1)),
        );
      }
    }
  }
  if (!loaded) {
    if (!hasValidSession()) {
      handleHashChange();
      return;
    }
    accessLoaded.value = false;
    accessChecking.value = false;
    accessError.value = true;
    return;
  }
  // 请求期间如果已经切换账号，丢弃旧账号的权限结果。
  if (String(getAuthSession()?.user?.id || "") !== userId) return;
  accessLoaded.value = true;
  enforceCurrentPageAccess();
}

onMounted(() => {
  window.addEventListener("hashchange", handleHashChange);
  window.addEventListener("storage", handleStorageChange);
  window.addEventListener("kh:forbidden", handleForbidden);
  if (hasValidSession()) void loadCurrentAccess();
});

onUnmounted(() => {
  window.removeEventListener("hashchange", handleHashChange);
  window.removeEventListener("storage", handleStorageChange);
  window.removeEventListener("kh:forbidden", handleForbidden);
});
</script>

<template>
  <div class="app-root">
    <div
      v-if="accessChecking"
      v-loading="true"
      class="app-access-checking"
      :element-loading-text="t('core.checking')"
    />
    <div v-else-if="accessError" class="app-access-error">
      <LanguageSwitch class="access-language" />
      <div class="app-access-error-card">
        <strong>{{ t('core.accessError') }}</strong>
        <p>{{ t('core.retryAccess') }}</p>
        <el-button type="primary" @click="loadCurrentAccess"
          >{{ t('core.reload') }}</el-button
        >
      </div>
    </div>
    <!-- AI 问答页需要在切换到说明文档等页面时保留 useChat/SSE 和消息状态。 -->
    <KeepAlive v-else include="AiQaPage">
      <component :is="currentComponent" />
    </KeepAlive>
  </div>
</template>
