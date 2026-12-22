import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'bun:test'
import { wrapperSessions } from '../src/sources/wrapper-sessions'
import { orcaRegistryPath, registry } from './wrapper-tools-fixtures'

it.each(['valid', 'missing schema', 'corrupt'])(
  'reads registry mappings best-effort when %s',
  async (mode) => {
    const home = await mkdtemp(join(tmpdir(), 'meter-registry-'))
    try {
      // Given
      const orca = join(home, orcaRegistryPath)
      const ao = join(home, '.ao/data/ao.db')
      const t3 = join(home, '.t3/userdata/statev2.sqlite')
      if (mode === 'valid') {
        await registry(
          orca,
          `CREATE TABLE provider_links(agent, provider_session_id, wsl_distro);
        INSERT INTO provider_links VALUES ('claude','c',''),('opencode2','o',''),('codex','wsl','ubuntu');`,
        )
        await registry(
          ao,
          `CREATE TABLE usage_bindings(id, harness); CREATE TABLE usage_sources(binding_id,native_session_id);
        INSERT INTO usage_bindings VALUES (1,'codex'); INSERT INTO usage_sources VALUES (1,'x');`,
        )
        await registry(
          t3,
          `CREATE TABLE orchestration_v2_projection_provider_threads(payload_json);
        INSERT INTO orchestration_v2_projection_provider_threads VALUES ('{"driver":"opencode","nativeThreadRef":{"nativeId":"t"}}');`,
        )
      } else {
        await registry(orca, 'CREATE TABLE provider_links(agent)')
        await registry(ao, 'CREATE TABLE unrelated(id)')
        if (mode === 'corrupt') await writeFile(orca, 'not sqlite')
      }
      // When
      const maps = await wrapperSessions({ home, sinceMs: 0 })
      // Then
      expect(maps).toEqual(
        mode === 'valid'
          ? {
              claude: new Map([['c', 'orca']]),
              codex: new Map([['x', 'ao']]),
              opencode: new Map([
                ['o', 'orca'],
                ['t', 't3code'],
              ]),
            }
          : { claude: new Map(), codex: new Map(), opencode: new Map() },
      )
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  },
)
