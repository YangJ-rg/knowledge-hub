import { ref } from 'vue';

const dictionaries = import.meta.glob('./messages/*.js', { eager: true, import: 'default' });
const messages = Object.assign(Object.create(null), ...Object.values(dictionaries));
const storageKey = 'kh_locale';

function initialLocale() {
  try {
    if (localStorage.getItem(storageKey) === 'en-US') return 'en-US';
  } catch {
    // Browser storage is optional.
  }
  return 'zh-CN';
}

export const locale = ref(initialLocale());

export function setLocale(value) {
  if (value !== 'en-US' && value !== 'zh-CN') return;
  locale.value = value;
  try {
    localStorage.setItem(storageKey, value);
  } catch {
    // Keep the selection in this tab even if storage is disabled.
  }
}

export function t(key, params = {}) {
  const entry = messages[key];
  const text = (locale.value === 'en-US' ? entry?.en : entry?.zh) ?? entry?.zh ?? key;
  return text.replace(/\{(\w+)\}/g, (token, name) =>
    Object.hasOwn(params, name) ? String(params[name] ?? '') : token,
  );
}

// Reuse common formatters for table cells and chart tooltips.
const formatters = new Map();
function formatter(Format, options) {
  const language = locale.value;
  const key = JSON.stringify([Format.name, language, options]);
  if (!formatters.has(key)) {
    if (formatters.size >= 64) formatters.clear();
    formatters.set(key, new Format(language, options));
  }
  return formatters.get(key);
}

export function formatNumber(value, options) {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return '-';
  return formatter(Intl.NumberFormat, options).format(number);
}

const dateTime = {
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
};

export function formatDate(value, options = dateTime) {
  if (value == null || value === '') return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return formatter(Intl.DateTimeFormat, options).format(date);
}
