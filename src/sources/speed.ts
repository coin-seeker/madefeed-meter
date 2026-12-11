import { modelName } from '../aggregate'
import type { UsageRow } from '../aggregate'

/** `<model>-fast` for a speed-tier turn, or undefined when that name is not uploadable. */
export function fastName(model: unknown): string | undefined {
  if (typeof model !== 'string' || modelName(model) === 'unknown')
    return undefined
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
