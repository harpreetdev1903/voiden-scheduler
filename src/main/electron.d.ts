// Only what this plugin uses; Electron itself is provided by the host app at runtime.
declare module 'electron' {
  export const app: { getPath(name: 'userData' | 'exe'): string }
}

// The launcher (src/main/runjob.ts), bundled on its own and embedded as text by build-main.mjs.
declare module 'virtual:run-job' {
  const source: string
  export default source
}
