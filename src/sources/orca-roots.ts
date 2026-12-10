import { readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { directory } from '../aggregate'
import type { SourceOptions } from '../aggregate'

// Any file-system refusal (missing, not a directory, no permission, a link
// loop) leaves that Orca directory out: it must not fail the agent's own home.
export function unavailable(error: unknown): boolean {
  return error instanceof Error && 'code' in error
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return await directory(path)
  } catch (error) {
    if (unavailable(error)) return false
    throw error
  }
}

export async function children(dir: string): Promise<string[]> {
  try {
    const paths: string[] = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (
        entry.isDirectory() ||
        (entry.isSymbolicLink() && (await isDirectory(path)))
      ) {
        paths.push(path)
      }
    }
    return paths
  } catch (error) {
    if (unavailable(error)) return []
    throw error
  }
}

export async function existingDirs(
  candidates: readonly string[],
): Promise<string[]> {
  const dirs = new Map<string, string>()
  for (const path of candidates) {
    const key = resolve(path)
    if (!dirs.has(key) && (await isDirectory(path))) dirs.set(key, path)
  }
  return [...dirs.values()].toSorted()
}

export function expandHome(path: string, home: string): string {
  if (path === '~') return home
  return path.startsWith('~/') ? join(home, path.slice(2)) : path
}

export async function orcaUserDataDirs(
  options: SourceOptions,
): Promise<string[]> {
  const { home, env } = options
  const override = env?.['ORCA_USER_DATA_PATH']?.trim()
  if (override) return existingDirs([expandHome(override, home)])
  return existingDirs([
    join(home, 'Library/Application Support/orca'),
    join(env?.['XDG_CONFIG_HOME'] || join(home, '.config'), 'orca'),
    join(
      env?.['APPDATA'] || join(env?.['USERPROFILE'] || home, 'AppData/Roaming'),
      'orca',
    ),
  ])
}

export function orcaGuestRoot(options: SourceOptions): string {
  return join(options.home, '.local/share/orca')
}

async function accountDirs(
  roots: readonly string[],
  parent: string,
  leaf: string,
): Promise<string[]> {
  const paths: string[] = []
  for (const root of roots) {
    for (const account of await children(join(root, parent))) {
      paths.push(join(account, leaf))
    }
  }
  return paths
}

export async function orcaCodexHomes(
  options: SourceOptions,
): Promise<string[]> {
  const userData = await orcaUserDataDirs(options)
  const runtimes = userData.map((root) => join(root, 'codex-runtime-home/home'))
  const accounts = await accountDirs(
    [...userData, orcaGuestRoot(options)],
    'codex-accounts',
    'home',
  )
  return existingDirs([...runtimes, ...accounts])
}

export async function orcaClaudeHomes(
  options: SourceOptions,
): Promise<string[]> {
  const userData = await orcaUserDataDirs(options)
  const profiles = await accountDirs(
    [...userData, orcaGuestRoot(options)],
    'claude-profiles',
    'home',
  )
  return existingDirs(profiles)
}

export async function orcaOpenCodeRoots(
  options: SourceOptions,
): Promise<string[]> {
  const userData = await orcaUserDataDirs(options)
  const accounts = await accountDirs(
    userData,
    'managed-data-accounts/opencode',
    'data/opencode',
  )
  return existingDirs(accounts)
}
