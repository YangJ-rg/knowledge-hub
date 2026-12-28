<script setup>
import { Globe } from '@lucide/vue';
import { locale, setLocale, t } from '../i18n';
</script>

<template>
  <button
    type="button"
    class="language-switch"
    :lang="locale === 'zh-CN' ? 'en' : 'zh-CN'"
    :aria-label="t('core.switch')"
    @click="setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')"
  >
    <Globe :size="17" aria-hidden="true" />
    <span>{{ t('core.switch') }}</span>
    <span class="short-language">{{ t('core.shortSwitch') }}</span>
  </button>
</template>

<style scoped>
button.language-switch {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 44px;
  min-height: 44px;
  padding: 0 9px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #344054;
  font-size: 14px;
  font-weight: 500;
  line-height: 1.5;
  cursor: pointer;
}
button.language-switch:hover {
  color: #165dd1;
  background: #e6f0ff;
}
button.language-switch:focus-visible {
  outline: 2px solid #236dea;
  outline-offset: 2px;
}
.short-language { display: none; }
@media (max-width: 420px) {
  .language-switch span:first-of-type { display: none; }
  .short-language { display: inline; }
}
</style>
