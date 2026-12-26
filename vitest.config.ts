import { defineConfig } from 'vitest/config';

// The quick suite: everything against a stand-in Arcane. The live suite has its own config.
export default defineConfig({ test: { include: ['tests/*.test.ts'] } });
