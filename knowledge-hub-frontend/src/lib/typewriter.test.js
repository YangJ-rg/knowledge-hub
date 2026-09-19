import { describe, expect, it } from 'vitest';
import { advanceTypewriterText, splitGraphemes, transferTypewriterProgress } from './typewriter';

describe('typewriter text', () => {
  it('reveals Chinese content one grapheme at a time', () => {
    let visible = '';
    visible = advanceTypewriterText(visible, '知识库');
    expect(visible).toBe('知');
    visible = advanceTypewriterText(visible, '知识库');
    expect(visible).toBe('知识');
    expect(advanceTypewriterText(visible, '知识库')).toBe('知识库');
  });

  it('keeps composed emoji in one visible unit', () => {
    expect(splitGraphemes('👩‍💻A')).toEqual(['👩‍💻', 'A']);
    expect(advanceTypewriterText('', '👩‍💻A')).toBe('👩‍💻');
  });

  it('appends to streamed prefixes without replaying visible text', () => {
    expect(advanceTypewriterText('已显示', '已显示新内容')).toBe('已显示新');
  });

  it('restarts when a prompt is replaced by an unrelated answer', () => {
    expect(advanceTypewriterText('请补充参数', '服务卡权益如下')).toBe('服');
  });

  it('stays unchanged after reaching the target', () => {
    expect(advanceTypewriterText('完成', '完成')).toBe('完成');
  });

  it('continues an answer after its streamed message ID is replaced', () => {
    const content = transferTypewriterProgress(
      { streamed: '已显示', earlier: '其他回答' },
      'streamed', 'persisted', '已显示新内容',
    );
    expect(content).toEqual({ persisted: '已显示', earlier: '其他回答' });
    expect(advanceTypewriterText(content.persisted, '已显示新内容')).toBe('已显示新');
  });

  it('does not carry an unrelated prompt into a new answer', () => {
    expect(transferTypewriterProgress(
      { streamed: '请补充参数' }, 'streamed', 'persisted', '服务卡权益如下',
    )).toEqual({ streamed: '请补充参数' });
  });
});
