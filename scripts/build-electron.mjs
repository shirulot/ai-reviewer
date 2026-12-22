import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';

const rootDir = process.cwd();
const outDir = path.join(rootDir, 'dist-electron');
fs.mkdirSync(outDir, { recursive: true });

const sharedConfig = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  sourcemap: true,
  external: ['electron', 'node:sqlite', 'typescript'],
  alias: {
    '@core': path.join(rootDir, 'packages/core'),
    '@adapters': path.join(rootDir, 'packages/adapters'),
    '@worker': path.join(rootDir, 'packages/analysis-worker'),
  },
};

const buildTargets = [
  {
    ...sharedConfig,
    entryPoints: [path.join(rootDir, 'apps/desktop/main/index.ts')],
    outfile: path.join(outDir, 'main/index.cjs'),
  },
  {
    ...sharedConfig,
    entryPoints: [path.join(rootDir, 'apps/desktop/preload/index.ts')],
    outfile: path.join(outDir, 'preload/index.cjs'),
  },
  {
    ...sharedConfig,
    entryPoints: [path.join(rootDir, 'packages/adapters/storage/dbWorker.ts')],
    outfile: path.join(outDir, 'workers/dbWorker.cjs'),
  },
  {
    ...sharedConfig,
    entryPoints: [path.join(rootDir, 'packages/analysis-worker/analysisWorker.ts')],
    outfile: path.join(outDir, 'workers/analysisWorker.cjs'),
  },
];

async function run() {
  const isWatch = process.argv.includes('--watch');
  if (isWatch) {
    const contexts = await Promise.all(buildTargets.map((cfg) => esbuild.context(cfg)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('[build-electron] watching main, preload, and dbWorker...');
    return;
  }

  await Promise.all(buildTargets.map((cfg) => esbuild.build(cfg)));
  console.log('[build-electron] built main, preload, and dbWorker successfully.');
}

run().catch((err) => {
  console.error('[build-electron] build failed:', err);
  process.exit(1);
});
