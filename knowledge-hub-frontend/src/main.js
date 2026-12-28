import { createApp, watchEffect } from 'vue';
import { provideGlobalConfig } from 'element-plus/es/components/config-provider/index.mjs';
import zh from 'element-plus/es/locale/lang/zh-cn.mjs';
import en from 'element-plus/es/locale/lang/en.mjs';
import { locale, t } from './i18n';
import * as components from './element';
import 'element-plus/dist/index.css';
import App from './App.vue';
import './styles.css';
import { installAuthFetchInterceptor, restoreAuthSession } from './lib/auth.js';

watchEffect(() => {
  document.documentElement.lang = locale.value === 'en-US' ? 'en' : 'zh-CN';
});
document.title = t('core.brand');

installAuthFetchInterceptor();
await restoreAuthSession();
const app = createApp(App);
app.config.globalProperties.$t = t;
// Programmatic dialogs and components both read this reactive locale.
provideGlobalConfig({
  get locale() { return locale.value === 'en-US' ? en : zh; },
}, app, true);
for (const [name, component] of Object.entries(components)) {
  if (name === 'ElLoading') app.use(component);
  else if (name !== 'ElMessage' && name !== 'ElMessageBox') app.component(name, component);
}
app.mount('#app');
