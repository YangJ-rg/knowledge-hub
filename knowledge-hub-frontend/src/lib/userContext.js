import { getAuthSession } from './auth.js';

const DEFAULT_USER = {
  id: '10001',
  name: '张管理员',
  teamIds: ['30001'],
};

export function getCurrentUserContext() {
  const session = getAuthSession();
  return session?.user ? { ...DEFAULT_USER, ...session.user } : DEFAULT_USER;
}

export function appendUserContextToSearchParams(params) {
  const user = getCurrentUserContext();
  params.set('userId', user.id);
  if (user.teamIds.length) {
    params.set('teamIds', user.teamIds.join(','));
  }
}

export function withUserContextUrl(url) {
  const target = new URL(url, window.location.origin);
  appendUserContextToSearchParams(target.searchParams);
  return `${target.pathname}${target.search}`;
}

export function appendUserContextToFormData(formData) {
  const user = getCurrentUserContext();
  formData.append('authorId', user.id);
  formData.append('createBy', user.id);
}
