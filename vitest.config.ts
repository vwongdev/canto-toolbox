import { defineConfig } from 'vitest/config';

// Claude Code sets CLAUDECODE; agent runs drop the expected-error logs and
// slow-test lines that otherwise fill their context on every run.
const agentRun = Boolean(process.env.CLAUDECODE);

export default defineConfig({
  test: {
    environment: 'node',
    silent: agentRun,
    slowTestThreshold: agentRun ? Infinity : 300,
    setupFiles: ['./src/__tests__/setup.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', 'dictionaries/**', '.workflows/**', '.claude/**', '.claire/**', '.direnv/**', 'e2e/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts', 'build-tools/**/*.ts'],
      exclude: ['**/__tests__/**', '**/*.d.ts', 'src/__tests__/setup.ts'],
      // A floor a few points under the current figures: it fails CI when tests
      // are lost, not when one change moves the numbers slightly.
      thresholds: {
        statements: 80,
        branches: 76,
        functions: 80,
        lines: 82,
      },
    },
  },
});
