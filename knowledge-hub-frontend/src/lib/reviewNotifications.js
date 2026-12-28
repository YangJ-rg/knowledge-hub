import { t } from '../i18n';
import { shallowRef } from 'vue';
import { getAuthSession } from './auth';

export const reviewNotification = shallowRef(null);
let users = 0;
let timer;
let owner;
let nextCheck = 0;
let pending;

async function poll() {
  clearTimeout(timer);
  if (!users || document.hidden) return;
  const id = getAuthSession()?.user?.id;
  if (owner !== id) {
    owner = id;
    nextCheck = 0;
    reviewNotification.value = null;
    pending?.abort();
  }
  if (!id || pending) return;
  if (nextCheck > Date.now()) {
    timer = setTimeout(poll, nextCheck - Date.now());
    return;
  }
  const controller = new AbortController();
  pending = controller;
  nextCheck = Date.now() + 30_000;
  try {
    const response = await fetch('/api/documents/review-notification', {
      cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    });
    if (response.status === 429) {
      const seconds = Number(response.headers.get('Retry-After'));
      if (seconds > 0) nextCheck = Math.max(nextCheck, Date.now() + seconds * 1000);
    }
    if (!response.ok) throw new Error(t('core.reviewFailed'));
    const data = await response.json();
    if (getAuthSession()?.user?.id === id) reviewNotification.value = data;
  } catch {
    reviewNotification.value = null;
  } finally {
    pending = null;
    if (users) void poll();
  }
}

export function subscribeReviews() {
  users++;
  document.addEventListener('visibilitychange', poll);
  window.addEventListener('storage', poll);
  void poll();
  return () => {
    if (--users) return;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', poll);
    window.removeEventListener('storage', poll);
  };
}
