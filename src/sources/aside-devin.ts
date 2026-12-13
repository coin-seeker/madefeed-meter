import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { directory, MeterError } from '../aggregate'
import type { UsageRow } from '../aggregate'
import { capped } from './row-cap'
import { sqlitePaths } from './sqlite-reader'
import { runSqliteWorker } from './sqlite-worker'

export async function subdirs(path: string) {
  if (!(await directory(path))) return []
  return (await readdir(path, { withFileTypes: true }))
    .filter((item) => item.isDirectory())
    .map((item) => join(path, item.name))
    .toSorted()
}

type Query = {
  readonly paths: readonly string[]
  readonly table: 'bayside_events' | 'message_nodes'
  readonly sql: string
}

function queryWorker(query: Query) {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const rows: Record<string, unknown>[] = []
  for (const path of query.paths) {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=200; BEGIN')
      if (
        db.prepare('SELECT 1 FROM sqlite_master WHERE name=?').get(query.table)
      )
        for (const row of db.prepare(query.sql).iterate()) rows.push(row)
    } finally {
      db.close()
    }
  }
  return { rows }
}

export async function projectedRows(query: Query, timeoutMs?: number) {
  const paths = await sqlitePaths(query.paths)
  if (!paths.length) return []
  const result = await runSqliteWorker(
    queryWorker,
    { ...query, paths },
    timeoutMs,
  )
  if ('error' in result) throw new MeterError('SQLite')
  return result.rows
}

export function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : ''
}

export function eventMs(value: unknown): number | undefined {
  const ms =
    typeof value === 'number'
      ? Math.floor(value < 1e12 ? value * 1000 : value)
      : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/i.test(
            text(value),
          )
        ? Date.parse(text(value))
        : NaN
  return ms > 0 && ms < 253402268400000 ? ms : undefined
}

export type Call = {
  readonly ms: number
  readonly row: UsageRow
  readonly key: string
}

export class Calls {
  private readonly seen = new Map<string | number, Call>()

  add(call: Call | undefined) {
    if (!call) return
    const key = call.key || this.seen.size
    const previous = this.seen.get(key)
    if (!previous || call.ms < previous.ms) this.seen.set(key, call)
  }

  result(sinceMs: number, failure: string) {
    const rows: UsageRow[] = []
    for (const call of this.seen.values())
      if (call.ms >= sinceMs) rows.push(call.row)
    return capped(rows, failure)
  }
}
