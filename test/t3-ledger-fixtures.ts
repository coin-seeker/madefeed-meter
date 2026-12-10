import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/** The T3 Code tables the reader joins, as migration 055 creates them. */
const schema = `CREATE TABLE orchestration_v2_projection_provider_threads (
  provider_thread_id TEXT PRIMARY KEY, thread_id TEXT, owner_node_id TEXT,
  provider TEXT NOT NULL, provider_session_id TEXT, status TEXT NOT NULL,
  first_run_ordinal INTEGER, last_run_ordinal INTEGER, updated_at TEXT NOT NULL,
  payload_json TEXT NOT NULL);
CREATE TABLE orchestration_v2_projection_provider_turns (
  provider_turn_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
  provider_thread_id TEXT NOT NULL, node_id TEXT NOT NULL, run_attempt_id TEXT,
  ordinal INTEGER NOT NULL, status TEXT NOT NULL, started_at TEXT,
  completed_at TEXT, payload_json TEXT NOT NULL)`

export type LedgerThread = {
  readonly id: string
  readonly driver?: string
  readonly nativeId?: string
  /** Stored instead of the encoded payload, to model a damaged row. */
  readonly raw?: string
}
export type LedgerUsage = {
  readonly usageStatus?: string
  readonly inputTokens?: number
  readonly outputTokens?: number
  readonly cachedInputTokens?: number
  readonly cacheCreationTokens?: number
  readonly reasoningTokens?: number
  readonly models?: readonly string[]
}
export type LedgerTurnRow = {
  readonly id: string
  readonly thread: string
  readonly nativeId?: string
  readonly completedAt?: string | null
  readonly startedAt?: string | null
  /** Column values; default to the payload's. */
  readonly completedColumn?: string | null
  readonly startedColumn?: string | null
  readonly usage?: LedgerUsage
  readonly model?: string
  readonly raw?: string
}

const ref = (nativeId: string | undefined) =>
  nativeId === undefined
    ? null
    : { driver: 'antigravity', nativeId, strength: 'strong' }

export function t3Ledger(
  path: string,
  threads: readonly LedgerThread[],
  turns: readonly LedgerTurnRow[],
) {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec(schema)
    const thread = db.prepare(
      'INSERT INTO orchestration_v2_projection_provider_threads VALUES (?,?,?,?,?,?,?,?,?,?)',
    )
    for (const row of threads) {
      const driver = row.driver ?? 'antigravity'
      thread.run(
        row.id,
        'app-thread',
        null,
        driver,
        `session-${row.id}`,
        'idle',
        null,
        null,
        '2026-11-15T00:00:00.000Z',
        row.raw ??
          JSON.stringify({
            id: row.id,
            driver,
            providerInstanceId: driver,
            nativeThreadRef: ref(row.nativeId),
          }),
      )
    }
    const turn = db.prepare(
      'INSERT INTO orchestration_v2_projection_provider_turns VALUES (?,?,?,?,?,?,?,?,?,?)',
    )
    for (const [ordinal, row] of turns.entries()) {
      const completedAt = row.completedAt ?? null
      const startedAt = row.startedAt ?? null
      turn.run(
        row.id,
        'app-thread',
        row.thread,
        'node',
        null,
        ordinal + 1,
        'completed',
        row.startedColumn === undefined ? startedAt : row.startedColumn,
        row.completedColumn === undefined ? completedAt : row.completedColumn,
        row.raw ??
          JSON.stringify({
            id: row.id,
            providerThreadId: row.thread,
            ...(row.nativeId === undefined
              ? {}
              : { nativeThreadRef: ref(row.nativeId) }),
            status: 'completed',
            startedAt,
            completedAt,
            ...(row.usage
              ? {
                  turnTokenUsage: {
                    usageScope: 'main_agent',
                    usageStatus: 'complete',
                    hasSubagents: false,
                    ...row.usage,
                  },
                }
              : {}),
            ...(row.model === undefined ? {} : { model: row.model }),
          }),
      )
    }
  } finally {
    db.close()
  }
}
