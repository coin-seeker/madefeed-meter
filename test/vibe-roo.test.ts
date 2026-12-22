import { afterEach, beforeEach, expect, it } from 'bun:test'
import { readRoo } from '../src/sources/roo'
import { readVibe } from '../src/sources/vibe'
import { fixture, ms } from './t8-fixture'

let store: Awaited<ReturnType<typeof fixture>>
beforeEach(async () => {
  store = await fixture()
})
afterEach(async () => store.remove())
const options = () => ({ home: store.home, sinceMs: ms, env: {} })
const meta = {
  session_id: 'one',
  start_time: new Date(ms).toISOString(),
  end_time: new Date(ms + 86400000).toISOString(),
  config: { active_model: 'devstral-small' },
}
const root = '.vibe/logs/session'

it('anchors Vibe revisions to start, retaining only the largest session snapshot', async () => {
  const stats = {
    session_prompt_tokens: 40,
    session_cached_tokens: 15,
    session_completion_tokens: 7,
  }
  await store.put(`${root}/session_one.json`, {
    metadata: { ...meta, stats: { ...stats, session_completion_tokens: 1 } },
  })
  await store.put(`${root}/session_one/meta.json`, { ...meta, stats })
  await store.put(`${root}/session_two/meta.json`, {
    ...meta,
    start_time: undefined,
    session_id: 'two',
    stats,
  })
  expect((await readVibe(options())).rows).toEqual([
    {
      tool: 'vibe',
      model: 'devstral-small',
      provider: 'mistral',
      date: '2026-11-17',
      input: 25,
      output: 7,
      cacheRead: 15,
      cacheWrite: 0,
      tokens: 47,
    },
  ])
})

it('counts Vibe calls once, not journal replays, folds and generation totals together', async () => {
  const base = `${root}/unified/one`
  await store.put(`${base}/meta.json`, meta)
  await store.put(`${base}/CURRENT`, { generation: '0001' })
  await store.put(`${base}/generations/0001/projection-state.json`, {
    snapshot: {
      session: {
        tokenUsage: { inputTokens: 30, outputTokens: 6, cachedInputTokens: 10 },
      },
    },
  })
  const call = {
    type: 'action_result',
    sequence: 1,
    payload: {
      result: {
        type: 'completion_succeeded',
        result: {
          usage: {
            input_tokens: 20,
            output_tokens: 5,
            cached_input_tokens: 4,
            reasoning_tokens: 2,
          },
        },
      },
    },
  }
  await store.lines(`${base}/journal/1.jsonl`, [
    call,
    call,
    '{',
    {
      type: 'projection_delta',
      payload: {
        delta: [
          {
            op: 'set_envelope',
            state: {
              session: {
                tokenUsage: {
                  inputTokens: 33,
                  outputTokens: 7,
                  cachedInputTokens: 11,
                },
              },
            },
          },
        ],
      },
    },
  ])
  expect((await readVibe(options())).rows).toMatchObject([
    { input: 22, cacheRead: 11, output: 7, tokens: 40 },
  ])
})

it('uses only finalized Roo request metrics and removes cache overlap and copied tasks', async () => {
  const task =
    '.config/Code/User/globalStorage/rooveterinaryinc.roo-cline/tasks'
  const entry = {
    type: 'say',
    say: 'api_req_started',
    ts: ms,
    modelInfo: { modelId: 'claude-sonnet-4' },
    text: JSON.stringify({
      tokensIn: 15,
      tokensOut: 7,
      cacheReads: 4,
      cacheWrites: 3,
      request: 'private',
    }),
  }
  await store.put(`${task}/a/ui_messages.json`, [
    entry,
    { ...entry, partial: true, ts: ms + 1 },
    { ...entry, ts: ms - 1 },
    { ...entry, text: '{' },
    { ...entry, ts: ms + 3, say: 'text' },
  ])
  await store.put(`${task}/b/ui_messages.json`, [entry])
  expect((await readRoo(options())).rows).toEqual([
    {
      tool: 'roo',
      model: 'claude-sonnet-4',
      provider: 'anthropic',
      date: '2026-11-17',
      tokens: 22,
      input: 8,
      output: 7,
      cacheRead: 4,
      cacheWrite: 3,
    },
  ])
})
