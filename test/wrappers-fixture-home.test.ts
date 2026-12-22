import { execFile } from 'node:child_process'
import { nodeExecutable } from './node-executable'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, it } from 'bun:test'
import { environmentKeys } from '../src/schedule-builders'
import { wrappersFixture } from './wrappers-fixtures'

let work: string
let bundle: string
beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'madefeed-wrappers-bundle-'))
  bundle = process.env['T16_QA_BUNDLE'] ?? join(work, 'cli.mjs')
  if (!process.env['T16_QA_BUNDLE'])
    await build({
      entryPoints: [fileURLToPath(new URL('../src/bin.ts', import.meta.url))],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile: bundle,
      logLevel: 'silent',
    })
})
afterAll(() => rm(work, { recursive: true, force: true }))

type Row = {
  readonly tool: string
  readonly model: string
  readonly tokens: number
}
function isRow(value: unknown): value is Row {
  return (
    typeof value === 'object' &&
    value !== null &&
    'tool' in value &&
    typeof value.tool === 'string' &&
    'model' in value &&
    typeof value.model === 'string' &&
    'tokens' in value &&
    typeof value.tokens === 'number'
  )
}
/** The bundled CLI with only this HOME: no source override leaks in from the shell. */
async function dryRun(home: string, extra: readonly string[] = []) {
  const unset = [
    ...environmentKeys,
    'LOCALAPPDATA',
    'APPDATA',
    'USERPROFILE',
    'NODE_OPTIONS',
  ].flatMap((key) => ['-u', key])
  const { stdout, stderr } = await promisify(execFile)(
    '/usr/bin/env',
    [
      ...unset,
      `HOME=${home}`,
      ...extra,
      nodeExecutable,
      bundle,
      '--dry-run',
      '--json',
      '--days',
      '35',
    ],
    { timeout: 30_000 },
  )
  const body: unknown = JSON.parse(stdout)
  if (
    typeof body !== 'object' ||
    body === null ||
    !('rows' in body) ||
    !Array.isArray(body.rows)
  )
    throw new TypeError('dry-run rows missing')
  const rows: unknown[] = body.rows
  return { rows: rows.filter(isRow), stderr, stdout }
}
const brief = (rows: readonly Row[]) =>
  rows.map((row) => [row.tool, row.model, row.tokens])

it('counts usage made through T3 Code and Orca in the bundled CLI', async () => {
  // Given
  const f = await wrappersFixture()
  try {
    // When
    const { rows, stdout } = await dryRun(f.home)
    // Then: the linked rollout once, the T3 turn only where no database has usage.
    expect(brief(rows)).toEqual([
      ['agy', 'gemini-3.5-flash', 0],
      ['agy', 'gemini-4-neon', 0],
      ['claude-code', 'claude-sonnet-4-5', 25],
      ['codex', 'gpt-test', 100],
      ['opencode', 'model', 0],
      ['orca', 'claude-sonnet-4-5', 15],
      ['orca', 'gpt-test', 0],
      ['orca', 'model', 7],
      ['t3code', 'claude-sonnet-4-5', 0],
      ['t3code', 'gemini-3.5-flash', 1037],
      ['t3code', 'gemini-4-neon', 1500],
      ['t3code', 'gpt-test', 0],
      ['t3code', 'model', 0],
    ])
    expect(rows).toContainEqual(
      expect.objectContaining({
        tool: 't3code',
        model: 'gemini-4-neon',
        input: 1000,
        cacheRead: 200,
        output: 300,
      }),
    )
    const evidence = process.env['WRAPPERS_EVIDENCE_PATH']
    if (evidence) await writeFile(evidence, stdout)
  } finally {
    await f.remove()
  }
})

it('leaves Antigravity out when the T3 Code records are unreadable and keeps the rest', async () => {
  // Given
  const f = await wrappersFixture()
  try {
    await writeFile(f.ledger, 'not sqlite')
    // When
    const { rows, stderr } = await dryRun(f.home)
    // Then
    expect(brief(rows.filter(({ tokens }) => tokens > 0))).toEqual([
      ['claude-code', 'claude-sonnet-4-5', 25],
      ['codex', 'gpt-test', 100],
      ['orca', 'claude-sonnet-4-5', 15],
      ['orca', 'model', 7],
    ])
    expect(rows.some(({ model }) => model.startsWith('gemini-'))).toBe(false)
    expect(stderr).toContain('Antigravity 기록을 읽지 못해')
  } finally {
    await f.remove()
  }
})

it('reads no T3 Code or Orca store under explicit source roots', async () => {
  // Given
  const f = await wrappersFixture()
  try {
    const empty = join(f.home, 'empty')
    await mkdir(empty)
    // When
    const { rows } = await dryRun(f.home, [
      `ANTIGRAVITY_DATA_DIR=${empty}`,
      `OPENCODE_DATA_DIR=${empty}`,
      `ORCA_USER_DATA_PATH=${empty}`,
      `T3CODE_HOME=${empty}`,
    ])
    // Then: only the rollout in ~/.codex is left.
    expect(brief(rows)).toEqual([
      ['codex', 'gpt-test', 70],
      ['orca', 'gpt-test', 0],
    ])
  } finally {
    await f.remove()
  }
})
