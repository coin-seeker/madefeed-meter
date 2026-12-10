import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { aggregate } from '../src/aggregate'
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
