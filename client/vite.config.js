import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev, the API + WebSocket server runs on :8080; Vite proxies to it so the client
// always talks to its own origin (same as production, where Express serves the build).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/ws': { target: 'ws://localhost:8080', ws: true },
    },
  },
});
