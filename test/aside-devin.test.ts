import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { expect, it } from 'bun:test'
import { readAside } from '../src/sources/aside'
import { readDevin } from '../src/sources/devin'
import { database, homeFixture } from './t9-sqlite-fixtures'

const sinceMs = Date.parse('2026-10-01T15:00:00Z')
const account = '.aside/u/demo'
const cli = '.local/share/devin/cli'
const aside = {
  role: 'assistant',
  model: 'claude-sonnet-4',
  provider: 'claude-code',
  responseId: 'r',
  timestamp: sinceMs,
  usage: {
    input: 12,
    output: 5,
    reasoning: 8,
    cacheRead: 7,
    cacheWrite: 4,
    cacheWrite1h: 3,
    totalTokens: 28,
  },
}
const metadata = {
  request_id: 'r',
  generation_model: 'gpt-5',
  metrics: {
    input_tokens: 11,
    output_tokens: 9,
    cache_read_tokens: 6,
    cache_creation_tokens: 4,
    total_time_ms: 2000,
  },
}
const reply = { role: 'assistant', metadata }
function node(id: number, message: unknown, at: unknown = sinceMs) {
  return { kind: 'node', node: { id, message }, at }
}
function log(path: string, lines: readonly unknown[]) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(
    path,
    lines.map((line) => JSON.stringify(line)).join('\n') + '\n{',
  )
}

it('deduplicates Aside across WAL and JSONL by normalized vendor before filtering', async () => {
  const home = homeFixture()
  const db = database(
    join(home, account, 'bayside.sqlite'),
    `PRAGMA journal_mode=WAL; CREATE TABLE bayside_events(session TEXT,seq INTEGER,at INTEGER,kind TEXT,body TEXT)`,
  )
  try {
    const insert = db.prepare(
      "INSERT INTO bayside_events VALUES('s',?,?, 'message',?)",
    )
    insert.run(
      1,
      sinceMs,
      JSON.stringify({
        message: { ...aside, provider: 'AI-GATEWAY', timestamp: sinceMs - 1 },
      }),
    )
    insert.run(
      2,
      sinceMs,
      JSON.stringify({
        message: { ...aside, provider: 'Other', timestamp: null },
      }),
    )
    log(join(home, account, 'sessions/s/messages.jsonl'), [
      aside,
      { ...aside, provider: 'other' },
    ])
    const result = await readAside({ home, sinceMs })
    expect(result.rows).toEqual([
      {
        tool: 'aside',
        date: '2026-10-02',
        model: 'claude-sonnet-4',
        provider: 'other',
        tokens: 28,
        input: 12,
        output: 5,
        cacheRead: 7,
        cacheWrite: 4,
        reasoning: 5,
      },
    ])
  } finally {
    db.close()
  }
})

it('keeps distinct id-less replies but never uses mtime, credentials or cost as usage', async () => {
  const home = homeFixture()
  const root = join(home, 'custom')
  const anonymous = { ...aside, responseId: null }
  log(join(root, 'u/a/sessions/b/messages.jsonl'), [
    anonymous,
    anonymous,
    { ...aside, timestamp: null },
    { ...aside, role: 'user' },
    { ...aside, usage: { cost: { total: 1 } } },
  ])
  log(join(root, 'u/a/credentials.jsonl'), [aside])
  const result = await readAside({ home, sinceMs, env: { ASIDE_HOME: root } })
  expect(result.rows.map((row) => row.tokens)).toEqual([28, 28])
})

it('matches Devin requests by session across formats before filtering even when the log is older', async () => {
  const home = homeFixture()
  const root = join(home, cli)
  const db = database(
    join(root, 'sessions.db'),
    `CREATE TABLE sessions(id TEXT,model TEXT); INSERT INTO sessions VALUES ('a','adaptive'),('b','fusion-test');CREATE TABLE message_nodes(row_id INTEGER PRIMARY KEY,session_id TEXT,created_at INTEGER,chat_message TEXT)`,
  )
  for (const session of ['a', 'b', 'b'])
    db.prepare('INSERT INTO message_nodes VALUES(NULL,?,?,?)').run(
      session,
      sinceMs / 1000,
      JSON.stringify(reply),
    )
  db.close()
  const dir = join(root, 'sessions/alias')
  log(join(dir, 'log.jsonl'), [
    node(1, {
      ...reply,
      metadata: { ...metadata, created_at: '2026-10-01T14:59:59.999Z' },
    }),
  ])
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ id: 'a' }))
  const result = await readDevin({ home, sinceMs })
  expect(result.rows).toEqual([
    {
      tool: 'devin',
      date: '2026-10-02',
      model: 'gpt-5',
      provider: 'openai',
      input: 11,
      output: 9,
      cacheRead: 6,
      cacheWrite: 4,
      tokens: 30,
    },
  ])
})

it('folds last node state before request dedup and excludes num_tokens, routing modes and undated events', async () => {
  const home = homeFixture()
  const root = join(home, 'custom')
  const final = {
    ...reply,
    metadata: {
      ...metadata,
      request_id: 'final',
      metrics: { output_tokens: 8 },
    },
  }
  log(join(root, 'sessions/a/log.jsonl'), [
    node(1, reply),
    node(1, final, sinceMs / 1000),
    node(2, final),
    node(3, reply),
    node(3, null),
    node(4, {
      ...reply,
      metadata: { num_tokens: 55, generation_model: 'gpt-5' },
    }),
    node(5, {
      ...reply,
      metadata: { ...metadata, generation_model: 'fusion-abc' },
    }),
    node(6, reply, null),
  ])
  const result = await readDevin({
    home,
    sinceMs,
    env: { DEVIN_CLI_HOME: root },
  })
  expect(result.rows.map((row) => row.tokens)).toEqual([8])
})

for (const reader of [readAside, readDevin]) {
  it(`${reader.name} treats absent stores as empty`, async () => {
    expect(await reader({ home: homeFixture(), sinceMs })).toEqual({
      supported: true,
      rows: [],
    })
  })
  it(`${reader.name} discards partial data when SQLite is corrupt`, async () => {
    const home = homeFixture()
    log(join(home, account, 'sessions/s/messages.jsonl'), [aside])
    log(join(home, cli, 'sessions/s/log.jsonl'), [node(1, reply)])
    writeFileSync(join(home, account, 'bayside.sqlite'), 'broken')
    writeFileSync(join(home, cli, 'sessions.db'), 'broken')
    expect(await reader({ home, sinceMs })).toMatchObject({
      supported: false,
      rows: [],
    })
  })
}
