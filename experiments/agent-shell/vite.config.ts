import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const BACKEND_PORT = Number(process.env.AGENT_SHELL_BACKEND_PORT ?? 5181);
const FRONTEND_PORT = Number(process.env.AGENT_SHELL_FRONTEND_PORT ?? 5180);

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    port: FRONTEND_PORT,
    strictPort: true,
    proxy: {
      '/api': {
        target: `http://localhost:${BACKEND_PORT}`,
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
});
