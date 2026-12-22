import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const prodCspPlugin = {
  name: 'inject-prod-csp',
  transformIndexHtml(html: string, ctx: { bundle?: unknown }) {
    if (!ctx.bundle) return html;
    const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self';" />`;
    return html.replace('</head>', `    ${cspMeta}\n  </head>`);
  },
};

export default defineConfig({
  root: path.resolve(__dirname, 'apps/desktop/renderer'),
  base: './',
  plugins: [react(), tailwindcss(), prodCspPlugin],
  resolve: {
    alias: {
      '@core': path.resolve(__dirname, 'packages/core'),
      '@renderer': path.resolve(__dirname, 'apps/desktop/renderer/src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
  },
});
