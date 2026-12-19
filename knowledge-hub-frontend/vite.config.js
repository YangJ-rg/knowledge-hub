import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig(({ mode }) => {
  const envDir = resolve(process.cwd(), '..');
  const env = loadEnv(mode, envDir, 'VITE_');
  const backendOrigin =
    process.env.VITE_BACKEND_ORIGIN ??
    env.VITE_BACKEND_ORIGIN ??
    'http://127.0.0.1:3000';

  return {
    envDir,
    resolve: { alias: process.env.VITEST ? [] : [{ find: /^element-plus$/, replacement: resolve('src/element.js') }] },
    plugins: [vue()],
    test: { environment: 'jsdom' },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/echarts')) return 'echarts';
            if (id.includes('node_modules/element-plus')) return 'element-plus';
            if (id.includes('node_modules/vue')) return 'vue';
          },
        },
      },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
      proxy: {
        '/api': {
          target: backendOrigin,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''),
        },
      },
    },
  };
});
