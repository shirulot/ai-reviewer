import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@core': path.resolve(__dirname, 'packages/core'),
      '@adapters': path.resolve(__dirname, 'packages/adapters'),
      '@worker': path.resolve(__dirname, 'packages/analysis-worker'),
      '@renderer': path.resolve(__dirname, 'apps/desktop/renderer/src'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 20000,
  },
});
