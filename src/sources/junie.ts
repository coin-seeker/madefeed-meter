import { basename, dirname, join } from 'node:path'
import { count, files, jsonLines, record } from '../aggregate'
import type { SourceOptions, SourceResult } from '../aggregate'
import { listRoots } from './roots'
import { snapshots, text } from './usage-snapshots'

const ignored = new Set([
  'AgentStateUpdatedEvent',
  'AgentCurrentStatusUpdatedEvent',
  'AgentPatchCreatedEvent',
  'UserPromptEvent',
])

export function readJunie(options: SourceOptions): Promise<SourceResult> {
  return snapshots(options, { tool: 'junie', label: 'Junie' }, async (save) => {
    const roots = await listRoots(
      options.env?.['JUNIE_HOME'],
      [join(options.home, '.junie')],
      options.home,
    )
    for (const root of await listRoots(
      undefined,
      roots.map((base) => join(base, 'sessions')),
      options.home,
    )) {
      for await (const path of files(root)) {
        if (basename(path) !== 'events.jsonl') continue
        for await (const value of jsonLines(path)) {
          const line = record(value)
          const event = record(record(line['event'])['agentEvent'])
          const usages = event['modelUsage']
          if (
            ignored.has(text(line['kind'])) ||
            event['kind'] !== 'LlmResponseMetadataEvent' ||
            !Array.isArray(usages)
          )
            continue
          const end = count(line['timestampMs'])
          for (const [index, item] of usages.entries()) {
            const usage = record(item),
              model = text(usage['model'])
            if (!model) continue
            const reasoning = count(
              usage['reasoningTokens'] ??
                usage['reasoningOutputTokens'] ??
                usage['thinkingTokens'],
            )
            save([basename(dirname(path)), end, model, index], {
              ms: end - count(usage['time']),
              model,
              provider: usage['provider'],
              input: count(usage['inputTokens'] ?? usage['input']),
              output:
                count(usage['outputTokens'] ?? usage['output']) + reasoning,
              reasoning,
              cacheRead: count(
                usage['cacheInputTokens'] ??
                  usage['cacheReadInputTokens'] ??
                  usage['cacheRead'],
              ),
              cacheWrite: count(
                usage['cacheCreateTokens'] ??
                  usage['cacheCreationInputTokens'] ??
                  usage['cacheWrite'],
              ),
            })
          }
        }
      }
    }
  })
}
