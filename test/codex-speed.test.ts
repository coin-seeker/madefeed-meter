import { expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { aggregate } from '../src/aggregate'
import { readCodex } from '../src/sources/codex'

const settings = (threadSettings: { readonly service_tier?: string }) => ({
  type: 'event_msg',
  payload: { type: 'thread_settings_applied', thread_settings: threadSettings },
})
const turn = (model = 'gpt-test') => ({
  type: 'turn_context',
  payload: { model },
})
const usage = (total: number) => ({
  type: 'event_msg',
  timestamp: '2026-11-15T15:30:00Z',
  payload: {
    type: 'token_count',
    info: { total_token_usage: { total_tokens: total } },
  },
})
type RolloutEvent = ReturnType<typeof settings | typeof turn | typeof usage>

async function readRows(events: readonly RolloutEvent[], extension = '.jsonl') {
  const home = await mkdtemp(join(tmpdir(), 'madefeed-codex-speed-'))
  try {
    const root = join(home, '.codex/sessions')
    await mkdir(root, { recursive: true })
    const meta = { type: 'session_meta', payload: { model_provider: 'OpenAI' } }
    const text = [meta, ...events]
      .map((event) => JSON.stringify(event))
      .join('\n')
    await writeFile(
      join(root, `rollout-speed${extension}`),
      extension.endsWith('.zst') ? zlib.zstdCompressSync(text) : text,
    )
    const result = await readCodex({
      home,
      sinceMs: Date.parse('2026-11-15'),
      env: {},
    })
    return aggregate(result.rows)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

const row = (model: string, tokens: number) => ({
  date: '2026-11-16',
  tool: 'codex' as const,
  provider: 'openai',
  model,
  tokens,
})

it.each([
  {
    label: 'priority',
    snapshots: [settings({ service_tier: 'priority' })],
    model: 'gpt-test-fast',
  },
  {
    label: 'default',
    snapshots: [settings({ service_tier: 'default' })],
    model: 'gpt-test',
  },
  {
    label: 'flex',
    snapshots: [settings({ service_tier: 'flex' })],
    model: 'gpt-test',
  },
  {
    label: 'a snapshot clears priority',
    snapshots: [settings({ service_tier: 'priority' }), settings({})],
    model: 'gpt-test',
  },
  { label: 'no tier events exist', snapshots: [], model: 'gpt-test' },
])('reports $model when $label', async ({ snapshots, model }) => {
  // Given
  const events = [...snapshots, turn(), usage(100)]
  // When
  const rows = await readRows(events)
  // Then
  expect(rows).toEqual(
    model === 'gpt-test'
      ? [row(model, 100)]
      : [row('gpt-test', 0), row(model, 100)],
  )
})

it.each(['.jsonl', '.jsonl.zst'])(
  'splits token deltas when priority switches to default in %s',
  async (extension) => {
    // Given
    const events = [
      settings({ service_tier: 'priority' }),
      turn(),
      usage(100),
      settings({ service_tier: 'default' }),
      turn(),
      usage(160),
    ]
    // When
    const rows = await readRows(events, extension)
    // Then
    expect(rows).toEqual([row('gpt-test', 60), row('gpt-test-fast', 100)])
  },
)

it('keeps the model unknown until the first turn even with a priority snapshot', async () => {
  // Given
  const events = [
    settings({ service_tier: 'priority' }),
    usage(20),
    turn(),
    usage(100),
  ]
  // When
  const rows = await readRows(events)
  // Then
  expect(rows).toEqual([
    row('gpt-test', 0),
    row('gpt-test-fast', 80),
    row('unknown', 20),
  ])
})

it('validates the suffixed raw model rather than suffixing the unknown fallback', async () => {
  // Given
  const events = [
    settings({ service_tier: 'priority' }),
    turn('invalid model'),
    usage(100),
  ]
  // When
  const rows = await readRows(events)
  // Then
  expect(rows).toEqual([row('unknown', 100)])
})

it('reports the base model with zero tokens on a day that was all priority', async () => {
  // Given an older CLI uploaded this day's usage under the base model.
  const events = [settings({ service_tier: 'priority' }), turn(), usage(100)]
  // When
  const rows = await readRows(events)
  // Then the base-model row is replaced by zero instead of staying beside -fast.
  expect(rows).toContainEqual(row('gpt-test', 0))
})

it('keeps the base model when the suffixed name is too long to upload', async () => {
  // Given a valid 80-character model under the priority tier.
  const model = `gpt-${'x'.repeat(76)}`
  const events = [
    settings({ service_tier: 'priority' }),
    turn(model),
    usage(100),
  ]
  // When
  const rows = await readRows(events)
  // Then
  expect(rows).toEqual([row(model, 100)])
})

it.each(['gpt-test-fast', 'gpt-test-ultrafast'])(
  'does not suffix %s a second time under the priority tier',
  async (model) => {
    // Given
    const events = [
      settings({ service_tier: 'priority' }),
      turn(model),
      usage(100),
    ]
    // When
    const rows = await readRows(events)
    // Then
    expect(rows).toEqual([row(model, 100)])
  },
)
