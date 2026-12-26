import { defineConfig } from 'vitest/config';

// The live suite: real Arcane with Docker and a Gitea server (tests/live/compose.yaml).
export default defineConfig({
  test: { include: ['tests/live/*.test.ts'], testTimeout: 300_000, hookTimeout: 300_000, fileParallelism: false },
});
