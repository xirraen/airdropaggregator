import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@pkg/shared/schemas': fileURLToPath(
        new URL('./packages/shared/src/schemas.ts', import.meta.url),
      ),
      '@pkg/shared': fileURLToPath(
        new URL('./packages/shared/src/index.ts', import.meta.url),
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['apps/web/test/**/*.test.ts'],
    clearMocks: true,
    restoreMocks: true,
  },
});
