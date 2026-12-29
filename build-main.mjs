#!/usr/bin/env node
// Electron main-process part → dist/voiden-scheduler-main.cjs (CJS, default export = factory).
// The launcher launchd runs (src/main/runjob.ts) is bundled first and embedded as text, because
// the plugin zip only carries the main bundle; the plugin writes it out on load.
import { build } from 'esbuild'

const launcher = await build({
  entryPoints: ['src/main/runjob.ts'],
  write: false,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  minify: true,
  logLevel: 'warning',
})

await build({
  entryPoints: ['src/main/index.ts'],
  outfile: 'dist/voiden-scheduler-main.cjs',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  external: ['electron'],
  minify: true,
  logLevel: 'warning',
  plugins: [{
    name: 'run-job',
    setup(b) {
      b.onResolve({ filter: /^virtual:run-job$/ }, () => ({ path: 'run-job', namespace: 'virtual' }))
      b.onLoad({ filter: /.*/, namespace: 'virtual' }, () => ({ contents: launcher.outputFiles[0].text, loader: 'text' }))
    },
  }],
})
