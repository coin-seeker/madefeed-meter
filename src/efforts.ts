export const EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const
export type EffortLevel = (typeof EFFORT_LEVELS)[number]
export type EffortTokens = Readonly<Partial<Record<EffortLevel, number>>>

export function effortLevel(value: unknown): EffortLevel | undefined {
  if (typeof value !== 'string') return undefined
  const key = value.trim().toLowerCase()
  return key === 'extra-high'
    ? 'xhigh'
    : EFFORT_LEVELS.find((level) => level === key)
}

export function mergeEfforts(
  a: EffortTokens | undefined,
  b: EffortTokens | undefined,
): EffortTokens | undefined {
  if (!a || !b) return a ?? b
  const result: Partial<Record<EffortLevel, number>> = {}
  for (const level of EFFORT_LEVELS) {
    const sum = (a[level] ?? 0) + (b[level] ?? 0)
    if (sum > 0) result[level] = sum
  }
  return result
}

export function sanitizeEfforts(
  efforts: EffortTokens | undefined,
  tokens: number,
): EffortTokens | undefined {
  if (!efforts || !tokens) return undefined
  const result: Partial<Record<EffortLevel, number>> = {}
  let sum = 0
  for (const [key, value] of Object.entries(efforts)) {
    const level = effortLevel(key)
    if (!level || key !== level || !Number.isSafeInteger(value) || value < 0)
      return undefined
    if (value === 0) continue
    sum += value
    if (sum > tokens) return undefined
    result[level] = value
  }
  return sum > 0 ? result : undefined
}
