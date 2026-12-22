import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'bun:test'
import { runCli } from '../src/cli'
import { VERSION } from '../src/cli-options'
import { BACKFILL_REVISION } from '../src/backfill'
import { readConfig, saveConfig } from '../src/config'
import { config } from './schedule-fixtures'
import { cliFixture } from './cli-fixtures'
import { zstdDecompressor } from '../src/zstd'
import type { UsageRow } from '../src/aggregate'
import {
  claudeEvent,
  jsonl,
  orcaRegistryPath,
  registry,
  rollout,
} from './wrapper-tools-fixtures'

it.each([
  { date: '2026-11-15', expected: 100 },
  { date: '2026-11-16', expected: null },
])(
  'recovers withheld Codex usage only before approval (usage date $date)',
  async ({ date, expected }) => {
    // Given
    const { runtime, home, output } = await cliFixture()
    const openCodeRoot = join(home, '.local/share/opencode')
    await mkdir(openCodeRoot, { recursive: true })
    await writeFile(join(openCodeRoot, 'opencode.db'), 'not sqlite')
    const sessions = join(home, '.codex/sessions')
    const ms = Date.parse(`${date}T00:00:00Z`)
    await jsonl(
      join(sessions, 'rollout-orca.jsonl'),
      rollout('orca', ms, 40, 'orca_desktop'),
    )
    await jsonl(join(sessions, 'rollout-plain.jsonl'), rollout('plain', ms, 60))
    const bodies: { rows: UsageRow[]; backfill?: true }[] = []

    // When
    await runCli(['login', '--url', config.url, '--no-auto', '--json'], {
      ...runtime,
      fetch: async (input, init) => {
        if (!String(input).endsWith('/usage')) return runtime.fetch(input, init)
        const body: (typeof bodies)[number] = JSON.parse(String(init?.body))
        bodies.push(body)
        return Response.json({
          accepted: body.rows.length,
          ignored: 0,
          attributedFrom: '2026-11-16',
          weekTokens: 0,
          votesGranted: 0,
        })
      },
    })

    // Then
    expect(
      bodies
        .find((body) => body.backfill)
        ?.rows.filter((row) => row.tool === 'codex'),
    ).toEqual(
      expected === null
        ? []
        : [
            {
              date,
              tool: 'codex',
              model: 'gpt-test',
              provider: 'openai',
              tokens: expected,
            },
          ],
    )
    expect(bodies.map(({ backfill }) => backfill)).toEqual([undefined, true])
    expect(bodies[0]?.rows).toEqual([])
    expect(
      bodies.flatMap(({ rows }) => rows).some(({ tool }) => tool === 'orca'),
    ).toBe(false)
    expect((await readConfig(home))?.backfillRevision).toBe(BACKFILL_REVISION)
    expect(JSON.parse(output.join(''))).toMatchObject({
      accepted: expected === null ? 2 : 3,
      ignored: 0,
    })
  },
)

it.each(['2026-11-16', undefined, '2026-11-31'])(
  'keeps provider groups intact in launcher history with attributedFrom=%s',
  async (attributedFrom) => {
    // Given
    const { runtime, home, output } = await cliFixture()
    await saveConfig(home, { ...config, backfill: 'done', backfillRevision: 5 })
    const today = Date.parse('2026-11-16T00:00:00Z')
    const old = today - 86_400_000
    const claude = (id: string, ms: number, tokens: number) => {
      const event = claudeEvent(id, ms, tokens)
      return { ...event, message: { ...event.message, model: 'gpt-test' } }
    }
    await jsonl(join(home, '.ccs/instances/p/projects/p/log.jsonl'), [
      claude('now', today, 9),
      claude('old', old, 11),
    ])
    await registry(
      join(home, orcaRegistryPath),
      `CREATE TABLE provider_links(agent,provider_session_id,wsl_distro);
    INSERT INTO provider_links VALUES ('opencode','linked','');`,
    )
    const db = join(home, '.local/share/opencode/opencode.db')
    await registry(
      db,
      `CREATE TABLE message(id,session_id,time_created,data);
    INSERT INTO message VALUES
      ('a','plain',${today},'{"modelID":"gpt-test","providerID":"openai","tokens":{"input":31}}'),
      ('b','plain',${today},'{"modelID":"gpt-test","providerID":"openrouter","tokens":{"input":53}}'),
      ('c','linked',${today},'{"modelID":"gpt-test","providerID":"openai","tokens":{"input":17}}');`,
    )
    const bodies: { rows: UsageRow[]; backfill?: true }[] = []
    // When
    await runCli(['upload', '--no-auto', '--json'], {
      ...runtime,
      zstd: zstdDecompressor() ?? null,
      fetch: async (_, init) => {
        const body: (typeof bodies)[number] = JSON.parse(String(init?.body))
        bodies.push(body)
        const accepted = body.backfill
          ? body.rows.length
          : body.rows.filter((r) => attributedFrom && r.date >= attributedFrom)
              .length
        return Response.json({
          accepted,
          ignored: body.rows.length - accepted,
          attributedFrom,
          weekTokens: 0,
          votesGranted: 0,
        })
      },
    })
    // Then
    const opencode = bodies[0]?.rows.filter((r) => r.tool === 'opencode')
    expect(opencode?.map((r) => [r.provider, r.tokens])).toEqual([
      ['openai', 31],
      ['openrouter', 53],
    ])
    expect(bodies[0]?.rows).toContainEqual(
      expect.objectContaining({ tool: 'ccs', tokens: 9 }),
    )
    expect(bodies[0]?.rows.some((r) => r.tool === 'gemini')).toBe(false)
    expect(bodies[0]?.backfill).toBeUndefined()
    if (attributedFrom === '2026-11-16') {
      expect(bodies).toHaveLength(2)
      expect(bodies[1]?.backfill).toBe(true)
      expect(bodies[1]?.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            date: '2026-11-15',
            tool: 'claude-code',
            tokens: 11,
          }),
          expect.objectContaining({ tool: 'gemini' }),
        ]),
      )
      expect(
        bodies[1]?.rows.every(
          (r) => r.tool === 'claude-code' || r.tool === 'gemini',
        ),
      ).toBe(true)
      expect(JSON.parse(output.join(''))).toMatchObject({ ignored: 0 })
      expect((await readConfig(home))?.backfillRevision).toBe(6)
    } else {
      expect(bodies).toHaveLength(1)
      expect((await readConfig(home))?.backfillRevision).toBe(5)
    }
  },
)

it.each(['login', 'upload'])(
  'uploads exactly thirty days after fresh %s saves its token',
  async (command) => {
    // Given: today, the inclusive thirty-day boundary, and a record just outside it.
    const { runtime, home, bodies, output } = await cliFixture()
    await writeFile(
      join(home, '.gemini/tmp/session.json'),
      JSON.stringify({
        messages: ['2026-11-16', '2026-10-18', '2026-10-17'].map((date) => ({
          type: 'gemini',
          model: date,
          timestamp: `${date}T00:00:00Z`,
          tokens: { total: 1 },
        })),
      }),
    )
    // When: authentication writes a source record, proving collection happens afterwards.
    await runCli(
      [command, '--url', config.url, '--days', '1', '--no-auto', '--json'],
      {
        ...runtime,
        zstd: null,
        fetch: async (input, init) => {
          if (String(input).endsWith('/usage')) {
            expect((await readConfig(home))?.deviceToken).toBe('mfd_test')
          }
          if (String(input).endsWith('/token')) {
            await writeFile(
              join(home, '.gemini/tmp/after-token.json'),
              JSON.stringify({
                type: 'gemini',
                model: 'after-token',
                timestamp: '2026-11-16T00:00:00Z',
                tokens: { total: 2 },
              }),
            )
          }
          return runtime.fetch(input, init)
        },
      },
    )
    // Then
    expect(bodies).toEqual([
      {
        deviceName: expect.any(String),
        cliVersion: VERSION,
        machineId: 'a'.repeat(64),
        backfill: true,
        backfillRevision: BACKFILL_REVISION,
        rows: expect.arrayContaining([
          {
            date: '2026-10-18',
            tool: 'gemini',
            model: '2026-10-18',
            provider: 'unknown',
            tokens: 1,
          },
          {
            date: '2026-11-16',
            tool: 'gemini',
            model: 'after-token',
            provider: 'unknown',
            tokens: 2,
          },
        ]),
      },
    ])
    expect(JSON.stringify(bodies)).not.toContain('2026-10-17')
    expect((await readConfig(home))?.backfill).toBe('done')
    expect((await readConfig(home))?.backfillRevision).toBe(BACKFILL_REVISION)
    expect(output).toHaveLength(1)
    expect(JSON.parse(output.join(''))).toEqual({
      ...(command === 'login' ? { loggedIn: true } : {}),
      accepted: 1,
      ignored: 0,
      backfill: null,
      weekTokens: 12,
      votesGranted: 0,
    })
  },
)

it.each([[], ['--scheduled']])(
  'backfills a legacy config once on upload %j',
  async (...extra) => {
    // Given
    const { runtime, home, bodies } = await cliFixture()
    await saveConfig(home, { ...config, auto: 'off' })
    // When
    await runCli(['upload', '--days', '1', ...extra], {
      ...runtime,
      zstd: null,
    })
    await runCli(['upload', '--days', '1', ...extra], {
      ...runtime,
      zstd: null,
    })
    // Then: the older source is in the first request only, and auto preference survives.
    expect(bodies).toEqual([
      {
        deviceName: config.deviceName,
        cliVersion: VERSION,
        backfill: true,
        backfillRevision: BACKFILL_REVISION,
        machineId: 'a'.repeat(64),
        rows: [
          {
            date: '2026-11-12',
            tool: 'gemini',
            model: 'old',
            provider: 'unknown',
            tokens: 99,
          },
          {
            date: '2026-11-16',
            tool: 'gemini',
            model: 'gemini-test',
            provider: 'google',
            tokens: 12,
          },
        ],
      },
      {
        deviceName: config.deviceName,
        cliVersion: VERSION,
        machineId: 'a'.repeat(64),
        rows: [
          {
            date: '2026-11-16',
            tool: 'gemini',
            model: 'gemini-test',
            provider: 'google',
            tokens: 12,
          },
        ],
      },
    ])
    expect(await readConfig(home)).toEqual({
      ...config,
      auto: 'off',
      backfill: 'done',
      backfillRevision: BACKFILL_REVISION,
    })
  },
)

it.each(['applied', 'closed', null])(
  'remembers a successful %s backfill and prints its result',
  async (backfill) => {
    // Given
    const { runtime, home, output } = await cliFixture()
    await saveConfig(home, config)
    // When
    await runCli(['upload', '--no-auto'], {
      ...runtime,
      fetch: async () =>
        Response.json({
          accepted: 1,
          ignored: 2,
          backfill,
          weekTokens: 12,
          votesGranted: 3,
          bankVotes: 7,
        }),
    })
    // Then
    expect((await readConfig(home))?.backfill).toBe('done')
    expect(output.join('\n')).toContain('제외한 기록 2건.')
    expect(output.join('\n')).toContain('누적 표 7표.')
    if (backfill === 'applied')
      expect(output.join('\n')).toContain(
        '지난 30일 사용량도 한 번 합산했어요.',
      )
    if (backfill === 'closed')
      expect(output.join('\n')).toContain(
        '이 계정이나 이 컴퓨터는 지난 사용량을 이미 한 번 합산해서, 연결 전 기록은 빼고 올렸어요.',
      )
  },
)

it('keeps the backfill pending when upload fails', async () => {
  // Given
  const { runtime, home } = await cliFixture()
  const legacy = { ...config, backfill: 'done' as const }
  await saveConfig(home, legacy)
  // When / Then
  await expect(
    runCli(['upload', '--no-auto'], {
      ...runtime,
      zstd: zstdDecompressor() ?? null,
      fetch: async () => Response.json({}, { status: 503 }),
    }),
  ).rejects.toThrow('HTTP 503')
  expect(await readConfig(home)).toEqual(legacy)
})

it('keeps dry-run offline and leaves a legacy backfill pending', async () => {
  // Given
  const { runtime, home, output } = await cliFixture()
  const legacy = { ...config, backfill: 'done' as const }
  await saveConfig(home, legacy)
  // When
  await runCli(['upload', '--dry-run', '--days', '1', '--json'], {
    ...runtime,
    fetch: async () => {
      throw new TypeError('network forbidden')
    },
  })
  // Then
  expect(JSON.parse(output.join(''))).toEqual({
    deviceName: config.deviceName,
    cliVersion: VERSION,
    rows: [
      {
        date: '2026-11-16',
        tool: 'gemini',
        model: 'gemini-test',
        provider: 'google',
        tokens: 12,
      },
    ],
  })
  expect(await readConfig(home)).toEqual(legacy)
})

it('preserves the completed marker through automatic upload preference changes', async () => {
  // Given
  const { runtime, home } = await cliFixture()
  await saveConfig(home, {
    ...config,
    backfill: 'done',
    backfillRevision: BACKFILL_REVISION,
  })
  // When
  await runCli(['auto', 'on'], runtime)
  await runCli(['auto', 'off'], runtime)
  // Then
  expect(await readConfig(home)).toEqual({
    ...config,
    backfill: 'done',
    backfillRevision: BACKFILL_REVISION,
    auto: 'off',
  })
})

const priorityRollout = (ms: number, tokens: number) => {
  const [meta, turn, count] = rollout('fast', ms, tokens)
  return [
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
  ]
}
const codexRows = (bodies: readonly unknown[]) =>
  bodies.flatMap((body) =>
    (body as { rows: UsageRow[] }).rows
      .filter((row) => row.tool === 'codex')
      .map(({ model, tokens }) => ({ model, tokens })),
  )

it('reports fast usage under its base model in a run that carries a backfill', async () => {
  // Given a first connection: the server keeps the larger stored row.
  const { runtime, home, bodies } = await cliFixture()
  await jsonl(
    join(home, '.codex/sessions/rollout-fast.jsonl'),
    priorityRollout(Date.parse('2026-11-16T00:00:00Z'), 100),
  )
  // When
  await runCli(['login', '--url', config.url, '--no-auto', '--json'], runtime)
  // Then
  expect(bodies).toMatchObject([{ backfill: true }])
  expect(codexRows(bodies)).toEqual([{ model: 'gpt-test', tokens: 100 }])
})

it('splits fast usage and zeroes its base model in an ordinary upload', async () => {
  // Given a device that finished its backfill.
  const { runtime, home, bodies } = await cliFixture()
  await saveConfig(home, {
    ...config,
    backfill: 'done',
    backfillRevision: BACKFILL_REVISION,
  })
  await jsonl(
    join(home, '.codex/sessions/rollout-fast.jsonl'),
    priorityRollout(Date.parse('2026-11-16T00:00:00Z'), 100),
  )
  // When
  await runCli(['upload', '--no-auto'], runtime)
  // Then
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).not.toHaveProperty('backfill')
  expect(codexRows(bodies)).toEqual([
    { model: 'gpt-test', tokens: 0 },
    { model: 'gpt-test-fast', tokens: 100 },
  ])
})

it('keeps fast usage unsplit while the device still owes a backfill', async () => {
  // Given revision 5 is done and this runtime cannot read zstd, so no backfill runs yet.
  const { runtime, home, bodies } = await cliFixture()
  await saveConfig(home, { ...config, backfill: 'done', backfillRevision: 5 })
  await jsonl(
    join(home, '.codex/sessions/rollout-fast.jsonl'),
    priorityRollout(Date.parse('2026-11-16T00:00:00Z'), 100),
  )
  // When
  await runCli(['upload', '--no-auto'], runtime)
  // Then the later backfill finds no -fast row beside the base total.
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).not.toHaveProperty('backfill')
  expect(codexRows(bodies)).toEqual([{ model: 'gpt-test', tokens: 100 }])
})
