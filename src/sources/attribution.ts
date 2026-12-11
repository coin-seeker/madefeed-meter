import { modelName } from '../aggregate'
import type { SourceResult, UsageRow } from '../aggregate'
import { WRAPPER_TOOLS } from '../tools'
import type { Tool, WrapperTool } from '../tools'

export const CLAUDE_ENTRYPOINTS: ReadonlyMap<unknown, WrapperTool> = new Map([
  ['t3-code', 't3code'],
  ['orca', 'orca'],
])
export const CODEX_ORIGINATORS: ReadonlyMap<unknown, WrapperTool> = new Map([
  ['T3 Code', 't3code'],
  ['orca_desktop', 'orca'],
  ['agent-orchestrator', 'ao'],
])

export const WRAPPERS_OF = {
  'claude-code': WRAPPER_TOOLS,
  codex: WRAPPER_TOOLS,
  opencode: ['orca', 't3code', 'ao'],
  agy: ['t3code'],
} as const

export type WrapperBase = keyof typeof WRAPPERS_OF
export function isWrapperBase(tool: Tool): tool is WrapperBase {
  return Object.hasOwn(WRAPPERS_OF, tool)
}

export function attribute(
  base: WrapperBase,
  {
    marker,
    session,
    owner,
  }: {
    readonly marker?: WrapperTool | undefined
    readonly session?: WrapperTool | undefined
    readonly owner?: WrapperTool | undefined
  },
): Pick<UsageRow, 'tool' | 'base'> {
  const tool = marker ?? session ?? owner
  return tool ? { tool, base } : { tool: base }
}

export function withSiblingZeros(
  base: WrapperBase,
  rows: readonly UsageRow[],
  present: ReadonlySet<WrapperTool>,
): readonly UsageRow[] {
  const attributed = new Set(rows.map(({ tool }) => tool))
  const siblings = WRAPPERS_OF[base].filter(
    (tool) => present.has(tool) || attributed.has(tool),
  )
  if (!siblings.length) return rows
  const keys = new Map<
    string,
    {
      readonly date: string
      readonly model: string
      readonly provider: string
      readonly tools: Set<Tool>
    }
  >()
  for (const { date, model, provider, tool } of rows) {
    const key = JSON.stringify([date, model, provider])
    const entry = keys.get(key) ?? {
      date,
      model,
      provider,
      tools: new Set<Tool>(),
    }
    entry.tools.add(tool)
    keys.set(key, entry)
  }
  const zeros: UsageRow[] = []
  for (const { tools, ...key } of keys.values()) {
    if (!tools.has(base)) zeros.push({ ...key, tool: base, tokens: 0 })
    for (const tool of siblings)
      if (!tools.has(tool)) zeros.push({ ...key, tool, base, tokens: 0 })
  }
  return [...rows, ...zeros]
}

export function foldWrappers(rows: readonly UsageRow[]): UsageRow[] {
  return rows.map(({ base, ...row }) => (base ? { ...row, tool: base } : row))
}

export function withholdIncompleteAttribution(
  sources: readonly {
    readonly base: WrapperBase | undefined
    readonly result: SourceResult
  }[],
) {
  const tainted = new Set<Tool>()
  for (const { base, result } of sources)
    if (base && !result.supported)
      for (const wrapper of WRAPPERS_OF[base]) tainted.add(wrapper)
  const partialAgyDates = new Set<string>()
  const withheldRows: UsageRow[] = []
  const results = sources.map(({ base, result }) => {
    if (!base || !result.supported || !tainted.size) return result
    const group = (row: UsageRow, model = row.model) =>
      JSON.stringify([row.date, modelName(model)])
    const withheld = new Set(
      result.rows
        .filter(
          (row) => row.base === base && row.tokens > 0 && tainted.has(row.tool),
        )
        // A withheld fast row also keeps its base model's zero row from clearing the server.
        .flatMap((row) =>
          row.speedBase === undefined
            ? [group(row)]
            : [group(row), group(row, row.speedBase)],
        ),
    )
    return {
      ...result,
      rows: result.rows.filter((row) => {
        const affectedBase = row.tool === base && withheld.has(group(row))
        if (!affectedBase && !tainted.has(row.tool)) return true
        if (affectedBase && base === 'agy') partialAgyDates.add(row.date)
        withheldRows.push(row)
        return false
      }),
    }
  })
  return { results, partialAgyDates, withheldRows }
}
