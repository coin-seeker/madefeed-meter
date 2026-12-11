import { modelName } from '../aggregate'
import type { UsageRow } from '../aggregate'

/** `<model>-fast` for a speed-tier turn, or undefined when that name is not uploadable. */
export function fastName(model: unknown): string | undefined {
  if (typeof model !== 'string' || modelName(model) === 'unknown')
    return undefined
  // A model already named for its speed is not suffixed a second time.
  if (/-(fast|ultrafast)$/.test(model)) return undefined
  const name = modelName(`${model}-fast`)
  return name === 'unknown' ? undefined : name
}

/**
 * A normal upload replaces rows per (date, tool, model). A day whose use of a
 * model was all fast would keep the base-model row an older CLI uploaded, so
 * every fast row also reports its base model with zero tokens.
 */
export function withBaseZeros(rows: readonly UsageRow[]): UsageRow[] {
  const zeros = new Map<string, UsageRow>()
  for (const { date, tool, base, provider, speedBase } of rows) {
    if (speedBase === undefined) continue
    zeros.set(JSON.stringify([date, tool, base, provider, speedBase]), {
      date,
      tool,
      ...(base ? { base } : {}),
      model: speedBase,
      provider,
      tokens: 0,
    })
  }
  return [...rows, ...zeros.values()]
}

/**
 * A backfill keeps the larger of the stored and the sent row, so a split would
 * leave the older base-model total beside the new `-fast` row. Runs that carry
 * a backfill report fast usage under its base model; the next ordinary upload
 * replaces those days with the split rows.
 */
export function foldSpeed(rows: readonly UsageRow[]): UsageRow[] {
  return rows.map(({ speedBase, ...row }) =>
    speedBase === undefined ? row : { ...row, model: speedBase },
  )
}
