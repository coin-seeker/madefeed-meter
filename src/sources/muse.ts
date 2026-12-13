import { basename, dirname, join } from 'node:path'
import { count, files, jsonLines, record } from '../aggregate'
import type { SourceOptions, SourceResult } from '../aggregate'
import { listRoots, singleRoot } from './roots'
import { instant, snapshots, text } from './usage-snapshots'
import type { Save } from './usage-snapshots'

async function transcript(path: string, save: Save) {
  let metadata:
    | { readonly model: string; readonly provider: string }
    | undefined
  const pending: (() => void)[] = []
  for await (const value of jsonLines(path)) {
    const line = record(value),
      payload = record(line['payload'])
    if (line['payload_type'] === 'runtime.session.metadata') {
      const info = record(payload['record'])
      const provider = text(info['provider_id'])
      metadata = {
        model: text(info['model_id']),
        provider: /^(unknown|muse)$/i.test(provider) ? '' : provider,
      }
      for (const emit of pending) emit()
      pending.length = 0
      continue
    }
    const event = record(payload['event'])
    if (
      line['payload_type'] !== 'runtime.session' ||
      event['kind'] !== 'model_completed'
    )
      continue
    const usage = record(event['usage']),
      model = text(event['model'])
    if (!model) continue
    const gross = count(usage['input_tokens']),
      output = count(usage['output_tokens'])
    const cacheRead = Math.min(
      gross,
      count(usage['cache_read_tokens'] ?? usage['cached_tokens']),
    )
    const identity = [
      text(record(line['stream'])['id']) || basename(dirname(path)),
      line['sequence'] ?? line['recorded_at'],
      model,
    ]
    const sample = {
      ms: instant(line['recorded_at']) - count(event['duration_ms']),
      model,
      input: gross - cacheRead,
      output,
      cacheRead,
      cacheWrite: count(usage['cache_write_tokens']),
      reasoning: Math.min(output, count(usage['reasoning_tokens'])),
    }
    const emit = () =>
      save(identity, {
        ...sample,
        provider:
          metadata?.model && metadata.model !== model ? '' : metadata?.provider,
      })
    if (metadata) emit()
    else pending.push(emit)
  }
  for (const emit of pending) emit()
}

export function readMuse(options: SourceOptions): Promise<SourceResult> {
  return snapshots(
    options,
    { tool: 'muse', label: 'Muse Code' },
    async (save) => {
      const data = singleRoot(
        options.env?.['XDG_DATA_HOME'],
        join(options.home, '.local/share'),
      )
      for (const root of await listRoots(
        undefined,
        [join(data, 'muse/sessions')],
        options.home,
      )) {
        for await (const path of files(root))
          if (basename(path) === 'session.jsonl') await transcript(path, save)
      }
    },
  )
}
