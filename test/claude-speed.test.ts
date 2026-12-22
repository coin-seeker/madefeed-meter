import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'bun:test'
import { aggregate } from '../src/aggregate'
import { readClaude } from '../src/sources/claude'

const homes: string[] = []
afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true })
})

type Snapshot = {
  readonly id: string
  readonly input: number
  readonly output: number
  readonly speed?: 'standard' | 'fast'
  readonly effort?: string
}

async function fixture(snapshots: readonly Snapshot[]) {
  const home = await mkdtemp(join(tmpdir(), 'madefeed-claude-speed-'))
  homes.push(home)
  const project = join(home, '.claude/projects/fixture')
  await mkdir(project, { recursive: true })
  await writeFile(
    join(project, 'session.jsonl'),
    snapshots
      .map(({ id, input, output, speed, effort }) =>
        JSON.stringify({
          type: 'assistant',
          effort,
          timestamp: '2026-11-15T03:00:00Z',
          requestId: `request-${id}`,
          message: {
            id,
            model: 'claude-opus-4-6',
            usage: { input_tokens: input, output_tokens: output, speed },
          },
        }),
      )
      .join('\n'),
  )
  return { home, sinceMs: 0, env: {} }
}

it('applies the earlier level to the winning total when a snapshot omits effort', async () => {
  // Given
  const options = await fixture([
    { id: 'stream', input: 80, output: 20, effort: 'high' },
    { id: 'stream', input: 80, output: 80 },
  ])
  // When
  const result = await readClaude(options)
  // Then
  expect(result.rows).toMatchObject([{ tokens: 160, efforts: { high: 160 } }])
})

it('aggregates standard and fast usage into separate rows for the same model', async () => {
  // Given
  const options = await fixture([
    { id: 'standard', input: 10, output: 5, speed: 'standard' },
    { id: 'fast', input: 20, output: 8, speed: 'fast' },
  ])
  // When
  const result = await readClaude(options)
  // Then
  expect(
    aggregate(result.rows).map(({ model, tokens }) => ({ model, tokens })),
  ).toEqual([
    { model: 'claude-opus-4-6', tokens: 15 },
    { model: 'claude-opus-4-6-fast', tokens: 28 },
  ])
})

it('keeps the base model when usage speed is absent', async () => {
  // Given
  const options = await fixture([{ id: 'legacy', input: 4, output: 3 }])
  // When
  const result = await readClaude(options)
  // Then
  expect(
    aggregate(result.rows).map(({ model, tokens }) => ({ model, tokens })),
  ).toEqual([{ model: 'claude-opus-4-6', tokens: 7 }])
})

it('keeps only the larger fast snapshot when message and request IDs match', async () => {
  // Given
  const options = await fixture([
    { id: 'streamed', input: 10, output: 2 },
    { id: 'streamed', input: 10, output: 9, speed: 'fast' },
  ])
  // When
  const result = await readClaude(options)
  // Then
  expect(aggregate(result.rows)).toEqual([
    {
      date: '2026-11-15',
      tool: 'claude-code',
      model: 'claude-opus-4-6',
      provider: 'anthropic',
      tokens: 0,
    },
    {
      date: '2026-11-15',
      tool: 'claude-code',
      model: 'claude-opus-4-6-fast',
      provider: 'anthropic',
      tokens: 19,
      input: 10,
      output: 9,
      cacheRead: 0,
      cacheWrite: 0,
    },
  ])
})
