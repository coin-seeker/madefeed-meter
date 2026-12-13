import type {
  SqliteReaderInput,
  SqliteReaderResult,
  SqliteTotal,
} from './sqlite-reader'

export function mimoWorker(input: SqliteReaderInput): SqliteReaderResult {
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const snapshots = new Map<
    string,
    { readonly ms: number; readonly row: SqliteTotal }
  >()
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0
      ? value
      : 0
  const text = (value: unknown) =>
    typeof value === 'string' ? value.trim() : ''
  for (const path of input.paths) {
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=200')
      const numeric = (field: string) =>
        `CASE WHEN json_type(data,'${field}') IN ('integer','real') THEN json_extract(data,'${field}') END`
      const query = db.prepare(`SELECT json_extract(data,'$.id') AS message_id,
        json_extract(data,'$.modelID') AS model,json_extract(data,'$.providerID') AS provider,
        ${numeric('$.time.created')} AS created,${numeric('$.time.completed')} AS completed,${numeric('$.tokens.total')} AS total,
        ${numeric('$.tokens.input')} AS fresh,${numeric('$.tokens.output')} AS generated,
        ${numeric('$.tokens.reasoning')} AS reasoning,${numeric('$.tokens.cache.read')} AS cached,
        ${numeric('$.tokens.cache.write')} AS written FROM message
        WHERE CASE WHEN json_valid(data) THEN json_extract(data,'$.role')='assistant' END`)
      for (const item of query.iterate()) {
        const model = text(item['model']),
          provider = text(item['provider']) || null
        const created = count(item['created'])
        const ms = created < 1e12 ? created * 1000 : created
        if (!model || ms <= 0 || ms >= 253402268400000) continue
        const fresh = count(item['fresh']),
          reasoning = count(item['reasoning'])
        const output = count(item['generated']) + reasoning
        const cacheRead = count(item['cached']),
          cacheWrite = count(item['written'])
        const parts = fresh + output + cacheRead + cacheWrite
        const tokens = Math.max(parts, count(item['total']))
        if (!tokens) continue
        const id =
          text(item['message_id']) ||
          JSON.stringify([
            ms,
            item['completed'],
            model,
            provider,
            tokens,
            fresh,
            output,
            reasoning,
            cacheRead,
            cacheWrite,
          ])
        const previous = snapshots.get(id)
        const earliest = Math.min(ms, previous?.ms ?? ms)
        const date = new Date(earliest + 32400000).toISOString().slice(0, 10)
        const row =
          previous && previous.row.tokens >= tokens
            ? { ...previous.row, date }
            : {
                date,
                model,
                provider,
                tokens,
                ...(parts
                  ? { input: fresh, output, cacheRead, cacheWrite, reasoning }
                  : {}),
              }
        snapshots.set(id, { ms: earliest, row })
      }
    } finally {
      db.close()
    }
  }
  return {
    totals: [...snapshots.values()]
      .filter((entry) => entry.ms >= input.sinceMs)
      .map((entry) => entry.row),
  }
}
