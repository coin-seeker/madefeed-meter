import { access, readdir, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { files } from '../aggregate'
import type { SourceOptions } from '../aggregate'
import type { WrapperTool } from '../tools'
import {
  children,
  expandHome,
  isDirectory,
  orcaClaudeHomes,
  orcaCodexHomes,
  orcaGuestRoot,
  orcaOpenCodeRoots,
  orcaUserDataDirs,
  unavailable,
} from './orca-roots'
import { t3Homes, t3StateDirs } from './t3-roots'

type Root = { readonly dir: string; readonly owner?: WrapperTool }
type OwnedRoot = { readonly dir: string; readonly owner: WrapperTool }

export function aoDataDir({ home, env }: SourceOptions) {
  const path = env?.['AO_DATA_DIR']?.trim()
  return path ? expandHome(path, home) : undefined
}

async function canonical(dir: string) {
  try {
    return await realpath(dir)
  } catch (error) {
    if (unavailable(error)) return undefined
    throw error
  }
}

async function readable(dir: string) {
  try {
    await access(dir, constants.R_OK | constants.X_OK)
    return isDirectory(dir)
  } catch (error) {
    if (unavailable(error)) return false
    throw error
  }
}

export async function wrapperBases(
  options: SourceOptions,
): Promise<OwnedRoot[]> {
  const { home, env } = options
  const path = (name: string) => expandHome(name, home)
  const ccs = env?.['CCS_DIR']?.trim()
  const ccsHome = env?.['CCS_HOME']?.trim()
  const cockpit = env?.['COCKPIT_TOOLS_DATA_DIR']?.trim()
  const ao = aoDataDir(options)
  const roaming = env?.['APPDATA']
  const candidates: readonly (readonly [WrapperTool, readonly string[]])[] = [
    ['orca', [...(await orcaUserDataDirs(options)), orcaGuestRoot(options)]],
    ['t3code', await t3StateDirs(options)],
    ['ccs', [ccs ? path(ccs) : join(ccsHome ? path(ccsHome) : home, '.ccs')]],
    [
      'ccr',
      [
        join(home, '.claude-code-router'),
        ...(roaming ? [join(roaming, 'claude-code-router')] : []),
      ],
    ],
    ['cmux', [join(home, '.codex-accounts'), join(home, '.subrouter')]],
    ['ao', [join(home, '.ao'), ...(ao ? [ao] : [])]],
    ['cockpit', [cockpit ? path(cockpit) : join(home, '.cockpit_tools')]],
  ]
  const bases: OwnedRoot[] = []
  for (const [owner, dirs] of candidates) {
    for (const dir of new Set(dirs))
      if (await isDirectory(dir)) bases.push({ dir, owner })
  }
  return bases
}

export async function ownerOf(root: string, bases: readonly OwnedRoot[]) {
  const dir = await canonical(root)
  if (!dir) return undefined
  for (const { dir: base, owner } of bases) {
    if (owner === 't3code') continue
    const realBase = await canonical(base)
    if (!realBase) continue
    const rest = relative(realBase, dir)
    if (rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest))
      return owner
  }
  return undefined
}

export async function presentWrappers(options: SourceOptions) {
  return new Set((await wrapperBases(options)).map(({ owner }) => owner))
}

async function candidatesAt(
  base: OwnedRoot,
  agent: 'claude' | 'codex',
): Promise<string[]> {
  const { dir, owner } = base
  switch (owner) {
    case 'ccs':
      return agent === 'claude'
        ? [
            ...(await children(join(dir, 'instances'))),
            ...(await children(join(dir, 'shared/context-groups'))),
          ]
        : children(join(dir, 'codex-instances'))
    case 'ccr':
      return (await children(join(dir, 'profiles'))).flatMap((profile) => [
        join(profile, agent),
        join(profile, 'custom', agent),
      ])
    case 'cmux': {
      if (basename(dir) === '.codex-accounts')
        return agent === 'claude'
          ? children(join(dir, 'claude'))
          : (await children(dir)).filter(
              (child) => basename(child) !== 'claude',
            )
      const shared = join(dir, 'codex/claude')
      return agent === 'claude' ? [shared, ...(await children(shared))] : []
    }
    case 'ao':
      return children(join(dir, 'agent-accounts', agent))
    case 'cockpit':
      return children(join(dir, 'instances', agent))
    case 'orca':
    case 't3code':
      return []
  }
}

async function homeCandidates(
  options: SourceOptions,
  agent: 'claude' | 'codex',
  bases: readonly OwnedRoot[],
) {
  const orca =
    agent === 'claude'
      ? await orcaClaudeHomes(options)
      : await orcaCodexHomes(options)
  const candidates = [...orca]
  for (const base of bases)
    candidates.push(...(await candidatesAt(base, agent)))
  return candidates
}

async function ownedRoots(
  candidates: readonly string[],
  bases: readonly OwnedRoot[],
) {
  const roots: OwnedRoot[] = []
  for (const dir of new Set(candidates)) {
    if (!(await readable(dir))) continue
    const owner = await ownerOf(dir, bases)
    if (owner) roots.push({ dir, owner })
  }
  return roots
}

export async function wrapperClaudeHomes(options: SourceOptions) {
  const bases = await wrapperBases(options)
  return ownedRoots(await homeCandidates(options, 'claude', bases), bases)
}

export async function wrapperCodexHomes(options: SourceOptions) {
  const bases = await wrapperBases(options)
  return ownedRoots(await homeCandidates(options, 'codex', bases), bases)
}

export async function wrapperOpenCodeRoots(options: SourceOptions) {
  return ownedRoots(
    await orcaOpenCodeRoots(options),
    await wrapperBases(options),
  )
}

export async function orderRoots(
  dirs: readonly string[],
  bases: readonly OwnedRoot[],
) {
  const plain: Root[] = []
  const owned: OwnedRoot[] = []
  for (const dir of new Set(dirs.filter(Boolean))) {
    const owner = await ownerOf(dir, bases)
    if (owner) {
      if (await readable(dir)) owned.push({ dir, owner })
    } else plain.push({ dir })
  }
  return { plain, owned }
}

export async function agentRoots(
  options: SourceOptions,
  agent: 'claude' | 'codex',
): Promise<Root[]> {
  const bases = await wrapperBases(options)
  const configured =
    options.env?.[agent === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME']
      ?.split(',')
      .filter(Boolean) ?? []
  const defaults =
    agent === 'claude' ? ['.claude', '.config/claude'] : ['.codex']
  const sourceDir = (dir: string) =>
    agent === 'claude' ? join(dir, 'projects') : dir
  const explicit = await orderRoots(
    [...defaults.map((dir) => join(options.home, dir)), ...configured].map(
      sourceDir,
    ),
    bases,
  )
  const discovered = await homeCandidates(options, agent, bases)
  const owned = discovered.map(sourceDir)
  const t3 = (await t3Homes(options))[agent].map(sourceDir)
  const extra = await orderRoots(t3, bases)
  // Re-evaluate Claude projects themselves: launchers may link them back to the plain home.
  const auto = await orderRoots(owned, bases)
  const autoPlain = []
  for (const root of auto.plain)
    if (await readable(root.dir)) autoPlain.push(root)
  return [
    ...explicit.plain,
    ...autoPlain,
    ...explicit.owned,
    ...auto.owned,
    ...extra.owned,
    ...extra.plain,
  ]
}

export async function* usageFiles(
  root: string,
  owner?: WrapperTool,
): AsyncGenerator<string> {
  if (!owner) {
    yield* files(root)
    return
  }
  const entries = await readdir(root, { withFileTypes: true }).catch(
    (error: unknown) => {
      if (unavailable(error)) return []
      throw error
    },
  )
  for (const entry of entries) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) yield* usageFiles(path, owner)
    else if (entry.isFile()) yield path
  }
}
