import { join } from 'node:path'
import { count, parseJson, record } from '../aggregate'
import type { SourceOptions, SourceResult } from '../aggregate'
import { editorStorage } from './cline'
import { childDirectories } from './pi-roots'
import { listRoots } from './roots'
import { instant, optionalJson, snapshots, text } from './usage-snapshots'

const extension = 'rooveterinaryinc.roo-cline'
const grossInputSince = Date.parse('2025-11-02T00:00:00Z')

export function readRoo(options: SourceOptions): Promise<SourceResult> {
  return snapshots(
    options,
    { tool: 'roo', label: 'Roo Code' },
    async (save) => {
      const remote = [
        '.vscode-server',
        '.vscode-server-insiders',
        '.cursor-server',
        '.windsurf-server',
      ].map((name) =>
        join(options.home, name, 'data/User/globalStorage', extension),
      )
      const roots = await listRoots(
        options.env?.['ROO_DATA_DIR'],
        [...editorStorage(options, extension), ...remote],
        options.home,
      )
      for (const root of roots) {
        for (const task of await childDirectories(join(root, 'tasks'))) {
          const entries = await optionalJson(join(task, 'ui_messages.json'))
          if (!Array.isArray(entries)) continue
          for (const value of entries) {
            const entry = record(value)
            if (
              entry['type'] !== 'say' ||
              entry['say'] !== 'api_req_started' ||
              entry['partial'] === true ||
              typeof entry['text'] !== 'string'
            )
              continue
            const usage = record(parseJson(entry['text'])),
              info = record(entry['modelInfo'])
            const model = text(info['modelId']),
              ms = instant(entry['ts'])
            const protocol = text(usage['apiProtocol'])
            const gross =
              ms >= grossInputSince || /(^|\/)openai$/i.test(protocol)
            const cacheRead = count(usage['cacheReads']),
              cacheWrite = count(usage['cacheWrites'])
            const input =
              count(usage['tokensIn']) - (gross ? cacheRead + cacheWrite : 0)
            const output = count(usage['tokensOut'])
            const id = text(usage['requestId']) || text(entry['id'])
            save(
              id
                ? ['request', id]
                : [ms, model, input, output, cacheRead, cacheWrite],
              {
                ms,
                model,
                provider: info['providerId'],
                input,
                output,
                cacheRead,
                cacheWrite,
              },
            )
          }
        }
      }
    },
  )
}
