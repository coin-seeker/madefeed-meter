import { modelName, record } from '../aggregate'
import type { UsageRow } from '../aggregate'
import { kstDateOf } from '../kst'
import { inferProvider } from './vendor'

export function id(value: unknown) {
  return typeof value === 'string' && value.length ? value : undefined
}

function amount(value: unknown): number {
  const result = typeof value === 'number' && value > 0 ? Math.floor(value) : 0
  return Number.isSafeInteger(result) ? result : 0
}

export function usageRows(
  data: Record<string, unknown>,
  fallback: unknown,
  ms: number,
): UsageRow[] {
  const models = Object.entries(record(data['modelUsage']))
  if (!models.length) models.push([modelName(fallback), data])
  const rows: UsageRow[] = []
  for (const [name, raw] of models) {
    const value = record(raw)
    const model = modelName(name)
    const input = amount(value['inputTokens'])
    const output = amount(value['outputTokens'])
    const cacheRead = Math.min(amount(value['cachedReadTokens']), input)
    const cacheWrite = Math.min(
      amount(value['cacheCreationTokens']),
      input - cacheRead,
    )
    const tokens = input + output
    if (!tokens) continue
    rows.push({
      date: kstDateOf(ms),
      tool: 'grok',
      model,
      provider: inferProvider(model),
      tokens,
      input: input - cacheRead - cacheWrite,
      output,
      cacheRead,
      cacheWrite,
      reasoning: amount(value['reasoningTokens']),
    })
  }
  return rows
}

type Turn = {
  readonly session: string
  readonly turnId: string | undefined
  readonly number: unknown
  readonly ms: number
  readonly rows: readonly UsageRow[]
}

function numberKey(turn: Turn) {
  return typeof turn.number === 'number' &&
    Number.isSafeInteger(turn.number) &&
    turn.number >= 0
    ? JSON.stringify([turn.session, turn.number])
    : undefined
}

function signature(turn: Turn) {
  const parts = [
    'input',
    'output',
    'cacheRead',
    'cacheWrite',
    'reasoning',
  ] as const
  return JSON.stringify([
    turn.session,
    turn.ms,
    ...parts.map((part) =>
      turn.rows.reduce((sum, row) => sum + (row[part] ?? 0), 0),
    ),
  ])
}

export class HostTurns {
  private readonly byId = new Map<string, Turn>()
  private readonly byNumber = new Map<string, Turn>()
  private readonly byUsage = new Map<string, Turn[]>()
  readonly entries = new Map<string, Turn>()
  private readonly matched = new Set<Turn>()

  add(turn: Turn) {
    if (!turn.rows.length) return
    const number = numberKey(turn)
    const key = turn.turnId ? `id:${turn.turnId}` : (number ?? signature(turn))
    const previous = this.entries.get(key)
    if (!previous || previous.ms > turn.ms) this.entries.set(key, turn)
    if (number) this.byNumber.set(number, turn)
    if (turn.turnId) this.byId.set(turn.turnId, turn)
    const fingerprint = signature(turn)
    const bucket = this.byUsage.get(fingerprint) ?? []
    bucket.push(turn)
    this.byUsage.set(fingerprint, bucket)
  }

  covers(turn: Turn, aliases: readonly (string | undefined)[]) {
    const number = numberKey(turn)
    const exact =
      [turn.turnId, ...aliases]
        .map((alias) => alias && this.byId.get(alias))
        .find(Boolean) ??
      (number && this.byNumber.get(number))
    if (exact) {
      this.matched.add(exact)
      return true
    }
    if (turn.turnId || number) return false
    const match = this.byUsage
      .get(signature(turn))
      ?.find(
        (candidate) =>
          !this.matched.has(candidate) &&
          turn.rows.every(
            (row) =>
              row.model === 'unknown' ||
              candidate.rows.some(
                (other) =>
                  other.model === row.model || other.model === 'unknown',
              ),
          ),
      )
    if (!match) return false
    this.matched.add(match)
    return true
  }
}
