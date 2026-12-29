#!/usr/bin/env node
// UI part → dist/voiden-scheduler.js. React comes from the host (window.__voiden_shims__),
// same approach as voiden/plugins/voiden-rest-api/build.mjs.
import { build } from 'vite'
import { readFileSync, writeFileSync, copyFileSync } from "fs"

const manifest = JSON.parse(readFileSync('./manifest.json', 'utf8'))

// Voiden's installer rewrites any quoted "react" / "react/jsx-runtime" string in main.js
// (rewriteBareImports), shim lookups included — so reach React by property access only and
// build the JSX runtime from createElement.
const SHIMS = {
  'react': `const _s=window.__voiden_shims__.react;export default _s;`,
  'react/jsx-runtime': `const R=window.__voiden_shims__.react;const j=(t,p,k)=>R.createElement(t,k===undefined?p:{...p,key:k});export const jsx=j;export const jsxs=j;export const Fragment=R.Fragment;`,
}

function shimPlugin() {
  return {
    name: 'voiden-shims',
    enforce: 'pre',
    resolveId(id) {
      if (id in SHIMS) return { id: `\0shim:${id}`, syntheticNamedExports: 'default' }
      return null
    },
    load(id) {
      return id.startsWith('\0shim:') ? SHIMS[id.slice('\0shim:'.length)] : null
    },
  }
}

await build({
  configFile: false,
  plugins: [shimPlugin()],
  esbuild: { jsx: 'automatic' },
  build: {
    lib: { entry: './src/ui/plugin.tsx', formats: ['es'], fileName: () => `${manifest.id}.js` },
    outDir: 'dist',
    emptyOutDir: true,
    minify: true,
    sourcemap: false,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  logLevel: 'warn',
})

// Header added after minify so it survives verbatim; the loader reads both exports.
const out = `./dist/${manifest.id}.js`
writeFileSync(out, `export const __voiden_bundle_version__=2;\nexport const __voiden_manifest__=${JSON.stringify(manifest)};\n${readFileSync(out, "utf8")}`)
copyFileSync("./manifest.json", "./dist/manifest.json")
