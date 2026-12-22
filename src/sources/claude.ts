import { realpath } from 'node:fs/promises'
import {
  count,
  directory,
  jsonLines,
  recentFile,
  record,
  timestamp,
  modelName,
  unsupported,
} from '../aggregate'
import type { SourceOptions, SourceResult, UsageRow } from '../aggregate'
import { effortLevel } from '../efforts'
import type { EffortLevel } from '../efforts'
import { kstDateOf } from '../kst'
import { agentRoots } from './wrapper-roots'
import { optionalRead, usageFiles } from './wrapper-files'
import { wrapperSessions } from './wrapper-sessions'
import { attribute, CLAUDE_ENTRYPOINTS } from './attribution'
import { fastName, withBaseZeros } from './speed'
import { inferProvider } from './vendor'

type Snapshot = UsageRow & { readonly effort: EffortLevel | undefined }

export async function readClaude(
  options: SourceOptions,
  registries = wrapperSessions(options),
): Promise<SourceResult> {
  const messages = new Map<string, Snapshot>()
  try {
    const [roots, sessions] = await Promise.all([
      agentRoots(options, 'claude'),
      registries,
    ])
    const read = new Set<string>()
    for (const { dir: root, owner, optional } of roots) {
      if (!(await optionalRead(optional, () => directory(root)))) continue
      // Orca links a profile's projects to the default home: read that tree once.
      const canonical = await optionalRead(optional, () => realpath(root))
      if (!canonical || read.has(canonical)) continue
      read.add(canonical)
      for await (const path of usageFiles(root, optional)) {
        if (
          !path.endsWith('.jsonl') ||
          !(await optionalRead(optional, () =>
            recentFile(path, options.sinceMs),
          ))
        )
          continue
        const updates = optional ? new Map<string, Snapshot>() : messages
        const complete = await optionalRead(optional, async () => {
          for await (const value of jsonLines(path)) {
            const event = record(value)
            if (event['type'] !== 'assistant') continue
            const message = record(event['message'])
            const ms = timestamp(event['timestamp'])
            if (
              !Number.isFinite(ms) ||
              ms < options.sinceMs ||
              message['model'] === '<synthetic>'
            )
              continue
            if (
              typeof message['id'] !== 'string' ||
              typeof event['requestId'] !== 'string'
            )
              continue
            const usage = record(message['usage'])
            const tokens =
              count(usage['input_tokens']) +
              count(usage['output_tokens']) +
              count(usage['cache_creation_input_tokens']) +
              count(usage['cache_read_input_tokens'])
            const key = JSON.stringify([message['id'], event['requestId']])
            const base = modelName(message['model'])
            const fast =
              usage['speed'] === 'fast' ? fastName(message['model']) : undefined
            const model = fast ?? base
            // Streaming/resumed snapshots may repeat with a larger final output count.
            const prior = updates.get(key) ?? messages.get(key)
            if (tokens > (prior?.tokens ?? -1))
              updates.set(key, {
                date: kstDateOf(ms),
                ...(prior
                  ? {
                      tool: prior.tool,
                      ...(prior.base ? { base: prior.base } : {}),
                    }
                  : attribute('claude-code', {
                      marker: CLAUDE_ENTRYPOINTS.get(event['entrypoint']),
                      session:
                        typeof event['sessionId'] === 'string'
                          ? sessions.claude.get(event['sessionId'])
                          : undefined,
                      owner,
                    })),
                model,
                ...(fast ? { speedBase: base } : {}),
                provider: inferProvider(model),
                effort:
                  event['effort'] === undefined
                    ? prior?.effort
                    : effortLevel(event['effort']),
                tokens,
                input: count(usage['input_tokens']),
                output: count(usage['output_tokens']),
                cacheRead: count(usage['cache_read_input_tokens']),
                cacheWrite: count(usage['cache_creation_input_tokens']),
              })
          }
          return true
        })
        if (complete && optional)
          for (const [key, row] of updates) messages.set(key, row)
      }
    }
    const rows = [...messages.values()].map(({ effort, ...row }) =>
      effort && row.tokens > 0
        ? { ...row, efforts: { [effort]: row.tokens } }
        : row,
    )
    return { supported: true, rows: withBaseZeros(rows) }
  } catch (error) {
    return unsupported(
      error,
      'Claude Code 기록을 읽지 못해 이번에는 빼고 올려요.',
    )
  }
}
