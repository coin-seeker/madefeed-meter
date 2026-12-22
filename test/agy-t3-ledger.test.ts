import { afterEach, expect, it } from 'bun:test'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_ROW_TOKENS } from '../src/aggregate'
import { readAgy } from '../src/sources/agy'
import { database, fixture, modelStep } from './agy-fixtures'
import { t3Ledger } from './t3-ledger-fixtures'

const at = '2026-11-15T03:00:00.000Z'
const failure = 'Antigravity 기록을 읽지 못해 이번에는 빼고 올려요.'
const homes: string[] = []
afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true })
})
async function setup() {
  const options = { ...(await fixture()), env: {} }
  homes.push(options.home)
  const state = join(options.home, '.t3/userdata')
  const conversations = join(
    state,
    'providers/antigravity/h1/antigravity-acp/conversations',
  )
  await mkdir(conversations, { recursive: true })
  return { options, ledger: join(state, 'statev2.sqlite'), conversations }
}
const thread = { id: 'th', nativeId: 'conv-1' }
const turn = {
  id: 'turn-1',
  thread: 'th',
  completedAt: at,
  model: 'gemini-4-neon',
  usage: { inputTokens: 1200, cachedInputTokens: 200, outputTokens: 300 },
}
const ledgerRow = {
  date: '2026-11-15',
  tool: 't3code' as const,
  base: 'agy' as const,
  model: 'gemini-4-neon',
  provider: 'google',
  tokens: 1500,
  input: 1000,
  output: 300,
  cacheRead: 200,
  cacheWrite: 0,
  reasoning: 0,
}

it('counts a T3 Code turn when Antigravity wrote no database for the conversation', async () => {
  // Given
  const f = await setup()
  t3Ledger(f.ledger, [thread], [turn])
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result).toEqual({ supported: true, rows: [ledgerRow] })
})

it('keeps a ledger model suffix without inferring an effort', async () => {
  // Given
  const f = await setup()
  const model = 'gemini-4-neon-xhigh'
  t3Ledger(f.ledger, [thread], [{ ...turn, model }])
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result.rows).toStrictEqual([{ ...ledgerRow, model }])
})

it('counts a T3 Code turn when the conversation database holds no usage', async () => {
  // Given
  const f = await setup()
  t3Ledger(f.ledger, [thread], [turn])
  database(f.conversations, 'conv-1.db', {
    steps: [modelStep({ input: 0, output: 0, reasoning: 0, visible: 0 })],
  })
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result).toEqual({ supported: true, rows: [ledgerRow] })
})

it('leaves a conversation to its own database when that holds usage', async () => {
  // Given: conv-1 is in both places, conv-2 only in the T3 Code records.
  const f = await setup()
  t3Ledger(
    f.ledger,
    [thread, { id: 'other', nativeId: 'conv-2' }],
    [turn, { ...turn, id: 'turn-2', thread: 'other' }],
  )
  database(f.conversations, 'conv-1.db', { steps: [modelStep()] })
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result.rows.map((row) => [row.tool, row.model, row.tokens])).toEqual([
    ['t3code', 'gemini-3.5-flash', 1037],
    ['t3code', 'gemini-4-neon', 1500],
  ])
})

it('adds T3 Code turns to the same day and model as native usage', async () => {
  // Given: the default CLI root and a T3 Code turn name the same model.
  const f = await setup()
  database(f.options.root, 'cli.db', { steps: [modelStep()] })
  t3Ledger(f.ledger, [thread], [{ ...turn, model: 'gemini-3.5-flash' }])
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result.rows).toEqual([
    {
      date: ledgerRow.date,
      model: 'gemini-3.5-flash',
      tool: 'agy',
      provider: 'google',
      tokens: 1037,
      input: 1000,
      output: 37,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 30,
    },
    { ...ledgerRow, model: 'gemini-3.5-flash' },
  ])
})

it('names a path-like model unknown, as for native usage', async () => {
  // Given
  const f = await setup()
  t3Ledger(f.ledger, [thread], [{ ...turn, model: 'google/gemini-4-neon' }])
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result.rows).toEqual([
    { ...ledgerRow, model: 'unknown', provider: 'unknown' },
  ])
})

it('leaves the source out when the T3 Code records cannot be read', async () => {
  // Given: native usage that must not replace the day on its own.
  const f = await setup()
  database(f.options.root, 'cli.db', { steps: [modelStep()] })
  await writeFile(f.ledger, 'not sqlite')
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result).toEqual({ supported: false, rows: [], reason: failure })
})

it('leaves the source out when a merged daily total is beyond any real day', async () => {
  // Given
  const f = await setup()
  database(f.options.root, 'cli.db', { steps: [modelStep()] })
  t3Ledger(
    f.ledger,
    [thread],
    [
      {
        ...turn,
        model: 'gemini-3.5-flash',
        usage: { inputTokens: MAX_ROW_TOKENS - 1000, outputTokens: 0 },
      },
    ],
  )
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result).toEqual({ supported: false, rows: [], reason: failure })
})

it('ignores the T3 Code records under an explicit Antigravity root', async () => {
  // Given
  const f = await setup()
  t3Ledger(f.ledger, [thread], [turn])
  // When
  const result = await readAgy({
    ...f.options,
    env: { ANTIGRAVITY_DATA_DIR: f.options.root },
  })
  // Then
  expect(result).toEqual({ supported: true, rows: [] })
})

it('checks the daily cap on the uploaded model name, not the recorded one', async () => {
  // Given: two path-like names that both upload as unknown and only together pass the cap.
  const f = await setup()
  const half = { inputTokens: MAX_ROW_TOKENS / 2 + 1, outputTokens: 0 }
  t3Ledger(
    f.ledger,
    [thread],
    [
      { ...turn, id: 'a', model: 'google/a', usage: half },
      { ...turn, id: 'b', model: 'google/b', usage: half },
    ],
  )
  // When
  const result = await readAgy(f.options)
  // Then
  expect(result).toEqual({ supported: false, rows: [], reason: failure })
})
