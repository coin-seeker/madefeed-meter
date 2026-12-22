import type { WrapperTool } from '../tools'
import type { EffortLevel, EffortTokens } from '../efforts'

export type DatabaseInput = {
  readonly path: string
  readonly levels: readonly EffortLevel[]
  readonly sinceMs: number
  readonly legacyIds: readonly string[]
  readonly excludedIds: readonly string[]
  readonly sessions: readonly (readonly [string, WrapperTool])[]
  readonly owner: WrapperTool | null
}
export type Total = readonly [
  date: string,
  model: string,
  provider: string | null,
  tokens: number,
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
  reasoning: number,
  reported: boolean,
  tool: WrapperTool | undefined,
  efforts: EffortTokens | undefined,
]
export type DatabaseResult =
  | {
      readonly totals: readonly Total[]
      readonly knownIds: readonly string[]
    }
  | { readonly error: true }
