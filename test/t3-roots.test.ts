import { afterEach, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  t3AntigravityRoots,
  t3Homes,
  t3StateDirs,
} from '../src/sources/t3-roots'
import { t3Home, t3Settings } from './t3-fixtures'

const homes: string[] = []
afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true })
})

async function tempHome(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'madefeed-t3-roots-'))
  homes.push(home)
  return home
}

it('finds userdata and dev state dirs under ~/.t3', async () => {
  // Given
  const home = await tempHome()
  const userdata = await t3Home(home)
  const dev = join(home, '.t3', 'dev')
  await mkdir(dev)
  // When
  const dirs = await t3StateDirs({ home, sinceMs: 0, env: {} })
  // Then
  expect(dirs).toHaveLength(2)
  expect(dirs).toEqual(expect.arrayContaining([userdata, dev]))
})

it('uses T3CODE_HOME with tilde expansion instead of ~/.t3', async () => {
  // Given
  const home = await tempHome()
  await t3Home(home)
  const custom = await t3Home(home, 'custom-t3')
  // When
  const dirs = await t3StateDirs({
    home,
    sinceMs: 0,
    env: { T3CODE_HOME: '~/custom-t3' },
  })
  // Then
  expect(dirs).toEqual([custom])
})

it('lists per-instance antigravity conversation roots', async () => {
  // Given
  const home = await tempHome()
  const state = await t3Home(home)
  const providers = join(state, 'providers', 'antigravity')
  const conversations = join(
    providers,
    'abc',
    'antigravity-acp',
    'conversations',
  )
  await mkdir(conversations, { recursive: true })
  await mkdir(join(providers, 'def'))
  // When
  const roots = await t3AntigravityRoots({ home, sinceMs: 0, env: {} })
  // Then
  expect(roots).toEqual([conversations])
})

it('reads codex and claude homes from providerInstances and legacy providers', async () => {
  // Given
  const home = await tempHome()
  const state = await t3Home(home)
  await t3Settings(state, {
    providerInstances: {
      a: {
        driver: 'codex',
        config: { homePath: '~/codex-a' },
        environment: [{ name: 'CODEX_HOME', value: join(home, 'codex-b') }],
      },
      c: {
        driver: 'claudeAgent',
        environment: [
          { name: 'CLAUDE_CONFIG_DIR', value: join(home, 'claude-c') },
        ],
      },
    },
    providers: { claudeAgent: { homePath: join(home, 'claude-d') } },
  })
  for (const name of ['codex-a', 'codex-b', 'claude-c', 'claude-d'])
    await mkdir(join(home, name))
  // When
  const roots = await t3Homes({ home, sinceMs: 0, env: {} })
  // Then
  expect(roots).toEqual({
    codex: [join(home, 'codex-a'), join(home, 'codex-b')],
    claude: [join(home, 'claude-c'), join(home, 'claude-d')],
  })
})

it('leaves out homes that are not directories and settings it cannot read', async () => {
  // Given: one home is a file, one is gone, and dev/settings.json is a folder.
  const home = await tempHome()
  const state = await t3Home(home)
  await writeFile(join(home, 'a-file'), '')
  await mkdir(join(home, 'real'))
  await t3Settings(state, {
    providerInstances: {
      file: { driver: 'codex', config: { homePath: join(home, 'a-file') } },
      gone: { driver: 'codex', config: { homePath: join(home, 'gone') } },
      real: { driver: 'codex', config: { homePath: join(home, 'real') } },
    },
  })
  await mkdir(join(home, '.t3/dev/settings.json'), { recursive: true })
  // When
  const roots = await t3Homes({ home, sinceMs: 0, env: {} })
  // Then
  expect(roots).toEqual({ codex: [join(home, 'real')], claude: [] })
})

it('ignores secret references, relative paths, shadow homes and invalid JSON', async () => {
  // Given
  const home = await tempHome()
  const state = await t3Home(home)
  await t3Settings(state, {
    providerInstances: {
      a: {
        driver: 'codex',
        config: { homePath: 'rel/x', shadowHomePath: '/abs/s' },
        environment: [
          { name: 'CODEX_HOME', value: '', sensitive: true, secret: {} },
        ],
      },
    },
  })
  const dev = join(home, '.t3', 'dev')
  await mkdir(dev)
  await writeFile(join(dev, 'settings.json'), '{bad')
  // When
  const roots = await t3Homes({ home, sinceMs: 0, env: {} })
  // Then
  expect(roots).toEqual({ codex: [], claude: [] })
})
