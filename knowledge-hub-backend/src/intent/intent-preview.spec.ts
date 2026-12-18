import { orderedIntentPreview } from './intent-preview';
import { pairWorkPlan } from './pair-work-plan';

function setup() {
  const emit = jest.fn();
  const redactSecrets = jest.fn((s: string) => s);
  const push = orderedIntentPreview(
    pairWorkPlan('张三和李四分别负责什么')!,
    { redactSecrets },
    emit,
  );
  return { push, emit, redactSecrets };
}

it('buffers the second response and streams the first before completion', () => {
  const { push, emit, redactSecrets } = setup();
  push('t2', '负责设计[1]', true);
  expect(emit).not.toHaveBeenCalled();
  push('t1', '负责开发[1', false);
  expect(emit).toHaveBeenCalledWith('张三的工作内容\n负责开发');
  push('t1', '负责开发[1]', true);
  expect(emit).toHaveBeenLastCalledWith(
    '张三的工作内容\n负责开发\n\n李四的工作内容\n负责设计',
  );
  expect(redactSecrets).toHaveBeenCalledTimes(3);
});

it('withholds partial tokens, credentials and later sections until safe', () => {
  const { push, emit } = setup();
  push('t1', '负责测试 sk-abcd', false);
  push('t1', '负责测试 token=123456789', false);
  push('t2', '负责设计', true);
  expect(emit.mock.calls).toEqual([['张三的工作内容\n负责测试']]);
});
