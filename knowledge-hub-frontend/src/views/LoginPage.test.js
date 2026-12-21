import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { expect, it } from 'vitest';
import LoginPage from './LoginPage.vue';

it('keeps a single brand and switches between the two forms with the footer link', async () => {
  const original = window.location.hash;
  window.location.hash = '/login';
  const wrapper = mount(LoginPage, { global: { stubs: { ElIcon: true } } });
  try {
    expect(wrapper.text().match(/企业智能知识库系统/g)).toHaveLength(1);
    expect(wrapper.get('h1').text()).toBe('欢迎回来');
    expect(wrapper.findAll('.login-input-wrap')).toHaveLength(2);
    await wrapper.get('.password-toggle').trigger('click');
    expect(wrapper.get('#auth-password').attributes('type')).toBe('text');
    await wrapper.get('.password-toggle').trigger('click');
    expect(wrapper.get('#auth-password').attributes('type')).toBe('password');
    for (const [path, fields] of [['/register', 5], ['/login', 2]]) {
      await wrapper.get('.login-register button').trigger('click');
      expect(window.location.hash).toBe('#' + path);
      window.dispatchEvent(new Event('hashchange'));
      await nextTick();
      expect(wrapper.findAll('.login-input-wrap')).toHaveLength(fields);
      expect(wrapper.findAll('label[for]')).toHaveLength(fields);
    }
  } finally {
    wrapper.unmount();
    window.location.hash = original;
  }
});
