import { readFile } from 'node:fs/promises'
import { modelName, parseJson, providerName, unsupported } from '../aggregate'
import type { SourceOptions, SourceResult, UsageRow } from '../aggregate'
import { kstDateOf } from '../kst'
import { capped } from './row-cap'
import { inferProvider } from './vendor'

export function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function instant(value: unknown): number {
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\d[T ]/.test(value))
    return Date.parse(value)
  const stamp =
    typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof stamp !== 'number' || !Number.isSafeInteger(stamp) || stamp < 1e9)
    return NaN
  if (stamp >= 1e15) return Math.floor(stamp / 1000)
  return stamp < 1e12 ? stamp * 1000 : stamp
}

export async function optionalJson(path: string): Promise<unknown> {
  try {
    return parseJson(await readFile(path, 'utf8'))
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return undefined
    throw error
  }
}

type Sample = {
  readonly ms: number
  readonly model: unknown
  readonly provider?: unknown
  readonly input: number
  readonly output: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly reasoning?: number
  readonly total?: number
}
export type Save = (identity: readonly unknown[], sample: Sample) => void

export async function snapshots(
  options: SourceOptions,
  source: { readonly tool: UsageRow['tool']; readonly label: string },
  scan: (save: Save) => Promise<void>,
): Promise<SourceResult> {
  const failure = `${source.label} 기록을 읽지 못해 이번에는 빼고 올려요.`
  const entries = new Map<
    string,
    { readonly ms: number; readonly row: UsageRow }
  >()
  try {
    await scan((identity, sample) => {
      const { ms, input, output, cacheRead, cacheWrite, reasoning } = sample
      const parts = input + output + cacheRead + cacheWrite
      const tokens = sample.total ?? parts
      if (
        !Number.isSafeInteger(ms) ||
        ms <= 0 ||
        ms >= 253402268400000 ||
        !Number.isSafeInteger(tokens) ||
        tokens <= 0 ||
        input < 0
      )
        return
      const key = JSON.stringify(identity)
      const previous = entries.get(key)
      const earliest = Math.min(ms, previous?.ms ?? ms)
      const date = kstDateOf(earliest)
      if (previous && previous.row.tokens >= tokens) {
        if (earliest < previous.ms)
          entries.set(key, { ms: earliest, row: { ...previous.row, date } })
        return
      }
      const model = modelName(text(sample.model))
      const provider = providerName(
        text(sample.provider) || inferProvider(model),
      )
      entries.set(key, {
        ms: earliest,
        row: {
          tool: source.tool,
          date,
          model,
          provider,
          tokens,
          ...(parts > 0 ? { input, output, cacheRead, cacheWrite } : {}),
          ...(reasoning !== undefined ? { reasoning } : {}),
        },
      })
    })
    return capped(
      [...entries.values()]
        .filter((entry) => entry.ms >= options.sinceMs)
        .map((entry) => entry.row),
      failure,
    )
  } catch (error) {
    return unsupported(error, failure)
  }
}
