import { afterEach, beforeEach, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readGrok } from '../src/sources/grok'

let home: string
const endedAt = '2026-11-15T15:00:00.219163088+00:00'
const sinceMs = Date.parse('2026-11-15T15:00:00.219Z')
const turn = {
  endedAt,
  turnNumber: 1,
  primaryModelId: 'grok-a',
  inputTokens: 10,
  outputTokens: 2,
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'grok-host-'))
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})
async function host(sessionId: string, turns: readonly unknown[], meta = {}) {
  const dir = join(home, '.grok', 'agent-host', 'sessions', sessionId)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'meta.json'), JSON.stringify(meta))
  await writeFile(
    join(dir, 'usage.json'),
    JSON.stringify({
      sessionId,
      turns,
      session: { inputTokens: 999 },
      updatedAt: endedAt,
    }),
  )
}
const read = () => readGrok({ home, sinceMs, env: {} })

it('uses only endedAt and per-model inclusive usage, never session or turn totals', async () => {
  await host('main', [
    {
      ...turn,
      turnId: 'a',
      modelUsage: {
        'grok-a': {
          inputTokens: 10,
          outputTokens: 4,
          cachedReadTokens: 6,
          cacheCreationTokens: 9,
          reasoningTokens: 3,
        },
        'grok-b': { outputTokens: 2 },
      },
    },
    { ...turn, turnNumber: 2, endedAt: '2026-11-15T15:00:00.218999999Z' },
    { ...turn, turnNumber: 3, endedAt: undefined },
    { ...turn, turnNumber: 4, endedAt: 'bad' },
  ])
  await host('empty', [])
  const result = await read()
  expect(result.rows).toEqual([
    {
      tool: 'grok',
      date: '2026-11-16',
      provider: 'xai',
      model: 'grok-a',
      tokens: 14,
      input: 0,
      output: 4,
      cacheRead: 6,
      cacheWrite: 4,
      reasoning: 3,
    },
    {
      tool: 'grok',
      date: '2026-11-16',
      provider: 'xai',
      model: 'grok-b',
      tokens: 2,
      input: 0,
      output: 2,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
    },
  ])
})

it('filters copied turns after deduplication and scopes turn numbers to sessions', async () => {
  await host('fork', [
    { ...turn, turnId: 'shared' },
    { ...turn, turnNumber: 2 },
  ])
  await host('original', [
    { ...turn, turnId: 'shared', endedAt: '2026-11-14T15:00:00Z' },
    { ...turn, turnNumber: 2 },
    { ...turn, turnNumber: 2 },
  ])
  await host('child', [turn], { sessionKind: 'subagent_task' })
  await host('child2', [turn], { session_kind: 'subagent' })
  const result = await read()
  expect(result.rows.map((row) => row.tokens)).toEqual([12, 12])
})

it('merges mixed sessions by id or exact usage and time, retaining legacy-only turns', async () => {
  await host('main', [
    { ...turn, turnId: 'same' },
    { ...turn, turnNumber: 2, outputTokens: 3 },
  ])
  const dir = join(home, '.grok', 'sessions', 'workspace', 'main')
  await mkdir(dir, { recursive: true })
  const events = ['same', 'other-id', 'old-only'].map((prompt_id, index) =>
    JSON.stringify({
      params: {
        sessionId: 'main',
        _meta: { agentTimestampMs: sinceMs + (index === 1 ? 0 : 1) },
        update: {
          sessionUpdate: 'turn_completed',
          prompt_id,
          usage: { inputTokens: 10, outputTokens: index === 0 ? 2 : 3 },
        },
      },
    }),
  )
  await writeFile(join(dir, 'updates.jsonl'), events.join('\n'))
  const result = await read()
  expect(result.rows.map((row) => [row.model, row.tokens])).toEqual([
    ['grok-a', 12],
    ['grok-a', 13],
    ['unknown', 13],
  ])
})
