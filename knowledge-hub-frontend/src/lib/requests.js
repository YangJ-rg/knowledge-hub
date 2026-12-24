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

export async function requestJson(url, { timeoutMs = 30000, ...options } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  try {
    const response = await fetch(url, { ...options, signal });
    const data = await response.json().catch(() => null);
    if (response.status === 429) {
      const seconds = Number(response.headers?.get('Retry-After') || data?.retryAfter);
      throw new Error(seconds > 0 ? `请求过于频繁，请在 ${Math.ceil(seconds)} 秒后重试` : '请求过于频繁，请稍后重试');
    }
    if (!response.ok || data === null) {
      const message = data?.message;
      throw new Error(Array.isArray(message) ? message.join('；') : message || '请求失败，请重试');
    }
    return data;
  } catch (error) {
    if (timeout.aborted) throw new Error('请求超时，请稍后重试');
    if (error instanceof TypeError) throw new Error('网络连接异常，请检查网络后重试');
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
