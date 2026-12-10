import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SourceOptions } from '../aggregate'
import { kstDateOf } from '../kst'
import type { AgyTotal } from './agy-merge'
import { runSqliteWorker } from './sqlite-worker'
import { t3StateDirs } from './t3-roots'

export type LedgerInput = { readonly paths: readonly string[] }
export type LedgerTurn = {
  readonly conversation: string
  readonly ms: number
  readonly model: string
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly reasoning: number
}
export type LedgerResult =
  | { readonly turns: readonly LedgerTurn[] }
  | { readonly error: true }

// Serialized into a worker; runtime dependencies must stay inside this function.
export function t3LedgerWorker(input: LedgerInput): LedgerResult {
  const turnColumns = [
    'provider_turn_id',
    'provider_thread_id',
    'started_at',
    'completed_at',
    'payload_json',
  ]
  const threadColumns = ['provider_thread_id', 'payload_json']
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
  const parse = (text: unknown) => {
    if (typeof text !== 'string') return undefined
    try {
      const value: unknown = JSON.parse(text)
      return isRecord(value) ? value : undefined
    } catch (error) {
      if (error instanceof SyntaxError) return undefined
      throw error
    }
  }
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
      ? value
      : undefined
  const nativeId = (payload: Record<string, unknown>) => {
    const ref = payload['nativeThreadRef']
    const id = isRecord(ref) ? ref['nativeId'] : undefined
    return typeof id === 'string' && id ? id : undefined
  }
  const firstTime = (values: readonly unknown[]) => {
    for (const value of values) {
      const ms = typeof value === 'string' ? Date.parse(value) : NaN
      if (Number.isFinite(ms)) return ms
    }
    return undefined
  }
  try {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const turns: LedgerTurn[] = []
    const seen = new Set<string>()
    for (const path of input.paths) {
      const db = new DatabaseSync(path, { readOnly: true })
      try {
        db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=200')
        const columns = (table: string) =>
          new Set(
            db
              .prepare(`PRAGMA table_info(${table})`)
              .all()
              .map((row) => row['name']),
          )
        const turnTable = columns('orchestration_v2_projection_provider_turns')
        const threadTable = columns(
          'orchestration_v2_projection_provider_threads',
        )
        // Another T3 Code version: its layout is unknown, so nothing is counted from it.
        if (
          !turnColumns.every((name) => turnTable.has(name)) ||
          !threadColumns.every((name) => threadTable.has(name))
        )
          continue
        // json_valid keeps one malformed thread payload from failing the whole query.
        const query =
          db.prepare(`SELECT t.provider_turn_id AS id, t.started_at AS started,
          t.completed_at AS completed, t.payload_json AS turn, th.payload_json AS thread
          FROM orchestration_v2_projection_provider_turns t
          JOIN orchestration_v2_projection_provider_threads th
            ON th.provider_thread_id = t.provider_thread_id
          WHERE CASE WHEN json_valid(th.payload_json)
            THEN json_extract(th.payload_json, '$.driver') END = 'antigravity'`)
        for (const row of query.iterate()) {
          const id = row['id']
          const turn = parse(row['turn'])
          const thread = parse(row['thread'])
          if (typeof id !== 'string' || seen.has(id) || !turn || !thread)
            continue
          const usage = turn['turnTokenUsage']
          if (
            !isRecord(usage) ||
            (usage['usageStatus'] !== 'complete' &&
              usage['usageStatus'] !== 'partial')
          )
            continue
          // Input includes cache reads and writes; output includes reasoning.
          const inputTokens = count(usage['inputTokens'])
          const output = count(usage['outputTokens'])
          const conversation = nativeId(turn) ?? nativeId(thread)
          const ms = firstTime([
            turn['completedAt'],
            row['completed'],
            turn['startedAt'],
            row['started'],
          ])
          if (
            inputTokens === undefined ||
            output === undefined ||
            inputTokens + output === 0 ||
            conversation === undefined ||
            ms === undefined
          )
            continue
          const cacheRead = Math.min(
            count(usage['cachedInputTokens']) ?? 0,
            inputTokens,
          )
          const cacheWrite = Math.min(
            count(usage['cacheCreationTokens']) ?? 0,
            inputTokens - cacheRead,
          )
          const models = usage['models']
          const reported = Array.isArray(models) ? models[0] : undefined
          const model = [turn['model'], reported].find(
            (value) => typeof value === 'string' && value !== '',
          )
          seen.add(id)
          turns.push({
            conversation,
            ms,
            model: typeof model === 'string' ? model : 'agy',
            input: inputTokens - cacheRead - cacheWrite,
            output,
            cacheRead,
            cacheWrite,
            reasoning: Math.min(count(usage['reasoningTokens']) ?? 0, output),
          })
        }
      } finally {
        db.close()
      }
    }
    return { turns }
  } catch (error) {
    if (error instanceof Error) return { error: true }
    throw error
  }
}

async function regularFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ENOENT' || error.code === 'ENOTDIR')
    )
      return false
    throw error
  }
}

/**
 * Antigravity turns T3 Code recorded itself, for conversations whose own
 * database holds no usage (`stems` names the ones that do).
 */
export async function readT3Ledger(
  options: SourceOptions,
  stems: ReadonlySet<string>,
): Promise<
  { readonly totals: readonly AgyTotal[] } | { readonly error: true }
> {
  if (options.env?.['ANTIGRAVITY_DATA_DIR'] !== undefined) return { totals: [] }
  const paths: string[] = []
  for (const state of await t3StateDirs(options)) {
    const path = join(state, 'statev2.sqlite')
    if (await regularFile(path)) paths.push(path)
  }
  if (paths.length === 0) return { totals: [] }
  const result = await runSqliteWorker(t3LedgerWorker, { paths })
  if ('error' in result) return result
  const daily = new Map<string, AgyTotal>()
  for (const turn of result.turns) {
    if (turn.ms < options.sinceMs || stems.has(turn.conversation)) continue
    const date = kstDateOf(turn.ms)
    const key = JSON.stringify([date, turn.model])
    const prior = daily.get(key)
    daily.set(key, [
      date,
      turn.model,
      (prior?.[2] ?? 0) +
        turn.input +
        turn.output +
        turn.cacheRead +
        turn.cacheWrite,
      (prior?.[3] ?? 0) + turn.input,
      (prior?.[4] ?? 0) + turn.output,
      (prior?.[5] ?? 0) + turn.cacheRead,
      (prior?.[6] ?? 0) + turn.cacheWrite,
      (prior?.[7] ?? 0) + turn.reasoning,
    ])
  }
  return { totals: [...daily.values()] }
}
