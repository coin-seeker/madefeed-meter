import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'bun:test'
import { readGjc } from '../src/sources/gjc'
import { readJunie } from '../src/sources/junie'
import { readKimchi } from '../src/sources/kimchi'
import { readMimo } from '../src/sources/mimo'
import { readMuse } from '../src/sources/muse'
import { readRoo } from '../src/sources/roo'
import { readVibe } from '../src/sources/vibe'
import { fixture, ms } from './t8-fixture'

let store: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => {
  store = await fixture()
})
afterEach(async () => store.remove())
const options = () => ({ home: store.home, sinceMs: ms, env: {} })
const date = '2026-11-17'

it.each([
  readGjc,
  readKimchi,
  readJunie,
  readMimo,
  readMuse,
  readRoo,
  readVibe,
])('returns empty without installed data: %s', async (reader) => {
  expect(await reader(options())).toEqual({ supported: true, rows: [] })
})

it.each([
  ['gjc', readGjc, '.gjc/agent/sessions'],
  ['kimchi', readKimchi, '.config/kimchi/harness/sessions'],
] as const)(
  'deduplicates %s response snapshots across forks before applying the cutoff',
  async (tool, reader, root) => {
    const message = {
      role: 'assistant',
      model: 'gpt-4o',
      timestamp: ms,
      content: 'private',
      usage: {
        input: 12,
        output: 3,
        cacheRead: 5,
        cacheWrite: 2,
        totalTokens: 22,
      },
    }
    const event = {
      type: 'message',
      id: 'one',
      message: { ...message, responseId: 'response' },
    }
    await store.lines(`${root}/project/main.jsonl`, [
      { type: 'session', id: 'main' },
      event,
      {
        ...event,
        id: 'two',
        message: { ...message, responseId: 'old', timestamp: ms - 1 },
      },
      '{',
    ])
    await store.lines(`${root}/project/fork.jsonl`, [
      { type: 'session', id: 'fork' },
      { ...event, id: 'copy' },
      { ...event, message: { ...message, responseId: 'old' } },
      { ...event, message: { ...message, timestamp: null } },
      { ...event, message: { ...message, role: 'user' } },
    ])
    const result = await reader(options())
    expect(result.rows).toEqual([
      {
        date,
        tool,
        provider: 'openai',
        model: 'gpt-4o',
        input: 12,
        output: 3,
        cacheRead: 5,
        cacheWrite: 2,
        tokens: 22,
      },
    ])
  },
)

it('reads GJC profile children and XDG paths without merging distinct calls', async () => {
  const event = {
    type: 'message',
    timestamp: new Date(ms).toISOString(),
    message: { role: 'assistant', model: 'gpt-4o', usage: { output: 7 } },
  }
  await store.lines('.gjc/profiles/p/agent/sessions/project/main/1-run.jsonl', [
    { ...event, id: 'a' },
  ])
  await store.lines('data/gjc/sessions/project/main.jsonl', [
    { ...event, id: 'b' },
  ])
  const result = await readGjc({
    ...options(),
    env: { XDG_DATA_HOME: join(store.home, 'data') },
  })
  expect(result.rows.reduce((total, row) => total + row.tokens, 0)).toBe(14)
})

it('counts Muse completions once using microseconds, duration and nested cache/response semantics', async () => {
  const event = {
    kind: 'model_completed',
    model: 'muse-spark',
    usage: {
      input_tokens: 10,
      cached_tokens: 4,
      output_tokens: 5,
      reasoning_tokens: 3,
      cache_write_tokens: 1,
    },
    duration_ms: 10,
  }
  const line = {
    payload_type: 'runtime.session',
    stream: { id: 'stream' },
    sequence: 1,
    recorded_at: (ms + 10) * 1000,
    payload: { event },
  }
  await store.lines('.local/share/muse/sessions/day/subagent/a/session.jsonl', [
    line,
    line,
    { ...line, sequence: 2, recorded_at: ms + 9 },
    {
      ...line,
      sequence: 3,
      payload: { event: { ...event, kind: 'workflow_child_lifecycle' } },
    },
    { ...line, sequence: 4, recorded_at: null },
  ])
  expect((await readMuse(options())).rows).toEqual([
    {
      date,
      tool: 'muse',
      provider: 'meta',
      model: 'muse-spark',
      tokens: 16,
      input: 6,
      output: 5,
      reasoning: 3,
      cacheRead: 4,
      cacheWrite: 1,
    },
  ])
})

it('counts distinct Junie usage slots, not duplicate events or state updates', async () => {
  const usage = {
    model: 'gpt-4o',
    time: 1,
    inputTokens: 6,
    outputTokens: 3,
    reasoningTokens: 2,
    cacheInputTokens: 1,
    cacheCreateTokens: 4,
  }
  const line = {
    timestampMs: ms + 1,
    event: {
      agentEvent: {
        kind: 'LlmResponseMetadataEvent',
        modelUsage: [usage, usage],
      },
    },
  }
  await store.lines('.junie/sessions/a/events.jsonl', [
    line,
    line,
    { ...line, kind: 'AgentStateUpdatedEvent' },
    { ...line, timestampMs: ms },
    { ...line, timestampMs: null },
  ])
  const result = await readJunie(options())
  expect(result.rows.reduce((total, row) => total + row.tokens, 0)).toBe(32)
  expect(result.rows[0]?.date).toBe(date)
})

it('keeps the largest MiMo snapshot across channels and forked rows', async () => {
  for (const channel of ['', '-dev']) {
    const path = await store.put(
      `.local/share/mimocode/mimocode${channel}.db`,
      '',
    )
    const db = new DatabaseSync(path)
    try {
      db.exec('CREATE TABLE message(id TEXT, session_id TEXT, data TEXT)')
      const insert = db.prepare('INSERT INTO message VALUES(?,?,?)')
      const message = {
        id: 'same',
        role: 'assistant',
        modelID: 'mimo-v2',
        time: { created: ms / 1000 },
        tokens: {
          input: 10,
          output: channel ? 5 : 1,
          reasoning: 2,
          cache: { read: 3, write: 1 },
        },
        body: 'private',
      }
      insert.run('a', 'original', JSON.stringify(message))
      insert.run('b', 'fork', JSON.stringify(message))
      const anonymous = JSON.stringify({
        ...message,
        id: undefined,
        tokens: { input: 4 },
      })
      insert.run('e', 'original', anonymous)
      insert.run('f', 'fork', anonymous)
      insert.run(
        'c',
        'old',
        JSON.stringify({ ...message, id: 'older', time: { created: ms - 1 } }),
      )
      insert.run('d', 'invalid', '{')
    } finally {
      db.close()
    }
  }
  expect((await readMimo(options())).rows).toEqual([
    {
      tool: 'mimo',
      date,
      model: 'mimo-v2',
      provider: 'xiaomi',
      tokens: 25,
      input: 14,
      output: 7,
      reasoning: 2,
      cacheRead: 3,
      cacheWrite: 1,
    },
  ])
})

it('rejects a corrupt MiMo database without exposing paths', async () => {
  await store.put('.local/share/mimocode/mimocode.db', 'private')
  const result = await readMimo(options())
  expect(result).toMatchObject({ supported: false, rows: [] })
  expect(JSON.stringify(result)).not.toContain(store.home)
})
