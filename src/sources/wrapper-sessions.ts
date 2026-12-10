import { join } from 'node:path'
import type { SourceOptions } from '../aggregate'
import type { WrapperTool } from '../tools'
import { orcaUserDataDirs } from './orca-roots'
import { t3StateDirs } from './t3-roots'
import { aoDataDir } from './wrapper-roots'
import { runSqliteWorker } from './sqlite-worker'

type Agent = 'claude' | 'codex' | 'opencode'
type Registry = {
  readonly path: string
  readonly owner: 'orca' | 'ao' | 't3code'
}
type Session = readonly [Agent, string, WrapperTool]

function readRegistries(registries: readonly Registry[]): Session[] {
  const sqlite: typeof import('node:sqlite') | undefined =
    process.getBuiltinModule('node:sqlite')
  if (!sqlite) return []
  const queries = {
    orca: `SELECT DISTINCT agent, provider_session_id AS id FROM provider_links
      WHERE wsl_distro = '' AND agent IN ('claude','codex','opencode','opencode2')`,
    ao: `SELECT DISTINCT b.harness AS agent, s.native_session_id AS id FROM usage_sources s
      JOIN usage_bindings b ON b.id = s.binding_id WHERE s.native_session_id <> ''`,
    t3code: `SELECT 'opencode' AS agent, json_extract(payload_json,'$.nativeThreadRef.nativeId') AS id
      FROM orchestration_v2_projection_provider_threads
      WHERE CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.driver') = 'opencode' ELSE 0 END`,
  }
  const sessions: Session[] = []
  for (const { path, owner } of registries) {
    try {
      const db = new sqlite.DatabaseSync(path, { readOnly: true })
      try {
        db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=200')
        for (const row of db.prepare(queries[owner]).all()) {
          const raw = row['agent']
          const agent =
            raw === 'claude-code'
              ? 'claude'
              : raw === 'opencode2'
                ? 'opencode'
                : raw
          if (
            (agent === 'claude' || agent === 'codex' || agent === 'opencode') &&
            typeof row['id'] === 'string' &&
            row['id']
          )
            sessions.push([agent, row['id'], owner])
        }
      } finally {
        db.close()
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error
    }
  }
  return sessions
}

export type WrapperSessions = Readonly<
  Record<Agent, ReadonlyMap<string, WrapperTool>>
>

export async function wrapperSessions(
  options: SourceOptions,
): Promise<WrapperSessions> {
  const maps = {
    claude: new Map<string, WrapperTool>(),
    codex: new Map<string, WrapperTool>(),
    opencode: new Map<string, WrapperTool>(),
  }
  try {
    const [orca, t3] = await Promise.all([
      orcaUserDataDirs(options),
      t3StateDirs(options),
    ])
    const customAo = aoDataDir(options)
    const ao = [join(options.home, '.ao/data'), ...(customAo ? [customAo] : [])]
    const registries: Registry[] = [
      ...orca.map((dir) => ({
        owner: 'orca' as const,
        path: join(dir, 'agent-hooks/agent-identities.db'),
      })),
      ...ao.map((dir) => ({ owner: 'ao' as const, path: join(dir, 'ao.db') })),
      ...t3.map((dir) => ({
        owner: 't3code' as const,
        path: join(dir, 'statev2.sqlite'),
      })),
    ]
    const { stat } = await import('node:fs/promises')
    const existing = (
      await Promise.all(
        registries.map(async (registry) =>
          (await stat(registry.path).then(
            (entry) => entry.isFile(),
            () => false,
          ))
            ? registry
            : undefined,
        ),
      )
    ).filter((registry) => registry !== undefined)
    if (existing.length === 0) return maps
    const result = await runSqliteWorker(readRegistries, existing)
    if (!('error' in result))
      for (const [agent, id, owner] of result) {
        if (!maps[agent].has(id)) maps[agent].set(id, owner)
      }
  } catch (error) {
    if (!(error instanceof Error)) throw error
  }
  return maps
}
