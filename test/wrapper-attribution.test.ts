import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'bun:test'
import { aggregate } from '../src/aggregate'
import { runCli } from '../src/cli'
import { saveConfig } from '../src/config'
import { cliFixture } from './cli-fixtures'
import { config } from './schedule-fixtures'
import { readSources } from '../src/sources'
import { readAgy } from '../src/sources/agy'
import { readClaude } from '../src/sources/claude'
import { readCodex } from '../src/sources/codex'
import { readOpenCode } from '../src/sources/opencode'
import { database, modelStep } from './agy-fixtures'
import {
  claudeEvent,
  jsonl,
  orcaRegistryPath,
  registry,
  rollout,
} from './wrapper-tools-fixtures'

const ms = Date.parse('2026-11-16T00:00:00Z')

it('does not ask the server to clear omitted Antigravity models when its reading is partial', async () => {
  // Given
  const { home, runtime, bodies } = await cliFixture()
  await saveConfig(home, { ...config, backfill: 'done', backfillRevision: 6 })
  const corrupt = join(home, '.local/share/opencode/opencode.db')
  await mkdir(dirname(corrupt), { recursive: true })
  await writeFile(corrupt, 'not sqlite')
  const plain = join(home, '.gemini/antigravity/conversations')
  const profile = join(
    home,
    '.t3/userdata/providers/antigravity/h/antigravity-acp/conversations',
  )
  for (const dir of [plain, profile]) await mkdir(dir, { recursive: true })
  database(plain, 'plain.db', {
    steps: [modelStep({ id: 'plain', secs: ms / 1000 })],
  })
  database(profile, 'profile.db', {
    steps: [modelStep({ id: 'profile', secs: ms / 1000, model: 1 })],
  })
  // When
  await runCli(['upload', '--no-auto'], runtime)
  // Then
  expect(bodies[0]).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({ tool: 'agy', tokens: 1037 }),
    ]),
  })
  expect(bodies[0]).not.toHaveProperty('completeTools')
})

it.each(['opencode', 'agy'] as const)(
  'withholds only unsafe groups when %s fails',
  (failed) =>
    inHome(async (home) => {
      // Given
      const corrupt =
        failed === 'opencode'
          ? '.local/share/opencode/opencode.db'
          : '.gemini/antigravity/conversations/bad.db'
      await mkdir(dirname(join(home, corrupt)), { recursive: true })
      await writeFile(join(home, corrupt), 'not sqlite')
      await mkdir(join(home, '.t3/userdata'), { recursive: true })
      await mkdir(join(home, '.ao'), { recursive: true })
      const plain = join(home, '.codex/sessions')
      await jsonl(join(plain, 'rollout-plain.jsonl'), rollout('plain', ms, 60))
      const [meta, , count] = rollout('other-provider', ms, 70)
      await jsonl(join(plain, 'rollout-provider.jsonl'), [
        {
          ...meta,
          payload: { id: 'other-provider', model_provider: 'openrouter' },
        },
        { type: 'turn_context', payload: { model: 'gpt-test' } },
        count,
      ])
      await jsonl(
        join(plain, 'rollout-orca.jsonl'),
        rollout('orca', ms, 40, 'orca_desktop'),
      )
      await jsonl(join(plain, 'rollout-other.jsonl'), [
        { type: 'turn_context', payload: { model: 'other-model' } },
        count,
      ])
      await jsonl(
        join(home, '.ccs/codex-instances/p/sessions/rollout-ccs.jsonl'),
        rollout('ccs', ms, 3),
      )
      // When
      const result = await readSources({ home, sinceMs: 0 })
      // Then
      expect(
        failed === 'opencode' ? result.results[2]?.supported : result.agy,
      ).toBe(false)
      const rows = result.results.flatMap((source) => source.rows)
      expect(rows.some(({ tool }) => tool === 't3code')).toBe(false)
      expect(rows.some(({ tool }) => tool === 'ao')).toBe(failed === 'agy')
      expect(
        rows
          .filter(({ tool }) => tool === 'orca')
          .some(({ tokens }) => tokens === 40),
      ).toBe(failed === 'agy')
      if (failed === 'opencode')
        expect(rows.some(({ tool }) => tool === 'orca')).toBe(false)
      expect(
        rows
          .filter(({ tool, model }) => tool === 'codex' && model === 'gpt-test')
          .map(({ tokens }) => tokens)
          .toSorted((a, b) => a - b),
      ).toEqual(failed === 'opencode' ? [] : [60, 70])
      expect(rows).toContainEqual(
        expect.objectContaining({
          tool: 'codex',
          model: 'other-model',
          tokens: 70,
        }),
      )
      expect(rows).toContainEqual(
        expect.objectContaining({ tool: 'ccs', tokens: 3 }),
      )
    }),
)

it('keeps readable Claude usage when a CCS transcript cannot be opened', () =>
  inHome(async (home) => {
    if (process.getuid?.() === 0) return
    // Given
    const wrapper = join(home, '.ccs/instances/p/projects/x')
    const blocked = join(wrapper, 'blocked.jsonl')
    await jsonl(blocked, [claudeEvent('blocked', ms, 99)])
    await jsonl(join(wrapper, 'readable.jsonl'), [
      claudeEvent('wrapper', ms, 3),
    ])
    await jsonl(join(home, '.claude/projects/x/native.jsonl'), [
      claudeEvent('plain', ms, 5),
    ])
    await chmod(blocked, 0)
    try {
      // When
      const result = await readClaude({ home, sinceMs: 0 })
      // Then
      expect(result.supported).toBe(true)
      expect(
        aggregate(result.rows).map(({ tool, tokens }) => [tool, tokens]),
      ).toEqual([
        ['ccs', 3],
        ['claude-code', 5],
      ])
    } finally {
      await chmod(blocked, 0o600)
    }
  }))

it('keeps readable Codex usage when a T3-discovered home contains an unreadable directory', () =>
  inHome(async (home) => {
    if (process.getuid?.() === 0) return
    // Given
    const wrapper = join(home, 'external-codex')
    const blocked = join(wrapper, 'sessions/blocked')
    await jsonl(
      join(blocked, 'rollout-blocked.jsonl'),
      rollout('blocked', ms, 99),
    )
    await jsonl(
      join(wrapper, 'sessions/rollout-readable.jsonl'),
      rollout('wrapper', ms, 3, 'T3 Code'),
    )
    await jsonl(
      join(home, '.codex/sessions/rollout-native.jsonl'),
      rollout('plain', ms, 5),
    )
    const settings = join(home, '.t3/userdata/settings.json')
    await mkdir(dirname(settings), { recursive: true })
    await writeFile(
      settings,
      JSON.stringify({ providers: { codex: { homePath: wrapper } } }),
    )
    await chmod(blocked, 0)
    try {
      // When
      const result = await readCodex({ home, sinceMs: 0 })
      // Then
      expect(result.supported).toBe(true)
      expect(
        aggregate(result.rows).map(({ tool, tokens }) => [tool, tokens]),
      ).toEqual([
        ['codex', 5],
        ['t3code', 3],
      ])
    } finally {
      await chmod(blocked, 0o700)
    }
  }))
async function inHome(run: (home: string) => Promise<void>) {
  const home = await mkdtemp(join(tmpdir(), 'meter-attribution-'))
  try {
    await run(home)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}

it('prefers Claude markers and registry to ownership but keeps the first duplicate attribution', () =>
  inHome(async (home) => {
    // Given
    await registry(
      join(home, orcaRegistryPath),
      `CREATE TABLE provider_links(agent, provider_session_id, wsl_distro);
    INSERT INTO provider_links VALUES ('claude','marked',''),('claude','linked','');`,
    )
    await jsonl(join(home, '.claude/projects/p/log.jsonl'), [
      claudeEvent('shared', ms, 1),
    ])
    await jsonl(join(home, '.ccs/instances/p/projects/p/log.jsonl'), [
      claudeEvent('linked', ms, 2),
      claudeEvent('marked', ms, 4, 't3-code'),
      claudeEvent('shared', ms, 8, 'orca'),
    ])
    // When
    const result = await readClaude({ home, sinceMs: 0 })
    // Then
    expect(result.rows.map(({ tool, tokens }) => [tool, tokens])).toEqual([
      ['claude-code', 8],
      ['orca', 2],
      ['t3code', 4],
    ])
  }))

it('uses the first Codex metadata and first home, and prefers plain files within one home', () =>
  inHome(async (home) => {
    // Given
    await registry(
      join(home, orcaRegistryPath),
      `CREATE TABLE provider_links(agent, provider_session_id, wsl_distro);
    INSERT INTO provider_links VALUES ('codex','linked','');`,
    )
    const plain = join(home, '.codex/sessions')
    await jsonl(join(plain, 'rollout-dup.jsonl'), rollout('linked', ms, 3))
    await writeFile(join(plain, 'rollout-dup.jsonl.zst'), 'invalid zstd')
    await jsonl(
      join(home, '.ccs/codex-instances/p/sessions/rollout-dup.jsonl'),
      rollout('other', ms, 31),
    )
    await jsonl(join(plain, 'rollout-marker.jsonl'), [
      ...rollout('linked', ms, 5, 'agent-orchestrator'),
      ...rollout('later', ms, 12, 'T3 Code'),
    ])
    await jsonl(
      join(plain, 'rollout-orca.jsonl'),
      rollout('other', ms, 17, 'orca_desktop'),
    )
    // When
    const result = await readCodex({ home, sinceMs: 0 })
    // Then
    expect(
      aggregate(result.rows).map(({ tool, tokens }) => [tool, tokens]),
    ).toEqual([
      ['ao', 12],
      ['orca', 20],
    ])
  }))

it('uses the OpenCode SQLite session id and legacy JSON sessionID', () =>
  inHome(async (home) => {
    // Given
    await registry(
      join(home, orcaRegistryPath),
      `CREATE TABLE provider_links(agent, provider_session_id, wsl_distro);
    INSERT INTO provider_links VALUES ('opencode2','linked','');`,
    )
    await registry(
      join(home, '.t3/userdata/statev2.sqlite'),
      `CREATE TABLE orchestration_v2_projection_provider_threads(payload_json);
    INSERT INTO orchestration_v2_projection_provider_threads VALUES ('{"driver":"opencode","nativeThreadRef":{"nativeId":"legacy"}}');`,
    )
    const root = join(home, '.local/share/opencode')
    await registry(
      join(root, 'opencode.db'),
      `CREATE TABLE message(id, session_id, time_created, data);
    INSERT INTO message VALUES ('a','linked',${ms},'{"modelID":"gpt-test","tokens":{"input":5}}'),('b','plain',${ms},'{"modelID":"gpt-test","tokens":{"input":7}}');`,
    )
    await jsonl(join(root, 'storage/message/legacy.json'), [
      {
        id: 'legacy',
        sessionID: 'legacy',
        time: { created: ms },
        modelID: 'gpt-test',
        tokens: { input: 11 },
      },
    ])
    // When
    const result = await readOpenCode({ home, sinceMs: 0 })
    // Then
    expect(
      aggregate(result.rows).map(({ tool, tokens }) => [tool, tokens]),
    ).toEqual([
      ['opencode', 7],
      ['orca', 5],
      ['t3code', 11],
    ])
  }))

it('merges Antigravity responses from plain and T3 profiles once under agy', () =>
  inHome(async (home) => {
    // Given
    const plain = join(home, '.gemini/antigravity/conversations')
    const profile = join(
      home,
      '.t3/userdata/providers/antigravity/h/antigravity-acp/conversations',
    )
    for (const dir of [plain, profile]) await mkdir(dir, { recursive: true })
    database(plain, 'plain.db', { steps: [modelStep({ id: 'shared' })] })
    database(profile, 'profile.db', {
      steps: [modelStep({ id: 'shared' }), modelStep({ id: 't3' })],
    })
    // When
    const result = await readAgy({ home, sinceMs: 0 })
    // Then
    expect(
      aggregate(result.rows).map(({ tool, tokens }) => [tool, tokens]),
    ).toEqual([
      ['agy', 1037],
      ['t3code', 1037],
    ])
  }))

it.each(['valid', 'missing row', 'unreadable', 'absent'])(
  'zeroes obsolete attribution with a %s registry',
  (state) =>
    inHome(async (home) => {
      // Given
      await jsonl(join(home, '.claude/projects/p/log.jsonl'), [
        claudeEvent('linked', ms, 13),
      ])
      const db = join(home, orcaRegistryPath)
      if (state === 'valid' || state === 'missing row')
        await registry(
          db,
          `CREATE TABLE provider_links(agent, provider_session_id, wsl_distro); ${state === 'valid' ? "INSERT INTO provider_links VALUES ('claude','linked','');" : ''}`,
        )
      if (state === 'unreadable') {
        await mkdir(dirname(db), { recursive: true })
        await writeFile(db, 'not sqlite')
      }
      // When
      const result = (await readSources({ home, sinceMs: 0 })).results[0]
      // Then
      expect(result?.supported).toBe(true)
      expect(
        aggregate(result?.rows ?? []).map(({ tool, tokens }) => [tool, tokens]),
      ).toEqual(
        state === 'absent'
          ? [['claude-code', 13]]
          : [
              ['claude-code', state === 'valid' ? 0 : 13],
              ['orca', state === 'valid' ? 13 : 0],
            ],
      )
    }),
)

it('does not clear the base model of a withheld launcher fast row', () =>
  inHome(async (home) => {
    // Given OpenCode cannot be read, so Orca usage is withheld.
    const corrupt = join(home, '.local/share/opencode/opencode.db')
    await mkdir(dirname(corrupt), { recursive: true })
    await writeFile(corrupt, 'not sqlite')
    const [meta, turn, count] = rollout('orca', ms, 40, 'orca_desktop')
    await jsonl(join(home, '.codex/sessions/rollout-orca.jsonl'), [
      meta,
      {
        type: 'event_msg',
        payload: {
          type: 'thread_settings_applied',
          thread_settings: { service_tier: 'priority' },
        },
      },
      turn,
      count,
    ])
    // When
    const result = await readSources({ home, sinceMs: 0 })
    // Then neither the fast row nor a zero for its base model is uploaded.
    const rows = result.results.flatMap((source) => source.rows)
    expect(rows.filter(({ model }) => model.startsWith('gpt-test'))).toEqual([])
    expect(
      result.withheldRows.some(
        ({ tool, model, tokens }) =>
          tool === 'orca' && model === 'gpt-test-fast' && tokens === 40,
      ),
    ).toBe(true)
  }))
