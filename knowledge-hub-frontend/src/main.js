import { createApp } from 'vue';
import * as components from './element';
import 'element-plus/dist/index.css';
import App from './App.vue';
import './styles.css';
import { installAuthFetchInterceptor, restoreAuthSession } from './lib/auth.js';

installAuthFetchInterceptor();
await restoreAuthSession();
const app = createApp(App);
for (const [name, component] of Object.entries(components)) {
  if (name === 'ElLoading') app.use(component);
  else if (name !== 'ElMessage' && name !== 'ElMessageBox') app.component(name, component);
}
app.mount('#app');
