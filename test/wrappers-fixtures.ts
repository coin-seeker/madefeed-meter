import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { database as agyDatabase, modelStep } from './agy-fixtures'
import { database as openCodeDatabase } from './opencode-fixtures'
import { t3Ledger } from './t3-ledger-fixtures'

async function put(path: string, lines: readonly unknown[]) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, lines.map((line) => JSON.stringify(line)).join('\n'))
}
const rollout = (at: string, total: number) => [
  { type: 'turn_context', payload: { model: 'gpt-test' } },
  {
    type: 'event_msg',
    timestamp: at,
    payload: {
      type: 'token_count',
      info: { total_token_usage: { total_tokens: total } },
    },
  },
]
const message = (at: string, id: string, input: number) => ({
  type: 'assistant',
  timestamp: at,
  requestId: `request-${id}`,
  message: {
    id,
    model: 'claude-sonnet-4-5',
    usage: { input_tokens: input, output_tokens: 5 },
  },
})

/**
 * A home where every agent ran through T3 Code or Orca: nothing but one shared
 * Codex rollout sits where the agents keep their records by default.
 */
export async function wrappersFixture(now = Date.now()) {
  const home = await mkdtemp(join(tmpdir(), 'madefeed-wrappers-'))
  const at = new Date(now).toISOString()
  const orca = join(home, 'Library/Application Support/orca')
  const state = join(home, '.t3/userdata')
  const ledger = join(state, 'statev2.sqlite')
  // Orca: a Codex account whose rollout is also linked into ~/.codex.
  for (const codex of [
    join(orca, 'codex-accounts/a/home'),
    join(home, '.codex'),
  ])
    await put(join(codex, 'sessions/rollout-orca.jsonl'), rollout(at, 70))
  await put(join(orca, 'claude-profiles/p/home/projects/x/s.jsonl'), [
    message(at, 'orca', 10),
  ])
  const managed = join(orca, 'managed-data-accounts/opencode/acc/data/opencode')
  await mkdir(managed, { recursive: true })
  const db = openCodeDatabase(managed)
  try {
    db.prepare('INSERT INTO message VALUES (?,?,?,?,?)').run(
      'managed',
      's',
      now,
      now,
      JSON.stringify({ modelID: 'model', tokens: { total: 7 } }),
    )
  } finally {
    db.close()
  }
  // T3 Code: instance homes from settings.json.
  await put(join(home, 't3-codex/sessions/rollout-t3.jsonl'), rollout(at, 30))
  await put(join(home, 't3-claude/projects/y/s.jsonl'), [message(at, 't3', 20)])
  await put(join(state, 'settings.json'), [
    {
      providerInstances: {
        'codex-work': { driver: 'codex', config: { homePath: '~/t3-codex' } },
        'claude-work': {
          driver: 'claudeAgent',
          environment: [
            {
              name: 'CLAUDE_CONFIG_DIR',
              value: join(home, 't3-claude'),
              sensitive: false,
            },
          ],
        },
      },
    },
  ])
  // T3 Code "Gemini": conv-a has no database, conv-b has one with usage.
  t3Ledger(
    ledger,
    [
      { id: 'th-a', nativeId: 'conv-a' },
      { id: 'th-b', nativeId: 'conv-b' },
    ],
    [
      {
        id: 'turn-a',
        thread: 'th-a',
        completedAt: at,
        model: 'gemini-4-neon',
        usage: { inputTokens: 1200, cachedInputTokens: 200, outputTokens: 300 },
      },
      {
        id: 'turn-b',
        thread: 'th-b',
        completedAt: at,
        model: 'gemini-4-neon',
        usage: { inputTokens: 5000, outputTokens: 100 },
      },
    ],
  )
  const conversations = join(
    state,
    'providers/antigravity/h1/antigravity-acp/conversations',
  )
  await mkdir(conversations, { recursive: true })
  agyDatabase(conversations, 'conv-b.db', {
    steps: [modelStep({ secs: Math.floor(now / 1000) })],
  })
  return {
    home,
    ledger,
    remove: () => rm(home, { recursive: true, force: true }),
  }
}
