import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const BACKEND_PORT = Number(process.env.AGENT_SHELL_BACKEND_PORT ?? 5181);
const FRONTEND_PORT = Number(process.env.AGENT_SHELL_FRONTEND_PORT ?? 5180);
const HOST_OVERRIDE = process.env.AGENT_SHELL_HOST;
const HOST = HOST_OVERRIDE ?? 'localhost';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    port: FRONTEND_PORT,
    strictPort: true,
    host: HOST,
    // Only relax Vite's built-in Host-header validation when the operator
    // has explicitly opted into remote/proxied access via AGENT_SHELL_HOST.
    // In the default (`localhost`) path we keep Vite's defaults so DNS-rebinding
    // protection still applies. With the override set, `allowedHosts: true`
    // accepts any Host header (Coder URL mapping, ngrok, etc.).
    ...(HOST_OVERRIDE ? { allowedHosts: true as const } : {}),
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
