import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';
import AnswerText from './AnswerText.vue';

it('uses one paragraph gap for consecutive blank lines and keeps list lines together', () => {
  const wrapper = mount(AnswerText, { props: { compact: true, text: '\n概述\r\n \r\n\n1. 内容\n- 细节\n\n' } });
  expect(wrapper.findAll('p').map(line => line.text())).toEqual(['概述', '1. 内容', '- 细节']);
  expect(wrapper.findAll('.paragraph-start').map(line => line.text())).toEqual(['1. 内容']);
});

it('keeps blank lines in user input and fenced code', () => {
  expect(mount(AnswerText, { props: { text: 'A\n\nB' } }).findAll('p')).toHaveLength(3);
  const wrapper = mount(AnswerText, { props: { compact: true, progress: () => '~~~js\nA\n\nB\n~~~\n\n结论' } });
  expect(wrapper.findAll('p')).toHaveLength(6);
  expect(wrapper.get('.paragraph-start').text()).toBe('结论');
});
