import { realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import {
  count,
  directory,
  files,
  jsonLines,
  recentFile,
  record,
  timestamp,
  modelName,
  unsupported,
} from '../aggregate'
import type { SourceOptions, SourceResult, UsageRow } from '../aggregate'
import { kstDateOf } from '../kst'
import { orcaClaudeHomes } from './orca-roots'
import { t3Homes } from './t3-roots'
import { inferProvider } from './vendor'

export async function readClaude(
  options: SourceOptions,
): Promise<SourceResult> {
  const messages = new Map<string, UsageRow>()
  try {
    const roots = new Map<string, string>()
    for (const root of [
      join(options.home, '.claude/projects'),
      join(options.home, '.config/claude/projects'),
      ...[
        ...(options.env?.['CLAUDE_CONFIG_DIR']?.split(',') ?? []),
        // Orca profiles and T3 Code instances may run Claude in a home of their own.
        ...(await orcaClaudeHomes(options)),
        ...(await t3Homes(options)).claude,
      ]
        .filter(Boolean)
        .map((dir) => join(dir, 'projects')),
    ])
      roots.set(resolve(root), root)
    const read = new Set<string>()
    for (const root of roots.values()) {
      if (!(await directory(root))) continue
      // Orca links a profile's projects to the default home: read that tree once.
      const canonical = await realpath(root)
      if (read.has(canonical)) continue
      read.add(canonical)
      for await (const path of files(root)) {
        if (
          !path.endsWith('.jsonl') ||
          !(await recentFile(path, options.sinceMs))
        )
          continue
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
          const model = modelName(message['model'])
          // Streaming/resumed snapshots may repeat with a larger final output count.
          if (tokens > (messages.get(key)?.tokens ?? -1))
            messages.set(key, {
              date: kstDateOf(ms),
              tool: 'claude-code',
              model,
              provider: inferProvider(model),
              tokens,
              input: count(usage['input_tokens']),
              output: count(usage['output_tokens']),
              cacheRead: count(usage['cache_read_input_tokens']),
              cacheWrite: count(usage['cache_creation_input_tokens']),
            })
        }
      }
    }
    return { supported: true, rows: [...messages.values()] }
  } catch (error) {
    return unsupported(
      error,
      'Claude Code 기록을 읽지 못해 이번에는 빼고 올려요.',
    )
  }
}
