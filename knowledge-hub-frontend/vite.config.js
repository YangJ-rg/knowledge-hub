import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const backendOrigin = process.env.VITE_BACKEND_ORIGIN ?? 'http://127.0.0.1:3000';

export default defineConfig({
  plugins: [vue()],
  test: { environment: 'jsdom' },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/mermaid')) return 'mermaid';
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
});
