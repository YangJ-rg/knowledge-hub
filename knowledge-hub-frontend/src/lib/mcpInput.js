import { t, formatNumber } from '../i18n';
export function toMcpFormValue(field, value) {
  if (value == null) return '';
  if (
    (field.type === 'array' || field.type === 'object') &&
    typeof value !== 'string'
  ) {
    return JSON.stringify(value, null, 2);
  }
  return value;
}

export function createMcpFormValues(request, previousValues = {}) {
  return Object.fromEntries(
    (request.fields ?? []).map((field) => [
      field.name,
      Object.prototype.hasOwnProperty.call(previousValues, field.name)
        ? previousValues[field.name]
        : toMcpFormValue(field, field.value),
    ]),
  );
}

export function getMcpFieldError(field, value) {
  const empty = value == null || value === '';
  if (field.required && empty) return t('content.input.missing', { name: field.label });
  if (empty) return '';

  if (field.type === 'array' || field.type === 'object') {
    try {
      const parsed = typeof value === 'string' ? JSON.parse(value) : value;
      if (field.type === 'array' && !Array.isArray(parsed)) {
        return t('content.input.expectArray', { name: field.label });
      }
      if (
        field.type === 'object' &&
        (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      ) {
        return t('content.input.expectObject', { name: field.label });
      }
    } catch {
      return t('content.input.json', { name: field.label });
    }
  }

  if (typeof value === 'string') {
    if (field.minLength != null && value.length < field.minLength) {
      return t('content.input.minLength', { name: field.label, limit: formatNumber(field.minLength) });
    }
    if (field.maxLength != null && value.length > field.maxLength) {
      return t('content.input.maxLength', { name: field.label, limit: formatNumber(field.maxLength) });
    }
    if (field.pattern) {
      try {
        if (!new RegExp(field.pattern).test(value)) {
          return t('content.input.format', { name: field.label });
        }
      } catch {
        return t('content.input.rule', { name: field.label });
      }
    }
  }
  return '';
}

export function normalizeMcpArguments(request) {
  const normalized = {};
  for (const field of request.fields ?? []) {
    let value = request.values?.[field.name];
    const error = getMcpFieldError(field, value);
    if (error) throw new Error(error);
    if (value == null || value === '') continue;
    if ((field.type === 'array' || field.type === 'object') && typeof value === 'string') {
      value = JSON.parse(value);
    }
    normalized[field.name] = value;
  }
  return normalized;
}
