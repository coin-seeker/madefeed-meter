import { readdir, readFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { directory, parseJson, record, type SourceOptions } from '../aggregate'

type T3Homes = { readonly codex: string[]; readonly claude: string[] }

const homeSources = {
  codex: { driver: 'codex', envName: 'CODEX_HOME' },
  claude: { driver: 'claudeAgent', envName: 'CLAUDE_CONFIG_DIR' },
} as const

function expandHome(path: string, home: string): string {
  if (path === '~') return home
  return path.startsWith('~/') ? join(home, path.slice(2)) : path
}

// Any file-system refusal (missing, not a directory, no permission, a link
// loop) leaves that T3 Code path out: it must not fail the agent's own home.
function missingPath(error: unknown): boolean {
  return error instanceof Error && 'code' in error
}

async function existingDirs(paths: readonly string[]): Promise<string[]> {
  const dirs: string[] = []
  for (const path of paths) {
    try {
      if (await directory(path)) dirs.push(path)
    } catch (error) {
      if (!missingPath(error)) throw error
    }
  }
  return dirs
}

export async function t3StateDirs(options: SourceOptions): Promise<string[]> {
  const override = options.env?.['T3CODE_HOME']?.trim()
  const base = override
    ? expandHome(override, options.home)
    : join(options.home, '.t3')
  return existingDirs([join(base, 'userdata'), join(base, 'dev')])
}

export async function t3AntigravityRoots(
  options: SourceOptions,
): Promise<string[]> {
  const roots: string[] = []
  for (const state of await t3StateDirs(options)) {
    const parent = join(state, 'providers', 'antigravity')
    try {
      const children = await readdir(parent)
      const paths = children.map((child) =>
        join(parent, child, 'antigravity-acp', 'conversations'),
      )
      roots.push(...(await existingDirs(paths)))
    } catch (error) {
      if (!missingPath(error)) throw error
    }
  }
  return roots
}

function homePath(value: unknown, home: string): string[] {
  if (typeof value !== 'string' || value === '') return []
  const path = expandHome(value, home)
  return isAbsolute(path) ? [resolve(path)] : []
}

function parseSettings(value: unknown, home: string): T3Homes {
  const settings = record(value)
  const instances = Object.values(record(settings['providerInstances']))
  const providers = record(settings['providers'])
  const homes: T3Homes = { codex: [], claude: [] }

  for (const kind of ['codex', 'claude'] as const) {
    const { driver, envName } = homeSources[kind]
    const paths = homes[kind]
    for (const raw of instances) {
      const instance = record(raw)
      if (instance['driver'] !== driver) continue
      paths.push(...homePath(record(instance['config'])['homePath'], home))
      const environment = instance['environment']
      if (!Array.isArray(environment)) continue
      for (const rawEntry of environment) {
        const entry = record(rawEntry)
        if (entry['name'] === envName)
          paths.push(...homePath(entry['value'], home))
      }
    }
    paths.push(...homePath(record(providers[driver])['homePath'], home))
  }
  return homes
}

export async function t3Homes(options: SourceOptions): Promise<T3Homes> {
  const codex = new Set<string>()
  const claude = new Set<string>()
  for (const state of await t3StateDirs(options)) {
    try {
      const text = await readFile(join(state, 'settings.json'), 'utf8')
      const homes = parseSettings(parseJson(text), options.home)
      for (const path of homes.codex) codex.add(path)
      for (const path of homes.claude) claude.add(path)
    } catch (error) {
      if (!missingPath(error)) throw error
    }
  }
  return {
    codex: await existingDirs([...codex]),
    claude: await existingDirs([...claude]),
  }
}
