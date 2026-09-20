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
  if (field.required && empty) return `请填写${field.label}`;
  if (empty) return '';

  if (field.type === 'array' || field.type === 'object') {
    try {
      const parsed = typeof value === 'string' ? JSON.parse(value) : value;
      if (field.type === 'array' && !Array.isArray(parsed)) {
        return `${field.label}需要填写 JSON 数组`;
      }
      if (
        field.type === 'object' &&
        (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      ) {
        return `${field.label}需要填写 JSON 对象`;
      }
    } catch {
      return `${field.label}必须是合法 JSON`;
    }
  }

  if (typeof value === 'string') {
    if (field.minLength != null && value.length < field.minLength) {
      return `${field.label}长度不能少于 ${field.minLength}`;
    }
    if (field.maxLength != null && value.length > field.maxLength) {
      return `${field.label}长度不能超过 ${field.maxLength}`;
    }
    if (field.pattern) {
      try {
        if (!new RegExp(field.pattern).test(value)) {
          return `${field.label}格式不正确`;
        }
      } catch {
        return `${field.label}的校验规则无效，请联系管理员`;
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
