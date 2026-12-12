import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 20000,
    // Legacy x-user-id/x-workspace-id identity for the Phase-1 API tests; session tests opt out explicitly.
    env: { ACS_DEV_HEADER_AUTH: 'true' },
  },
});
