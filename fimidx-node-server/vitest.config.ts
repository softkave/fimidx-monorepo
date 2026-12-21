import {prepareTestRunEnv} from 'fimidx-core/vitest/testRun';
import {defineConfig} from 'vitest/config';

// Each run owns a fresh Mongo DB and Redis key prefix.
const runEnv = prepareTestRunEnv({isolateMongoDb: true});

export default defineConfig({
  test: {
    // Integration tests share one MongoDB — run files sequentially to avoid races.
    fileParallelism: false,
    globalSetup: './vitest.setup.ts',
    env: runEnv,
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/cypress/**',
      '**/.{idea,git,cache,output,temp}/**',
      '**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*',
    ],
  },
});
