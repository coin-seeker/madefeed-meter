import { count, files, jsonLines, record } from '../aggregate'
import type { SourceOptions } from '../aggregate'
import { listRoots } from './roots'
import { instant, text } from './usage-snapshots'
import type { Save } from './usage-snapshots'

export async function readPiLogs(
  roots: readonly string[],
  options: SourceOptions,
  save: Save,
): Promise<void> {
  for (const root of await listRoots(undefined, roots, options.home)) {
    for await (const path of files(root)) {
      if (!path.endsWith('.jsonl')) continue
      for await (const value of jsonLines(path)) {
        const event = record(value)
        const message = record(event['message'])
        if (
          event['type'] !== 'message' ||
          message['role'] !== 'assistant' ||
          !text(message['model'])
        )
          continue
        const usage = record(message['usage'])
        const ms = instant(message['timestamp'] ?? event['timestamp'])
        const response = text(message['responseId'])
        const id = text(event['id']) || text(message['id'])
        const input = count(usage['input']),
          output = count(usage['output']),
          cacheRead = count(usage['cacheRead']),
          cacheWrite = count(usage['cacheWrite'])
        const total =
          count(usage['totalTokens']) || input + output + cacheRead + cacheWrite
        const identity = response
          ? ['response', response]
          : id
            ? ['entry', id, ms]
            : [
                ms,
                message['model'],
                message['provider'],
                input,
                output,
                cacheRead,
                cacheWrite,
                total,
              ]
        save(identity, {
          ms,
          model: message['model'],
          provider: message['provider'],
          input,
          output,
          cacheRead,
          cacheWrite,
          total,
        })
      }
    }
  }
}
