import { defineConfig } from 'vitest/config';

// GitHub Pages serves the app from /<repo-name>/. Override with BASE_PATH if the repo is renamed.
export default defineConfig({
  base: process.env.BASE_PATH ?? '/roadtrip-hybrid-planner/',
  test: { globals: true, environment: 'node', include: ['tests/**/*.test.ts'] },
});
