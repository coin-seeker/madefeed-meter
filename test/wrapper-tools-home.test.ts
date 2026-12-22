import { execFile } from 'node:child_process'
import { nodeExecutable } from './node-executable'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { expect, it } from 'bun:test'
import type { UsageRow } from '../src/aggregate'
import { environmentKeys } from '../src/schedule-builders'
import { WRAPPER_TOOLS } from '../src/tools'
import { wrapperToolsFixture } from './wrapper-tools-fixtures'

it('attributes all seven launchers once in the bundled dry-run', async () => {
  // Given
  const { home, expected } = await wrapperToolsFixture()
  try {
    const bundle = process.env['T16_QA_BUNDLE'] ?? join(home, 'cli.mjs')
    if (!process.env['T16_QA_BUNDLE'])
      await build({
        entryPoints: ['src/bin.ts'],
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
        outfile: bundle,
      })
    const env = { ...process.env, HOME: home }
    for (const key of [
      ...environmentKeys,
      'LOCALAPPDATA',
      'APPDATA',
      'USERPROFILE',
      'NODE_OPTIONS',
    ]) {
      Reflect.deleteProperty(env, key)
    }
    // When
    const { stdout } = await promisify(execFile)(
      nodeExecutable,
      [bundle, '--dry-run', '--json', '--days', '35'],
      { env },
    )
    const { rows }: { rows: UsageRow[] } = JSON.parse(stdout)
    // Then
    const totals: Record<string, number> = {}
    for (const row of rows) {
      totals[row.tool] = (totals[row.tool] ?? 0) + row.tokens
      if (WRAPPER_TOOLS.some((tool) => tool === row.tool))
        expect(rows).toContainEqual(
          expect.objectContaining({
            tool: row.model === 'gpt-test' ? 'codex' : 'claude-code',
            date: row.date,
            model: row.model,
            provider: row.provider,
          }),
        )
    }
    expect(totals).toEqual(expected.perTool)
    expect(rows.reduce((sum, row) => sum + row.tokens, 0)).toBe(expected.total)
    expect(new Set(rows.map((row) => row.date)).size).toBe(3)
    expect(rows.some((row) => row.tokens === 0)).toBe(true)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
