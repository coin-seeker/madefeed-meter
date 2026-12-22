import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'bun:test'
import {
  orcaClaudeHomes,
  orcaCodexHomes,
  orcaOpenCodeRoots,
  orcaUserDataDirs,
} from '../src/sources/orca-roots'

const homes: string[] = []
afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true })
})

async function fixture(): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'madefeed-orca-roots-'))
  homes.push(home)
  return home
}

it('lists Orca codex runtime, account and guest homes that exist', async () => {
  // Given
  const home = await fixture()
  const userData = join(home, 'Library/Application Support/orca')
  const runtime = join(userData, 'codex-runtime-home/home')
  const account = join(userData, 'codex-accounts/a1/home')
  const guest = join(home, '.local/share/orca/codex-accounts/g1/home')
  for (const path of [runtime, account, guest])
    await mkdir(path, { recursive: true })
  await writeFile(join(userData, 'codex-accounts/not-a-dir'), '')

  // When
  const paths = await orcaCodexHomes({ home, sinceMs: 0, env: {} })

  // Then
  expect(paths).toEqual([guest, account, runtime])
})

it('uses ORCA_USER_DATA_PATH alone when set and non-empty', async () => {
  // Given
  const home = await fixture()
  const userData = join(home, 'u')
  const account = join(userData, 'codex-accounts/x/home')
  const guest = join(home, '.local/share/orca/codex-accounts/g1/home')
  const defaultAccount = join(home, '.config/orca/codex-accounts/default/home')
  for (const path of [account, guest, defaultAccount])
    await mkdir(path, { recursive: true })

  // When
  const paths = await orcaCodexHomes({
    home,
    sinceMs: 0,
    env: { ORCA_USER_DATA_PATH: userData },
  })

  // Then
  expect(paths).toEqual([guest, account])
})

it('falls back to defaults for an empty ORCA_USER_DATA_PATH', async () => {
  // Given
  const home = await fixture()
  const account = join(home, '.config/orca/codex-accounts/a1/home')
  await mkdir(account, { recursive: true })

  // When
  const paths = await orcaCodexHomes({
    home,
    sinceMs: 0,
    env: { ORCA_USER_DATA_PATH: '' },
  })

  // Then
  expect(paths).toEqual([account])
})

it('reads XDG_CONFIG_HOME and APPDATA locations', async () => {
  // Given
  const home = await fixture()
  const xdg = join(home, 'xdg')
  const appData = join(home, 'ad')
  const xdgProfile = join(xdg, 'orca/claude-profiles/p/home')
  const appDataProfile = join(appData, 'orca/claude-profiles/p/home')
  await mkdir(xdgProfile, { recursive: true })
  await mkdir(appDataProfile, { recursive: true })

  // When
  const paths = await orcaClaudeHomes({
    home,
    sinceMs: 0,
    env: { XDG_CONFIG_HOME: xdg, APPDATA: appData },
  })

  // Then
  expect(paths).toEqual([appDataProfile, xdgProfile])
})

it('lists managed OpenCode account data roots', async () => {
  // Given
  const home = await fixture()
  const dataRoot = join(
    home,
    '.config/orca/managed-data-accounts/opencode/acc/data/opencode',
  )
  await mkdir(dataRoot, { recursive: true })

  // When
  const paths = await orcaOpenCodeRoots({ home, sinceMs: 0, env: {} })

  // Then
  expect(paths).toEqual([dataRoot])
})

it('returns empty lists for a HOME without Orca', async () => {
  // Given
  const home = await fixture()
  const options = { home, sinceMs: 0, env: {} }

  // When
  const paths = await Promise.all([
    orcaUserDataDirs(options),
    orcaCodexHomes(options),
    orcaClaudeHomes(options),
    orcaOpenCodeRoots(options),
  ])

  // Then
  expect(paths).toEqual([[], [], [], []])
})

it('skips an Orca folder it may not read instead of failing', async () => {
  // Given: the accounts folder is closed to this user, the runtime home is not.
  const home = await fixture()
  const userData = join(home, 'Library/Application Support/orca')
  const runtime = join(userData, 'codex-runtime-home/home')
  const accounts = join(userData, 'codex-accounts')
  await mkdir(runtime, { recursive: true })
  await mkdir(join(accounts, 'a1/home'), { recursive: true })
  await chmod(accounts, 0o000)
  try {
    // When
    const homes = await orcaCodexHomes({ home, sinceMs: 0, env: {} })
    // Then
    expect(homes).toEqual([runtime])
  } finally {
    await chmod(accounts, 0o700)
  }
})
