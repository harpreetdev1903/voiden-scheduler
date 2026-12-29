// Same exclusions as @voiden/runner: runtime ($req/$res), faker, and process.* variables
// are resolved during the run, not from the environment.
const isRuntime = (name: string) =>
  /^\$(req|res|faker)(\.|$)/.test(name) || name.startsWith('process.')

export function findVariables(text: string): string[] {
  const names = new Set<string>()
  for (const m of text.matchAll(/\{\{([^}]+)\}\}/g)) {
    const name = m[1].trim()
    if (name && !isRuntime(name)) names.add(name)
  }
  return [...names].sort()
}

/** Project-relative paths a .void file links to (linkedFile / linkedBlock `originalFile`). */
export function findLinkedFiles(text: string): string[] {
  const paths = new Set<string>()
  for (const block of text.matchAll(/^```void\n([\s\S]*?)^```/gm)) {
    for (const m of block[1].matchAll(/^\s*originalFile:\s*["']?([^"'\n]+?)["']?\s*$/gm)) paths.add(m[1])
  }
  return [...paths]
}
