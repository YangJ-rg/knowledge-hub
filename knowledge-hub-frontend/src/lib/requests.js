import { t, formatNumber } from '../i18n';
import { apiErrorMessage } from './apiError';
import { onBeforeUnmount } from 'vue';

export function useLatestRequest() {
  let controller;
  const cancel = () => controller?.abort();
  onBeforeUnmount(cancel);
  return () => {
    cancel();
    controller = new AbortController();
    return controller.signal;
  };
}

// A persistent alert can retain this Error and read its message in a computed
// property. Only formatting depends on the locale, never the request itself.
function requestError(getMessage, { status, cause } = {}) {
  const error = new Error(undefined, cause === undefined ? undefined : { cause });
  if (status !== undefined) error.status = status;
  return Object.defineProperty(error, 'message', {
    configurable: true,
    get: getMessage,
  });
}

export async function requestJson(url, { timeoutMs = 30000, ...options } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  try {
    const response = await fetch(url, { ...options, signal });
    const data = await response.json().catch(() => null);
    if (response.status === 429) {
      const seconds = Number(response.headers?.get('Retry-After') || data?.retryAfter);
      const delay = Math.ceil(seconds);
      throw requestError(() => {
        if (delay === 1) return t('core.retrySecond');
        return delay > 0 && Number.isFinite(delay)
          ? t('core.retryAfter', { seconds: formatNumber(delay) })
          : t('core.rateLimit');
      }, { status: response.status });
    }
    if (!response.ok || data === null) {
      const message = typeof data === 'string' ? data : data?.message;
      throw requestError(() => apiErrorMessage(message, t('core.failure')), { status: response.status });
    }
    return data;
  } catch (error) {
    if (timeout.aborted) throw requestError(() => t('core.timeout'), { cause: error });
    if (error instanceof TypeError) throw requestError(() => t('core.network'), { cause: error });
    throw error;
  }
}

export function createQueue(limit) {
  let active = 0;
  const pending = [];
  function start() {
    if (active >= limit || !pending.length) return;
    active++;
    const { task, resolve, reject } = pending.shift();
    Promise.resolve().then(task).then(resolve, reject).finally(() => {
      active--;
      start();
    });
  }
  return task => new Promise((resolve, reject) => {
    pending.push({ task, resolve, reject });
    start();
  });
}
