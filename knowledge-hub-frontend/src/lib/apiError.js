import core from '../i18n/messages/core';
import { t, locale } from '../i18n';

// Only map known protocol messages. Preserve custom errors and user-provided text.
const errors = new Map([
  ...Object.entries(core)
    .filter(([key]) => key.startsWith('core.api.'))
    .map(([key, message]) => [message.zh, key]),
  ...[
    'core.auth.taken', 'core.auth.emailTaken', 'core.auth.wrong', 'core.auth.expired',
    'core.auth.invalid', 'core.auth.unauthorized', 'core.auth.migration', 'core.auth.role',
    'core.auth.sessionExpired', 'core.noAccess', 'core.accessError', 'core.failure',
    'core.tryAgain', 'core.timeout', 'core.network', 'core.invalid', 'core.rateLimit',
  ].map((key) => [core[key].zh, key]),
  ['Internal server error', 'core.serverError'],
  ['Failed to fetch', 'core.network'],
  ['Forbidden', 'core.noAccess'],
  ['Unauthorized', 'core.auth.expired'],
  ['Too Many Requests', 'core.rateLimit'],
]);

export function apiErrorMessage(value, fallback = t('core.failure')) {
  const messages = Array.isArray(value) ? value : [value];
  return messages.filter((item) => typeof item === 'string' && item.trim())
    .map((item) => errors.has(item) ? t(errors.get(item)) : item)
    .join(locale.value === 'en-US' ? '; ' : '；') || fallback;
}
