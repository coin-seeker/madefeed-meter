import { chmod, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'bun:test'
import {
  ownerOf,
  wrapperBases,
  wrapperClaudeHomes,
  wrapperCodexHomes,
} from '../src/sources/wrapper-roots'

it('finds only the selected launcher homes and resolves symlink ownership', async () => {
  const home = await mkdtemp(join(tmpdir(), 'meter-roots-'))
  const blocked = join(home, 'chosen/instances/blocked')
  try {
    // Given
    const claude = [
      'chosen/instances/a',
      'chosen/shared/context-groups/b',
      '.claude-code-router/profiles/a/claude',
      '.claude-code-router/profiles/a/custom/claude',
      'roaming/claude-code-router/profiles/p/claude',
      '.codex-accounts/claude/a',
      '.subrouter/codex/claude',
      '.subrouter/codex/claude/a',
      '.ao/agent-accounts/claude/a',
      'ao-extra/agent-accounts/claude/b',
      'cockpit/instances/claude/a',
    ]
    const codex = [
      'chosen/codex-instances/a',
      '.claude-code-router/profiles/a/custom/codex',
      '.codex-accounts/p',
      'ao-extra/agent-accounts/codex/b',
      'cockpit/instances/codex/a',
    ]
    for (const path of [
      ...claude,
      ...codex,
      'alternate/.ccs/instances/a',
      '.ccs/instances/a',
      '.cockpit_tools/instances/claude/a',
      'chosen/instances/blocked',
    ])
      await mkdir(join(home, path), { recursive: true })
    await chmod(blocked, 0)
    await symlink(join(home, 'chosen/instances/a'), join(home, 'alias'))
    const options = {
      home,
      sinceMs: 0,
      env: {
        CCS_DIR: '~/chosen',
        CCS_HOME: '~/alternate',
        APPDATA: join(home, 'roaming'),
        AO_DATA_DIR: '~/ao-extra',
        COCKPIT_TOOLS_DATA_DIR: '~/cockpit',
      },
    }
    // When / Then
    expect(
      (await wrapperClaudeHomes(options)).map(({ dir }) => dir).sort(),
    ).toEqual(claude.map((p) => join(home, p)).sort())
    expect(
      (await wrapperCodexHomes(options)).map(({ dir }) => dir).sort(),
    ).toEqual(codex.map((p) => join(home, p)).sort())
    expect(
      await ownerOf(join(home, 'alias'), await wrapperBases(options)),
    ).toBe('ccs')
    expect(
      (
        await wrapperClaudeHomes({
          ...options,
          env: { CCS_HOME: '~/alternate' },
        })
      ).filter(({ owner }) => owner === 'ccs'),
    ).toEqual([{ owner: 'ccs', dir: join(home, 'alternate/.ccs/instances/a') }])
  } finally {
    await chmod(blocked, 0o700).catch(() => undefined)
    await rm(home, { recursive: true, force: true })
  }
})
