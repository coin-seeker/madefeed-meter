import type { UsageRow } from '../aggregate'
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
