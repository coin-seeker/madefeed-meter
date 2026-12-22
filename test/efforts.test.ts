import { join } from 'node:path'
import { mkdir, writeFile } from 'node:fs/promises'
import { expect, it } from 'bun:test'
import { aggregate, payload } from '../src/aggregate'
import { runCli } from '../src/cli'
import { effortLevel } from '../src/efforts'
import { readAgy } from '../src/sources/agy'
import { readClaude } from '../src/sources/claude'
import { readCodex } from '../src/sources/codex'
import { readOpenCode } from '../src/sources/opencode'
import { foldSpeed, withBaseZeros } from '../src/sources/speed'
import { foldWrappers, withSiblingZeros } from '../src/sources/attribution'
import { cliFixture } from './cli-fixtures'
import { claudeEvent, jsonl } from './wrapper-tools-fixtures'
import { database, fixture, sinceMs } from './opencode-fixtures'
import {
  chatGeneration,
  database as agyDatabase,
  seconds,
} from './agy-fixtures'

const date = '2026-11-15'
const base = {
  date,
  tool: 'codex' as const,
  model: 'gpt-test',
  provider: 'openai',
  tokens: 10,
}

it.each(['persistent', 'extra-low', 'custom', 42, null])(
  'ignores non-level %s',
  (value) => {
    // Given / When / Then
    expect(effortLevel(value)).toBeUndefined()
  },
)

it.each([
  {},
  { high: 0 },
  { high: -1 },
  { high: 0.5 },
  { high: NaN },
  { high: 5, low: 6 },
  { high: 1, private: 2 },
])('omits invalid or empty maps %j', (efforts) => {
  // Given / When / Then
  expect(aggregate([{ ...base, efforts }])).toStrictEqual([base])
})

it('preserves known subtotals across wrapper and speed folds without tagging zeros', () => {
  // Given
  const fast = {
    ...base,
    tool: 'orca' as const,
    base: base.tool,
    model: 'gpt-test-fast',
    speedBase: base.model,
    efforts: { high: 10 },
  }
  const rows = withSiblingZeros('codex', withBaseZeros([fast]), new Set())
  // When
  const result = aggregate(
    foldWrappers(
      foldSpeed([
        ...rows,
        base,
        { ...base, efforts: { high: 10 } },
        { ...base, efforts: { none: 10 } },
      ]),
    ),
  )
  // Then
  expect(rows.filter((row) => !row.tokens).map((row) => row.efforts)).toEqual([
    undefined,
    undefined,
    undefined,
  ])
  expect(result).toStrictEqual([
    { ...base, tokens: 40, efforts: { high: 20, none: 10 } },
    { ...base, model: fast.model, tokens: 0 },
  ])
})

it('keeps launcher attribution in the offline dry-run JSON', async () => {
  // Given
  const { runtime, home, output } = await cliFixture()
  await jsonl(join(home, '.claude/projects/p/log.jsonl'), [
    {
      ...claudeEvent('orca', Date.parse('2026-11-16T00:00:00Z'), 13, 'orca'),
      effort: 'max',
    },
  ])
  // When
  await runCli(['upload', '--dry-run', '--json'], {
    ...runtime,
    fetch: async () => {
      throw new TypeError('offline only')
    },
  })
  // Then
  expect(JSON.parse(output.join(''))).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({
        tool: 'orca',
        tokens: 13,
        efforts: { max: 13 },
      }),
      expect.objectContaining({ tool: 'claude-code', tokens: 0 }),
    ]),
  })
})

async function mixedHome() {
  const options = await fixture()
  const { home, root } = options
  await jsonl(join(home, '.claude/projects/p/log.jsonl'), [
    { ...claudeEvent('id', sinceMs, 17), effort: 'minimal' },
  ])
  const turns = ['high', 'persistent', 'extra-high', undefined]
  await jsonl(join(home, '.codex/sessions/rollout-1.jsonl'), [
    { type: 'session_meta', payload: { model_provider: 'OpenAI' } },
    ...turns.flatMap((effort, i) => [
      { type: 'turn_context', payload: { model: base.model, effort } },
      {
        type: 'event_msg',
        timestamp: sinceMs,
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              total_tokens: (i + 1) * 10,
              input_tokens: (i + 1) * 7,
              output_tokens: (i + 1) * 3,
            },
          },
        },
      },
    ]),
  ])
  const agyRoot = join(home, '.gemini/antigravity/conversations')
  await mkdir(agyRoot, { recursive: true })
  agyDatabase(agyRoot, 'a.db', {
    generations: [
      chatGeneration({
        secs: seconds,
        text: 'Gemini 3.1 Pro (High)',
        call: { input: 20, output: 4, reasoning: 1 },
      }),
    ],
  })
  const db = database(root)
  try {
    const tokens = { input: 2, output: 1, reasoning: 1, total: 6 }
    const modelID = 'model'
    const insert = db.prepare('INSERT INTO message VALUES (?,?,?,?,?)')
    for (const variant of ['custom', 'MAX', 'max'])
      insert.run(
        variant,
        's',
        sinceMs,
        sinceMs,
        JSON.stringify({ modelID, variant, tokens }),
      )
    db.exec(
      'CREATE TABLE session_message(id TEXT PRIMARY KEY,session_id TEXT,type TEXT,seq INTEGER,time_created INTEGER,data TEXT)',
    )
    const v2 = db.prepare('INSERT INTO session_message VALUES (?,?,?,?,?,?)')
    for (const [i, variant] of ['extra-high', undefined].entries())
      v2.run(
        `v2-${i}`,
        's',
        'assistant',
        i,
        sinceMs,
        JSON.stringify({
          model: { id: modelID, variant },
          variant: 'low',
          tokens,
        }),
      )
    const storage = join(root, 'storage/message/s')
    await mkdir(storage, { recursive: true })
    await writeFile(
      join(storage, 'legacy.json'),
      JSON.stringify({
        modelID,
        variant: ' medium ',
        time: { created: sinceMs },
        tokens,
      }),
    )
  } finally {
    db.close()
  }
  return options
}

it('adds effort totals without changing the 0.14.0 mixed-source rows or order', async () => {
  // Given
  const options = await mixedHome()
  const sources = await Promise.all([
    readOpenCode(options),
    readCodex(options),
    readClaude(options),
    readAgy(options),
  ])
  const parts = { cacheRead: 0, cacheWrite: 0 }
  // When
  const rows = aggregate(sources.flatMap((source) => source.rows))
  // Then
  expect(payload('device', rows).rows).toStrictEqual(rows)
  expect(rows.map((row) => row.efforts)).toStrictEqual([
    { high: 24 },
    { minimal: 17 },
    { high: 10, xhigh: 10 },
    { max: 12, xhigh: 6, low: 6, medium: 6 },
  ])
  const legacy = rows.map((row) => {
    const { efforts: _, ...original } = row
    return original
  })
  expect(legacy).toStrictEqual([
    {
      date,
      tool: 'agy',
      model: 'gemini-3.1-pro',
      provider: 'google',
      tokens: 24,
      input: 20,
      output: 4,
      reasoning: 1,
      ...parts,
    },
    {
      date,
      tool: 'claude-code',
      model: 'claude-test',
      provider: 'anthropic',
      tokens: 17,
      input: 17,
      output: 0,
      ...parts,
    },
    { ...base, tokens: 40, input: 28, output: 12, reasoning: 0, ...parts },
    {
      date,
      tool: 'opencode',
      model: 'model',
      provider: 'unknown',
      tokens: 36,
      input: 12,
      output: 12,
      reasoning: 6,
      ...parts,
    },
  ])
})
