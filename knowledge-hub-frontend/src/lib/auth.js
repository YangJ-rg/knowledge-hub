const SESSION_KEY = 'kh_login_session';
const ACCESS_CACHE_KEY = 'kh_current_access_cache';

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
  localStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(SESSION_KEY);
  sessionStorage.removeItem(ACCESS_CACHE_KEY);
}

export async function requestAuth(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = Array.isArray(data.message) ? data.message[0] : data.message;
    const normalizedMessage = String(message || rawMessage(data)).toLowerCase();
    if (normalizedMessage === 'internal server error') {
      throw new Error(
        path.includes('/register')
          ? '注册服务暂不可用，请先执行数据库迁移并重启后端服务。'
          : '登录服务暂不可用，请检查后端服务和数据库连接。',
      );
    }
    throw new Error(message || '请求失败，请稍后重试');
  }
  return data;
}

function rawMessage(data) {
  return typeof data === 'string' ? data : '';
}

export function installAuthFetchInterceptor() {
  if (globalThis.__khAuthFetchInstalled) return;
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init = {}) => {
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
    return originalFetch(input, { ...init, headers }).then((response) => {
      if (response.status === 401 && !url.startsWith('/api/auth/')) {
        clearAuthSession();
        if (!window.location.hash.includes('/login')) {
          window.location.hash = '/login';
        }
      }
      // /rbac/me 是权限初始化接口，刷新期间的瞬时 403/网络异常不能直接把
      // 当前页面导航到 access-denied；由 App 的权限加载器负责重试和决策。
      if (
        response.status === 403 &&
        !url.startsWith('/api/auth/') &&
        !url.includes('/api/rbac/me')
      ) {
        window.dispatchEvent(
          new CustomEvent('kh:forbidden', {
            detail: {
              message: '当前账号没有访问该功能的权限',
              url,
            },
          }),
        );
      }
      return response;
    });
  };
  globalThis.__khAuthFetchInstalled = true;
}

export { SESSION_KEY };
