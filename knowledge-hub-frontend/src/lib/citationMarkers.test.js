import { expect, it } from 'vitest';
import { hideEvidenceFooter, stripCitationMarkers } from './citationMarkers';

const body = '报名注意事项如下：\n\n1. 提前准备材料。\n2. 提交后 30 分钟内完成缴费。';
const note = '当前知识库证据不足（如学历要求、照片规格等），建议以官网最新公告为准。';

it('hides the final disclaimer after a real answer in current and historical messages', () => {
  expect(hideEvidenceFooter(stripCitationMarkers(body + '[1]\n\n' + note + '\n\n参考：[1]'))).toBe(body);
  expect(hideEvidenceFooter(body + '\n**当前知识库证据不足**。')).toBe(body);
});

it('does not flash a partially streamed disclaimer or rewind the answer', () => {
  for (let i = 1; i <= note.length; i++) {
    expect(hideEvidenceFooter(body + '\n\n' + note.slice(0, i), true)).toBe(body);
  }
  expect(hideEvidenceFooter(body + '\n当前政策适用范围如下', true)).toBe(body + '\n当前政策适用范围如下');
});

it.each([
  '当前知识库证据不足，无法可靠回答该问题。',
  '抱歉。\n当前知识库证据不足。',
  '报名注意事项如下：\n当前知识库证据不足。',
  '报名步骤已公布，截止日期尚未公布。',
  '材料已确认。\n当前知识库证据不足。\n还需要提供申请日期。',
  '示例\n```\n当前知识库证据不足。',
])('keeps refusals and substantive content: %s', text => {
  expect(hideEvidenceFooter(text)).toBe(text);
});
