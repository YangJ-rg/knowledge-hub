import { describe, expect, it } from 'vitest';
import {
  createMcpFormValues,
  getMcpFieldError,
  normalizeMcpArguments,
} from './mcpInput';

describe('normalizeMcpArguments', () => {
  it('parses structured fields and keeps scalar values', () => {
    expect(normalizeMcpArguments({
      fields: [
        { name: 'ids', label: 'ID 列表', type: 'array' },
        { name: 'enabled', label: '启用', type: 'boolean' },
      ],
      values: { ids: '[1,2]', enabled: true },
    })).toEqual({ ids: [1, 2], enabled: true });
  });

  it('rejects malformed JSON and schema string constraints', () => {
    expect(() => normalizeMcpArguments({
      fields: [{ name: 'config', label: '配置', type: 'object' }],
      values: { config: '{' },
    })).toThrow('必须是合法 JSON');
    expect(() => normalizeMcpArguments({
      fields: [{ name: 'code', label: '编码', type: 'string', pattern: '^A\\d+$' }],
      values: { code: 'B1' },
    })).toThrow('格式不正确');
  });

  it('formats structured recovered values for editing and omits empty optional values', () => {
    const fields = [
      { name: 'filters', label: '筛选条件', type: 'object' },
      { name: 'note', label: '备注', type: 'string' },
    ];
    const values = createMcpFormValues({
      fields: [
        { ...fields[0], value: { status: 'active' } },
        { ...fields[1], value: null },
      ],
    });

    expect(values.filters).toBe('{\n  "status": "active"\n}');
    expect(normalizeMcpArguments({ fields, values })).toEqual({
      filters: { status: 'active' },
    });
  });

  it('validates the expected JSON shape and required fields', () => {
    expect(getMcpFieldError(
      { name: 'ids', label: 'ID 列表', type: 'array', required: true },
      '{}',
    )).toContain('JSON 数组');
    expect(getMcpFieldError(
      { name: 'tenant', label: '租户', type: 'string', required: true },
      '',
    )).toBe('请填写租户');
  });
});
