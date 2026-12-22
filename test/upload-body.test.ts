import { expect, it } from 'bun:test'
import { uploadUsage } from '../src/api'
import { MAX_ROW_TOKENS, payload } from '../src/aggregate'
import { VERSION } from '../src/cli-options'
import { EFFORT_LEVELS } from '../src/efforts'

function capture(bodies: unknown[]) {
  return {
    url: 'https://example.com',
    fetch: async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({ accepted: 1, weekTokens: 0, votesGranted: 0 })
    },
  }
}

it('declares agy complete only in chunks that carry agy rows', async () => {
  // Given
  const bodies: unknown[] = []
  const rows = [
    ...Array.from({ length: 100 }, (_, i) => ({
      date: '2026-11-16',
      tool: 'codex' as const,
      model: `gpt-${String(i).padStart(3, '0')}`,
      provider: 'openai',
      tokens: 1,
    })),
    {
      date: '2026-11-17',
      tool: 'agy' as const,
      model: 'gemini',
      provider: 'google',
      tokens: 1,
    },
  ]
  // When
  await uploadUsage(capture(bodies), 'mfd_test', payload('device', rows))
  // Then
  expect(bodies).toEqual([
    { deviceName: 'device', cliVersion: VERSION, rows: rows.slice(0, 100) },
    {
      deviceName: 'device',
      cliVersion: VERSION,
      rows: rows.slice(100),
      completeTools: ['agy'],
    },
  ])
})

it('keeps a full chunk below the body limit even with twelve digits at every level', async () => {
  // Given
  const bodies: unknown[] = []
  const tokens = MAX_ROW_TOKENS
  const efforts = Object.fromEntries(
    EFFORT_LEVELS.map((level) => [level, Math.floor(tokens / 7)]),
  )
  const rows = Array.from({ length: 100 }, (_, index) => ({
    date: '2026-11-16',
    tool: 'claude-code' as const,
    model: String(index).padStart(80, 'm'),
    provider: 'p'.repeat(40),
    tokens,
    input: tokens,
    output: tokens,
    cacheRead: tokens,
    cacheWrite: tokens,
    reasoning: tokens,
    efforts,
  }))
  // When
  await uploadUsage(capture(bodies), 'mfd_test', {
    ...payload('기'.repeat(80), rows),
    machineId: 'a'.repeat(64),
    backfill: true,
    backfillRevision: 6,
  })
  // Then
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({
    rows: rows.toSorted((a, b) => a.model.localeCompare(b.model)),
  })
  const body = JSON.stringify(bodies[0])
  expect(body.match(/"efforts":/g)).toHaveLength(100)
  // Seven simultaneous maxima exceed the row total, so inflate only the size bound.
  const bound = body.replaceAll(String(Math.floor(tokens / 7)), String(tokens))
  expect(bound.match(/100000000000/g)).toHaveLength(1300)
  expect(Buffer.byteLength(bound)).toBeLessThan(65_536)
})
