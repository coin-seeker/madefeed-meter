import { join } from 'node:path'
import type { SourceOptions, SourceResult } from '../aggregate'
import { readPiLogs } from './pi-logs'
import { singleRoot } from './roots'
import { snapshots } from './usage-snapshots'

export function readKimchi(options: SourceOptions): Promise<SourceResult> {
  const config = singleRoot(
    options.env?.['XDG_CONFIG_HOME'],
    join(options.home, '.config'),
  )
  const agent = singleRoot(
    options.env?.['KIMCHI_CODING_AGENT_DIR'],
    join(config, 'kimchi/harness'),
  )
  return snapshots(options, { tool: 'kimchi', label: 'Kimchi' }, (save) =>
    readPiLogs([join(agent, 'sessions')], options, save),
  )
}
