import { getAuthSession } from './auth.js';

export const MODULE_PERMISSIONS = Object.freeze({
  home: ['dashboard:view'],
  ai: ['chat:module_view'],
  search: ['search:module_view'],
  graph: ['graph:global_view', 'graph:node_view'],
  documents: ['document:module_view'],
  memories: ['memory:module_view'],
  evaluation: ['evaluation:module_view'],
  docs: ['docs:view'],
  system: ['system:module_view'],
});

const PUBLIC_MODULES = new Set(['login', 'register']);
let currentAccessRequest = null;
let currentAccessRequestUserId = '';
const ACCESS_CACHE_KEY = 'kh_current_access_cache';
const ACCESS_CACHE_TTL_MS = 30_000;

export function moduleRequiresPermission(moduleKey) {
  return Boolean(MODULE_PERMISSIONS[moduleKey]?.length);
}

export function canAccessModule(moduleKey, access, username) {
  if (PUBLIC_MODULES.has(moduleKey)) return true;
  if (!moduleRequiresPermission(moduleKey)) return false;
  if (moduleKey === 'system' && username !== 'yangjia') return false;
  if (access?.isSystemAdmin) return true;
  const permissionCodes = Array.isArray(access?.permissionCodes)
    ? access.permissionCodes
    : [];
  return MODULE_PERMISSIONS[moduleKey].some((code) => permissionCodes.includes(code));
}

export async function fetchCurrentAccess() {
  const userId = String(getAuthSession()?.user?.id || '');
  const cached = readAccessCache(userId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.access;
  }
  if (currentAccessRequest && currentAccessRequestUserId === userId) {
    return currentAccessRequest;
  }

  const request = (async () => {
    const response = await fetch('/api/rbac/me', { cache: 'no-store' });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = Array.isArray(payload.message)
        ? payload.message[0]
        : payload.message;
      const error = new Error(message || '权限信息加载失败');
      error.status = response.status;
      throw error;
    }
    const access = {
      userId: String(payload.userId || userId),
      roleCodes: Array.isArray(payload.roleCodes) ? payload.roleCodes : [],
      permissionCodes: Array.isArray(payload.permissionCodes)
        ? payload.permissionCodes
        : [],
      isSystemAdmin: Boolean(payload.isSystemAdmin),
    };
    writeAccessCache(access.userId, access);
    return access;
  })();

  const sharedRequest = request.then(
    (value) => {
      if (currentAccessRequest === sharedRequest) {
        currentAccessRequest = null;
        currentAccessRequestUserId = '';
      }
      return value;
    },
    (error) => {
      if (currentAccessRequest === sharedRequest) {
        currentAccessRequest = null;
        currentAccessRequestUserId = '';
      }
      // 刷新过于频繁或服务短暂抖动时，优先使用本账号最近一次已验证的权限；
      // 401/403 不使用兜底，避免认证失效或权限撤销后继续放行。
      const stale = readAccessCache(userId);
      if (
        stale &&
        (!error?.status || error.status === 429 || error.status >= 500)
      ) {
        return stale.access;
      }
      throw error;
    },
  );
  currentAccessRequest = sharedRequest;
  currentAccessRequestUserId = userId;
  return sharedRequest;
}

function readAccessCache(userId) {
  if (!userId) return null;
  try {
    const raw = sessionStorage.getItem(ACCESS_CACHE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (value?.userId !== userId || !value?.access) return null;
    return value;
  } catch {
    return null;
  }
}

function writeAccessCache(userId, access) {
  if (!userId) return;
  try {
    sessionStorage.setItem(
      ACCESS_CACHE_KEY,
      JSON.stringify({ userId, access, expiresAt: Date.now() + ACCESS_CACHE_TTL_MS }),
    );
  } catch {
    // 缓存不可用时不影响权限接口本身。
  }
}
