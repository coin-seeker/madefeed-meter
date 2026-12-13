import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  MAX_ROW_TOKENS,
  directory,
  files,
  parseJson,
  recentFile,
  record,
  textLines,
  unsupported,
} from '../aggregate'
import type { SourceOptions, SourceResult, UsageRow } from '../aggregate'
import { HostTurns, id, usageRows } from './grok-turns'

const failure = 'Grok Build 기록을 읽지 못해 이번에는 빼고 올려요.'

async function optionalJson(path: string) {
  try {
    return record(parseJson(await readFile(path, 'utf8')))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return {}
    throw error
  }
}

function subagent(data: Record<string, unknown>) {
  return id(data['session_kind'] ?? data['sessionKind'])?.startsWith('subagent')
}

async function readHost(root: string) {
  const host = new HostTurns()
  if (!(await directory(root))) return host
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(root, entry.name)
    const data = await optionalJson(join(dir, 'usage.json'))
    const turns = data['turns']
    const summary = record(data['session'])
    if (
      !Array.isArray(turns) ||
      subagent(data) ||
      subagent(summary) ||
      subagent(await optionalJson(join(dir, 'meta.json'))) ||
      subagent(await optionalJson(join(dir, 'summary.json')))
    )
      continue
    const session = id(data['sessionId']) ?? entry.name
    for (const raw of turns) {
      const turn = record(raw)
      const endedAt = id(turn['endedAt'])
      if (
        !endedAt ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(
          endedAt,
        )
      )
        continue
      const ms = Date.parse(endedAt)
      if (!(ms > 0)) continue
      host.add({
        session,
        turnId: id(turn['turnId']),
        number: turn['turnNumber'],
        ms,
        rows: usageRows(
          turn,
          turn['primaryModelId'] ?? summary['primaryModelId'],
          ms,
        ),
      })
    }
  }
  return host
}

async function readLegacy(root: string, host: HostTurns, sinceMs: number) {
  const paths: string[] = []
  if (await directory(root))
    for await (const path of files(root))
      if (basename(path) === 'updates.jsonl') paths.push(path)
  const entries = new Map<
    string,
    { readonly ms: number; readonly row: UsageRow }
  >()
  const covered = new Set<string>()
  for (const path of paths.toSorted()) {
    if (!(await recentFile(path, sinceMs))) continue
    const dir = dirname(path)
    const summary = await optionalJson(join(dir, 'summary.json'))
    if (subagent(summary)) continue
    for await (const line of textLines(path)) {
      if (!line.includes('"turn_completed"')) continue
      const event = record(parseJson(line))
      const params = record(event['params'])
      const meta = record(params['_meta'])
      const update = record(params['update'])
      if (update['sessionUpdate'] !== 'turn_completed') continue
      const agentMs = meta['agentTimestampMs']
      const seconds = event['timestamp']
      const ms =
        typeof agentMs === 'number' && Number.isFinite(agentMs) && agentMs > 0
          ? agentMs
          : typeof seconds === 'number'
            ? seconds * 1000
            : NaN
      if (!Number.isFinite(ms) || ms <= 0) continue
      const usage = record(update['usage'])
      const rows = usageRows(usage, summary['current_model_id'], ms)
      if (!rows.length) continue
      const session = id(params['sessionId']) ?? basename(dir)
      const prompt = id(update['prompt_id'])
      const eventId = id(meta['eventId'])
      const turnId = id(
        update['turnId'] ?? update['turn_id'] ?? usage['turnId'],
      )
      const number =
        update['turnNumber'] ?? update['turn_number'] ?? usage['turnNumber']
      const duplicate = host.covers({ session, turnId, number, ms, rows }, [
        prompt,
        eventId,
      ])
      for (const row of rows) {
        const key = JSON.stringify(
          prompt
            ? ['p', prompt, row.model]
            : eventId
              ? ['e', eventId, row.model]
              : ['s', session, ms, row],
        )
        if (duplicate) {
          covered.add(key)
          entries.delete(key)
          continue
        }
        if (covered.has(key)) continue
        const previous = entries.get(key)
        if (!previous || ms < previous.ms) entries.set(key, { ms, row })
      }
    }
  }
  return [...entries.values()]
    .filter((entry) => entry.ms >= sinceMs)
    .map((entry) => entry.row)
}

export async function readGrok(options: SourceOptions): Promise<SourceResult> {
  try {
    const root =
      options.env?.['GROK_HOME']?.trim() || join(options.home, '.grok')
    const host = await readHost(join(root, 'agent-host', 'sessions'))
    const legacy = await readLegacy(
      join(root, 'sessions'),
      host,
      options.sinceMs,
    )
    const rows = [...host.entries.values()]
      .filter((turn) => turn.ms >= options.sinceMs)
      .flatMap((turn) => turn.rows)
      .concat(legacy)
    const totals = new Map<string, number>()
    for (const row of rows) {
      const key = JSON.stringify([row.date, row.model])
      const total = (totals.get(key) ?? 0) + row.tokens
      if (total > MAX_ROW_TOKENS)
        return { supported: false, rows: [], reason: failure }
      totals.set(key, total)
    }
    return { supported: true, rows }
  } catch (error) {
    return unsupported(error, failure)
  }
}
