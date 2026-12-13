import { join } from 'node:path'
import type { SourceOptions, SourceResult } from '../aggregate'
import { childDirectories } from './pi-roots'
import { readPiLogs } from './pi-logs'
import { snapshots } from './usage-snapshots'

export function readGjc(options: SourceOptions): Promise<SourceResult> {
  return snapshots(
    options,
    { tool: 'gjc', label: 'gajae-code' },
    async (save) => {
      const env = options.env ?? {}
      const roots: string[] = []
      const agent = env['GJC_CODING_AGENT_DIR']?.trim()
      if (agent) roots.push(join(agent, 'sessions'))
      for (const base of [
        env['GJC_CONFIG_DIR']?.trim(),
        env['PI_CONFIG_DIR']?.trim(),
        join(options.home, '.gjc'),
      ]) {
        if (!base) continue
        roots.push(join(base, 'agent/sessions'))
        for (const profile of await childDirectories(join(base, 'profiles')))
          roots.push(join(profile, 'agent/sessions'))
      }
      const xdg = env['XDG_DATA_HOME']?.trim()
      if (xdg) {
        roots.push(join(xdg, 'gjc/sessions'))
        for (const profile of await childDirectories(join(xdg, 'gjc/profiles')))
          roots.push(join(profile, 'sessions'))
      }
      await readPiLogs(roots, options, save)
    },
  )
}
