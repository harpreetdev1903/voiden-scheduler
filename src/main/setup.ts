import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

/** Pinned so a runner release can't change scheduled runs under the user. */
export const RUNNER_VERSION = '2.5.1'
const MIN_NODE = 20

const NO_NODE = `Schedules need Node.js ${MIN_NODE} or later. Install it from nodejs.org, then try again.`

const run = (bin: string, args: string[], opts: { timeout: number; env?: NodeJS.ProcessEnv }) =>
  new Promise<string>((resolve, reject) =>
    execFile(bin, args, { ...opts, windowsHide: true }, (err, stdout, stderr) => (err ? reject(new Error(stderr.trim() || err.message)) : resolve(stdout))))

export interface NodeInfo { node: string; path: string }

/**
 * Node and PATH as the user's terminal sees them. On macOS and Linux, apps opened from the Dock or
 * a launcher get a bare PATH, and nvm/fnm/volta are set up in shell rc files, so ask an
 * interactive login shell. Windows apps get the user's full PATH.
 */
export async function findNode(shell = process.env.SHELL || '/bin/sh'): Promise<NodeInfo> {
  let found: NodeInfo
  try {
    if (process.platform === 'win32') {
      const out = await run('where.exe', ['node'], { timeout: 20_000 })
      found = { node: out.split(/\r?\n/).map(l => l.trim()).find(l => /\.exe$/i.test(l)) ?? '', path: process.env.PATH ?? '' }
    } else {
      const out = await run(shell, ['-ilc', 'printf "\\n__VS__%s__VS__%s__VS__\\n" "$(command -v node)" "$PATH"'], { timeout: 20_000 })
      const m = /__VS__(.*?)__VS__(.*?)__VS__/.exec(out)
      found = { node: m?.[1] ?? '', path: m?.[2] ?? '' }
    }
  } catch {
    throw new Error(NO_NODE)
  }
  if (!isAbsolute(found.node)) throw new Error(NO_NODE)
  const major = parseInt(await run(found.node, ['-p', 'process.versions.node'], { timeout: 10_000 }).catch(() => '0'))
  if (major < MIN_NODE) throw new Error(`${NO_NODE} Found Node.js ${major || 'unknown'} at ${found.node}.`)
  return found
}

/** Installs @voiden/runner into dir (once per version) and returns its CLI script. */
export async function ensureRunner(dir: string, { node, path }: NodeInfo): Promise<string> {
  const pkg = join(dir, 'node_modules/@voiden/runner/package.json')
  const cli = join(dir, 'node_modules/@voiden/runner/dist/index.js')
  try {
    if (JSON.parse(readFileSync(pkg, 'utf8')).version === RUNNER_VERSION && existsSync(cli)) return cli
  } catch {}
  // Windows: npm is a .cmd, which Node won't start without a shell; run its JS entry with node instead.
  const [npm, ...npmArgs] = process.platform === 'win32'
    ? [node, join(dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js')]
    : [join(dirname(node), 'npm')]
  if (!existsSync(npmArgs[0] ?? npm)) throw new Error(`npm was not found next to ${node}. Reinstall Node.js from nodejs.org, then try again.`)
  try {
    await run(npm, [...npmArgs, 'install', '--prefix', dir, `@voiden/runner@${RUNNER_VERSION}`, '--no-audit', '--no-fund', '--loglevel=error'], {
      timeout: 5 * 60_000,
      env: { ...process.env, PATH: path },
    })
  } catch (e) {
    throw new Error(`Could not install the Voiden runner: ${(e as Error).message}`)
  }
  return cli
}
