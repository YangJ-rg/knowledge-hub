import { t } from '../i18n';
import { apiErrorMessage } from './apiError';
import { createQueryFetch } from './queryFetch';
let queryFetch;
const SESSION_KEY = 'kh_login_session';
const ACCESS_CACHE_KEY = 'kh_current_access_cache';
let refreshRequest = null;

export function getAuthSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveAuthSession(session, remember = true) {
  const serialized = JSON.stringify({ ...session, remember });
  try {
    const cached = JSON.parse(sessionStorage.getItem(ACCESS_CACHE_KEY) || 'null');
    if (cached?.userId !== String(session?.user?.id || '')) {
      sessionStorage.removeItem(ACCESS_CACHE_KEY);
    }
  } catch {
    sessionStorage.removeItem(ACCESS_CACHE_KEY);
  }
  if (remember) {
    localStorage.setItem(SESSION_KEY, serialized);
    sessionStorage.removeItem(SESSION_KEY);
  } else {
    sessionStorage.setItem(SESSION_KEY, serialized);
    localStorage.removeItem(SESSION_KEY);
  }
}

export function clearAuthSession() {
  queryFetch?.invalidate();
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(ACCESS_CACHE_KEY);
}

export async function requestAuth(path, payload) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload),
    });
  } catch {
    throw new Error(t('core.network'));
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = Array.isArray(data.message) ? data.message[0] : data.message;
    const normalizedMessage = String(message || rawMessage(data)).toLowerCase();
    if (normalizedMessage === 'internal server error') {
      throw new Error(
        path.includes('/register')
          ? t('core.auth.registrationOffline')
          : t('core.auth.loginOffline'),
      );
    }
    throw new Error(apiErrorMessage(message || rawMessage(data), t('core.tryAgain')));
  }
  return data;
}

export async function restoreAuthSession() {
  const existing = getAuthSession();
  if (existing?.accessToken && !isTokenExpiring(existing.accessToken)) {
    return existing;
  }
  const refreshed = await refreshAuthSession();
  return refreshed?.rateLimited ? existing : refreshed;
}

export async function logoutAuthSession() {
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      credentials: 'include',
    });
  } finally {
    clearAuthSession();
  }
}

function rawMessage(data) {
  return typeof data === 'string' ? data : '';
}

export function installAuthFetchInterceptor() {
  if (globalThis.__khAuthFetchInstalled) return;
  queryFetch = createQueryFetch(globalThis.fetch.bind(globalThis));
  const originalFetch = queryFetch.request;
  globalThis.fetch = async (input, { handleAuthErrorsLocally = false, ...init } = {}) => {
    const session = getAuthSession();
    const url = typeof input === 'string' ? input : input?.url || '';
    if (!session?.accessToken || url.startsWith('/api/auth/')) {
      return originalFetch(input, init);
    }
    const headers = new Headers(
      init.headers || (typeof input !== 'string' ? input.headers : undefined),
    );
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${session.accessToken}`);
    }
    let response = await originalFetch(input, { ...init, headers });
    if (response.status === 401 && !url.startsWith('/api/auth/')) {
      const refreshed = await refreshAuthSession(originalFetch);
      if (refreshed?.rateLimited) return refreshed.rateLimited.clone();
      if (refreshed?.accessToken) {
        const retryHeaders = new Headers(headers);
        retryHeaders.set('Authorization', `Bearer ${refreshed.accessToken}`);
        response = await originalFetch(input, { ...init, headers: retryHeaders });
      }
      if (response.status === 401) {
        clearAuthSession();
        if (!handleAuthErrorsLocally && !window.location.hash.includes('/login')) {
          window.location.hash = '/login';
        }
      }
    }
    // /rbac/me 是权限初始化接口，刷新期间的瞬时 403/网络异常不能直接把
    // 当前页面导航到 access-denied；由 App 的权限加载器负责重试和决策。
    if (
      response.status === 403 &&
      !handleAuthErrorsLocally &&
      !url.startsWith('/api/auth/') &&
      !url.includes('/api/rbac/me')
    ) {
      window.dispatchEvent(
        new CustomEvent('kh:forbidden', {
          detail: {
            message: t('core.noAccess'),
            url,
          },
        }),
      );
    }
    return response;
  };
  globalThis.__khAuthFetchInstalled = true;
}

async function refreshAuthSession(fetchImpl = globalThis.fetch.bind(globalThis)) {
  if (refreshRequest) return refreshRequest;
  refreshRequest = (async () => {
    try {
      const response = await fetchImpl('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });
      if (!response.ok) {
        if (response.status === 429) return { rateLimited: response };
        clearAuthSession();
        return null;
      }
      const session = await response.json();
      saveAuthSession(
        { ...session, loggedInAt: new Date().toISOString() },
        session.remember !== false,
      );
      return getAuthSession();
    } catch {
      return null;
    } finally {
      refreshRequest = null;
    }
  })();
  return refreshRequest;
}

function isTokenExpiring(token) {
  try {
    const payload = JSON.parse(
      decodeURIComponent(
        atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
          .split('')
          .map((char) => `%${char.charCodeAt(0).toString(16).padStart(2, '0')}`)
          .join(''),
      ),
    );
    return !payload.exp || payload.exp * 1000 <= Date.now() + 60_000;
  } catch {
    return true;
  }
}

export { SESSION_KEY };
