import { defineConfig } from 'vite';

export default defineConfig({
  base: '/canvas/',
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:3000',
      '/files': 'http://127.0.0.1:3000',
      '/settings.html': 'http://127.0.0.1:3000',
    },
  },
});
