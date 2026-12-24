// 仅合并可安全缓冲的 JSON 查询，流式响应、下载和写操作始终独立发送。
const sharedReads = /^\/api\/(?:documents(?:\/(?:categories|upload-tasks|review-notification|review-workbench))?|graph\/(?:overview|nodes|insights|evidence)|rbac\/me|dashboard\/overview|skills|memories|chat\/sessions|code\/repositories)$/;
const categoriesPath = '/api/documents/categories';

export function createQueryFetch(send) {
  const pending = new Map();
  let categories;
  function invalidate() {
    categories = undefined;
    pending.clear();
  }

  function subscribe(entry, signal) {
    entry.users++;
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (--entry.users === 0) entry.controller.abort();
        reject(signal.reason);
      };
      signal?.addEventListener('abort', abort, { once: true });
      entry.promise.then(
        createResponse => {
          signal?.removeEventListener('abort', abort);
          if (!signal?.aborted) resolve(createResponse());
        },
        error => {
          signal?.removeEventListener('abort', abort);
          reject(error);
        },
      );
    });
  }

  async function request(input, options = {}) {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return send(input, options);
    const path = input.split('?')[0];
    if ((options.method || 'GET').toUpperCase() !== 'GET') {
      const response = await send(input, options);
      if (response.ok) {
        pending.clear();
        if (/^\/api\/(?:documents\/categories|auth|rbac)(?:\/|$)/.test(path)) invalidate();
      }
      return response;
    }
    if (!sharedReads.test(path) || options.cache === 'reload') return send(input, options);
    options.signal?.throwIfAborted();
    const key = JSON.stringify([input, [...new Headers(options.headers)], options.credentials, options.cache]);
    if (categories?.key === key && Date.now() < categories.expires) return categories.createResponse();
    let entry = pending.get(key);
    if (!entry || entry.controller.signal.aborted) {
      entry = { users: 0, controller: new AbortController() };
      pending.set(key, entry);
      entry.promise = (async () => {
        const response = await send(input, { ...options, signal: entry.controller.signal });
        // 等待响应体读完，调用方在下载期间仍能各自取消。
        const body = response.body ? await response.arrayBuffer() : null;
        const createResponse = () => new Response(body, {
          status: response.status, statusText: response.statusText, headers: response.headers,
        });
        if (path === categoriesPath && response.ok && pending.get(key) === entry &&
            options.cache !== 'no-store' && !response.headers.get('cache-control')?.includes('no-store')) {
          categories = { key, createResponse, expires: Date.now() + 300_000 };
        }
        return createResponse;
      })().finally(() => {
        if (pending.get(key) === entry) pending.delete(key);
      });
    }
    return subscribe(entry, options.signal);
  }
  return { request, invalidate };
}
