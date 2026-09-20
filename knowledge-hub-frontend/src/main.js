import { createApp } from 'vue';
import ElementPlus from 'element-plus';
import 'element-plus/dist/index.css';
import App from './App.vue';
import './styles.css';
import { installAuthFetchInterceptor, restoreAuthSession } from './lib/auth.js';

installAuthFetchInterceptor();
await restoreAuthSession();
createApp(App).use(ElementPlus).mount('#app');
