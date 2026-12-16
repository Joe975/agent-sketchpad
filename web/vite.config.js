import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = process.env.SKETCHPAD_BACKEND ?? 'http://127.0.0.1:8830';

export default defineConfig({
  plugins: [react()],
  build: {
    // Older tablet Chrome; Excalidraw needs ES2020 anyway.
    target: 'es2020',
    chunkSizeWarningLimit: 4000,
  },
  server: {
    host: true,
    proxy: {
      '/api': backend,
      '/pair': backend,
      '/ws': { target: backend.replace('http', 'ws'), ws: true },
    },
  },
});
