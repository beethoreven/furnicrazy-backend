import { defineConfig } from 'vitest/config';

// Whole matches are played here, which takes a busy computer longer than the usual five seconds.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 30_000 } });
