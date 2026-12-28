import { t, formatNumber } from '../i18n';
import { DefaultChatTransport } from 'ai';
import { appendUserContextToSearchParams } from './userContext';

const DEFAULT_ASK_API = '/api/chat/ask/sse';

export function createAskSseTransport({ api = DEFAULT_ASK_API } = {}) {
  let activeRequestController = null;
  const abortCurrentRequest = () => {
    if (!activeRequestController || activeRequestController.signal.aborted) {
      return false;
    }
    activeRequestController.abort();
    return true;
  };

  const transport = new DefaultChatTransport({
    api,
    fetch: async (input, init = {}) => {
      // SDK 的 stop 发生在内部状态机中；这里再持有一个请求级 controller，
      // 保证 UI 可以直接关闭任意仍在读取中的 SSE 流。
      abortCurrentRequest();
      const controller = new AbortController();
      activeRequestController = controller;
      const abortFromSdk = () => controller.abort();
      init.signal?.addEventListener('abort', abortFromSdk, { once: true });
      if (init.signal?.aborted) abortFromSdk();

      const payload = parseRequestBody(init.body);
      const query = extractLatestUserText(payload?.messages);

      if (!query) {
        throw new Error(t('content.ask.questionRequired'));
      }

      const url = new URL(String(input), window.location.origin);
      url.searchParams.set('query', query);
      if (payload?.sessionId) {
        url.searchParams.set('sessionId', payload.sessionId);
      }
      if (payload?.knowledgeScope) {
        url.searchParams.set('knowledgeScope', payload.knowledgeScope);
      }
      if (payload?.codeRepositoryId) {
        url.searchParams.set('codeRepositoryId', payload.codeRepositoryId);
      }
      if (payload?.skillId) {
        url.searchParams.set('skillId', payload.skillId);
      }
      if (payload?.pendingQuestionId) {
        url.searchParams.set('pendingQuestionId', payload.pendingQuestionId);
      }
      appendUserContextToSearchParams(url.searchParams);

      const headers = new Headers(init.headers);
      headers.delete('content-type');
      headers.set('accept', 'text/event-stream');

      try {
        const response = await globalThis.fetch(url, {
          method: 'GET',
          headers,
          credentials: init.credentials,
          signal: controller.signal,
        });
        if (response.status === 429) {
          const seconds = Number(response.headers.get('Retry-After'));
          throw new Error(seconds > 0 ? t('content.ask.retryAfter', { seconds: formatNumber(seconds) }) : t('content.ask.rateLimited'));
        }
        return response;
      } finally {
        init.signal?.removeEventListener('abort', abortFromSdk);
      }
    },
  });

  return { transport, abortCurrentRequest };
}

function parseRequestBody(body) {
  if (!body) return undefined;
  if (typeof body === 'string') return JSON.parse(body);
  if (body instanceof FormData) return undefined;
  return body;
}

function extractLatestUserText(messages = []) {
  const userMessage = [...messages].reverse().find((message) => {
    return message?.role === 'user';
  });

  if (!userMessage) return '';

  if (typeof userMessage.content === 'string') {
    return userMessage.content.trim();
  }

  if (!Array.isArray(userMessage.parts)) return '';

  return userMessage.parts
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
    .trim();
}
