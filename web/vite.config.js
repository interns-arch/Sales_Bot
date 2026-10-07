import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

// Built into the server's public folder and committed, so the Docker image on
// the (small) EC2 box never compiles React: `npm run build` here, then deploy.
export default defineConfig({
  base: '/app/',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  build: { outDir: '../src/console/public/app', emptyOutDir: true, chunkSizeWarningLimit: 900 },
  server: { proxy: { '/api': 'http://localhost:3010', '/login': 'http://localhost:3010', '/logout': 'http://localhost:3010', '/dashboard/xlsx.js': 'http://localhost:3010' } },
});
