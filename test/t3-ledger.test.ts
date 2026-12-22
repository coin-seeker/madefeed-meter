import { afterEach, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { readT3Ledger } from '../src/sources/t3-ledger'
import { t3Ledger } from './t3-ledger-fixtures'
import type { LedgerThread, LedgerTurnRow } from './t3-ledger-fixtures'

const sinceMs = Date.parse('2026-11-14T15:00:00Z')
const at = '2026-11-15T03:00:00.000Z'
const homes: string[] = []
afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true })
})
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'madefeed-t3-ledger-'))
  homes.push(home)
  return {
    options: { home, sinceMs, env: {} },
    db: join(home, '.t3/userdata/statev2.sqlite'),
    dev: join(home, '.t3/dev/statev2.sqlite'),
  }
}
const thread: LedgerThread = { id: 'th', nativeId: 'conv-1' }
const turn = (row: Partial<LedgerTurnRow> = {}): LedgerTurnRow => ({
  id: 'turn-1',
  thread: 'th',
  completedAt: at,
  usage: { inputTokens: 10, outputTokens: 5 },
  ...row,
})
const none = new Set<string>()

it('maps a completed antigravity turn to agy totals with the cache split out of input', async () => {
  // Given
  const f = await fixture()
  t3Ledger(
    f.db,
    [thread],
    [
      turn({
        model: 'claude-sonnet-4-5',
        usage: { inputTokens: 1200, cachedInputTokens: 200, outputTokens: 300 },
      }),
    ],
  )
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({
    totals: [['2026-11-15', 'claude-sonnet-4-5', 1500, 1000, 300, 200, 0, 0]],
  })
})

it('caps cache creation and reasoning to the totals that contain them', async () => {
  // Given
  const f = await fixture()
  t3Ledger(
    f.db,
    [thread],
    [
      turn({
        usage: {
          inputTokens: 100,
          cachedInputTokens: 80,
          cacheCreationTokens: 50,
          outputTokens: 10,
          reasoningTokens: 40,
        },
      }),
    ],
  )
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({
    totals: [['2026-11-15', 'agy', 110, 0, 10, 80, 20, 10]],
  })
})

it('counts partial usage and skips unavailable, empty and missing usage', async () => {
  // Given
  const f = await fixture()
  const usage = { inputTokens: 10, outputTokens: 5 }
  t3Ledger(
    f.db,
    [thread],
    [
      turn({ id: 'partial', usage: { ...usage, usageStatus: 'partial' } }),
      turn({ id: 'none', usage: { ...usage, usageStatus: 'unavailable' } }),
      turn({ id: 'empty', usage: { inputTokens: 0, outputTokens: 0 } }),
      turn({ id: 'half', usage: { inputTokens: 7 } }),
      { id: 'bare', thread: 'th', completedAt: at },
    ],
  )
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({
    totals: [['2026-11-15', 'agy', 15, 10, 5, 0, 0, 0]],
  })
})

it('drops turns without a native conversation id', async () => {
  // Given
  const f = await fixture()
  t3Ledger(f.db, [{ id: 'th' }], [turn()])
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({ totals: [] })
})

it('leaves a conversation to its own database, by the turn id first and the thread id otherwise', async () => {
  // Given: one turn moved to another native session, one that inherits the thread's.
  const f = await fixture()
  t3Ledger(
    f.db,
    [thread],
    [
      turn({ id: 'moved', nativeId: 'conv-2' }),
      turn({ id: 'inherits', usage: { inputTokens: 100, outputTokens: 1 } }),
    ],
  )
  // When
  const all = await readT3Ledger(f.options, none)
  const threadOwned = await readT3Ledger(f.options, new Set(['conv-1']))
  const turnOwned = await readT3Ledger(f.options, new Set(['conv-2']))
  // Then
  expect(all).toEqual({ totals: [['2026-11-15', 'agy', 116, 110, 6, 0, 0, 0]] })
  expect(threadOwned).toEqual({
    totals: [['2026-11-15', 'agy', 15, 10, 5, 0, 0, 0]],
  })
  expect(turnOwned).toEqual({
    totals: [['2026-11-15', 'agy', 101, 100, 1, 0, 0, 0]],
  })
})

it('ignores other drivers and turns before the window', async () => {
  // Given
  const f = await fixture()
  t3Ledger(
    f.db,
    [thread, { id: 'codex', driver: 'codex', nativeId: 'rollout' }],
    [
      turn({ id: 'other', thread: 'codex' }),
      turn({ id: 'old', completedAt: '2026-11-14T14:59:59.000Z' }),
    ],
  )
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({ totals: [] })
})

it('dates a turn by completion, then start, then the column times', async () => {
  // Given: KST dates 11-16, 11-17 and 11-18 respectively.
  const f = await fixture()
  t3Ledger(
    f.db,
    [thread],
    [
      turn({
        id: 'completed',
        completedAt: '2026-11-15T16:00:00.000Z',
        startedAt: '2026-11-14T16:00:00.000Z',
      }),
      turn({
        id: 'started',
        completedAt: null,
        startedAt: '2026-11-16T16:00:00.000Z',
      }),
      turn({
        id: 'column',
        completedAt: null,
        completedColumn: '2026-11-17T16:00:00.000Z',
      }),
      turn({ id: 'undated', completedAt: null }),
    ],
  )
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({
    totals: [
      ['2026-11-16', 'agy', 15, 10, 5, 0, 0, 0],
      ['2026-11-17', 'agy', 15, 10, 5, 0, 0, 0],
      ['2026-11-18', 'agy', 15, 10, 5, 0, 0, 0],
    ],
  })
})

it('counts the same provider turn once across userdata and dev', async () => {
  // Given
  const f = await fixture()
  t3Ledger(f.db, [thread], [turn()])
  t3Ledger(f.dev, [thread], [turn(), turn({ id: 'dev-only' })])
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({
    totals: [['2026-11-15', 'agy', 30, 20, 10, 0, 0, 0]],
  })
})

it('names the model from the turn, then the usage, then agy', async () => {
  // Given
  const f = await fixture()
  const usage = { inputTokens: 10, outputTokens: 5 }
  t3Ledger(
    f.db,
    [thread],
    [
      turn({ id: 'a', model: 'gemini-4-neon', usage }),
      turn({ id: 'b', usage: { ...usage, models: ['gemini-4-argon'] } }),
      turn({ id: 'c', usage }),
    ],
  )
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({
    totals: [
      ['2026-11-15', 'gemini-4-neon', 15, 10, 5, 0, 0, 0],
      ['2026-11-15', 'gemini-4-argon', 15, 10, 5, 0, 0, 0],
      ['2026-11-15', 'agy', 15, 10, 5, 0, 0, 0],
    ],
  })
})

it('skips rows with malformed thread or turn JSON and keeps the valid turn', async () => {
  // Given
  const f = await fixture()
  t3Ledger(
    f.db,
    [thread, { id: 'damaged', raw: '{bad' }],
    [
      turn(),
      turn({ id: 'orphan', thread: 'damaged' }),
      turn({ id: 'broken', raw: '{bad' }),
    ],
  )
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({
    totals: [['2026-11-15', 'agy', 15, 10, 5, 0, 0, 0]],
  })
})

it('skips a database of another layout without failing', async () => {
  // Given: one database without the tables, one whose turns lack a column.
  const f = await fixture()
  await mkdir(join(f.options.home, '.t3/userdata'), { recursive: true })
  await mkdir(join(f.options.home, '.t3/dev'), { recursive: true })
  for (const [path, sql] of [
    [f.db, 'CREATE TABLE other (x)'],
    [
      f.dev,
      `CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id TEXT, payload_json TEXT);
       CREATE TABLE orchestration_v2_projection_provider_turns (provider_turn_id TEXT, provider_thread_id TEXT)`,
    ],
  ] as const) {
    const db = new DatabaseSync(path)
    try {
      db.exec(sql)
    } finally {
      db.close()
    }
  }
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({ totals: [] })
})

it('reports an error for a file that is not a database', async () => {
  // Given
  const f = await fixture()
  await mkdir(join(f.options.home, '.t3/userdata'), { recursive: true })
  await writeFile(f.db, 'not sqlite')
  // When
  const result = await readT3Ledger(f.options, none)
  // Then
  expect(result).toEqual({ error: true })
})

it('reads nothing without T3 Code or under an explicit Antigravity root', async () => {
  // Given
  const absent = await fixture()
  const overridden = await fixture()
  t3Ledger(overridden.db, [thread], [turn()])
  // When
  const missing = await readT3Ledger(absent.options, none)
  const explicit = await readT3Ledger(
    { ...overridden.options, env: { ANTIGRAVITY_DATA_DIR: '' } },
    none,
  )
  // Then
  expect(missing).toEqual({ totals: [] })
  expect(explicit).toEqual({ totals: [] })
})

it('follows T3CODE_HOME to the ledger', async () => {
  // Given
  const f = await fixture()
  const base = join(f.options.home, 'custom')
  t3Ledger(join(base, 'userdata/statev2.sqlite'), [thread], [turn()])
  // When
  const result = await readT3Ledger(
    { ...f.options, env: { T3CODE_HOME: base } },
    none,
  )
  // Then
  expect(result).toEqual({
    totals: [['2026-11-15', 'agy', 15, 10, 5, 0, 0, 0]],
  })
})
