import { readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { count, jsonLines, record } from '../aggregate'
import type { SourceOptions, SourceResult } from '../aggregate'
import { childDirectories, flatSessions } from './pi-roots'
import { listRoots, singleRoot } from './roots'
import { instant, optionalJson, snapshots, text } from './usage-snapshots'

function modelInfo(meta: Record<string, unknown>) {
  const config = record(meta['config'])
  const models = config['models']
  const aliases = new Map<string, string>()
  for (const [name, value] of Object.entries(
    Array.isArray(models) ? models : record(models),
  )) {
    const item = record(value)
    const alias = text(item['alias']) || (Array.isArray(models) ? '' : name)
    if (alias) aliases.set(alias, text(item['provider']))
  }
  const model =
    text(config['active_model']) ||
    text(meta['active_model']) ||
    text(meta['model']) ||
    (aliases.size === 1 ? [...aliases.keys()][0] : '') ||
    'unknown'
  return { model, provider: aliases.get(model) || undefined }
}

async function unifiedUsage(dir: string) {
  let gross = 0,
    output = 0,
    cacheRead = 0,
    cacheWrite = 0,
    reasoning = 0
  let envelopeInput = 0,
    envelopeOutput = 0,
    envelopeRead = 0
  function fold(state: unknown) {
    const usage = record(record(record(state)['session'])['tokenUsage'])
    envelopeInput = Math.max(envelopeInput, count(usage['inputTokens']))
    envelopeOutput = Math.max(envelopeOutput, count(usage['outputTokens']))
    envelopeRead = Math.max(envelopeRead, count(usage['cachedInputTokens']))
  }
  const generation = text(
    record(await optionalJson(join(dir, 'CURRENT')))['generation'],
  )
  if (/^\d+$/.test(generation)) {
    const projection = await optionalJson(
      join(dir, 'generations', generation, 'projection-state.json'),
    )
    fold(record(projection)['snapshot'])
  }
  const seen = new Set<string>()
  for (const path of await flatSessions(join(dir, 'journal'))) {
    for await (const value of jsonLines(path)) {
      const event = record(value),
        payload = record(event['payload'])
      const delta = payload['delta']
      if (event['type'] === 'projection_delta' && Array.isArray(delta)) {
        for (const item of delta) {
          const operation = record(item)
          if (operation['op'] === 'set_envelope') fold(operation['state'])
        }
      }
      const result = record(payload['result'])
      if (
        event['type'] !== 'action_result' ||
        result['type'] !== 'completion_succeeded'
      )
        continue
      const usage = record(record(result['result'])['usage'])
      const id =
        event['sequence'] ?? event['seq'] ?? event['id'] ?? payload['action_id']
      if (typeof id === 'number' || typeof id === 'string') {
        if (seen.has(String(id))) continue
        seen.add(String(id))
      }
      gross += count(usage['input_tokens'])
      output += count(usage['output_tokens'])
      cacheRead += count(usage['cached_input_tokens'])
      cacheWrite += count(usage['cache_write_tokens'])
      reasoning += count(usage['reasoning_tokens'])
    }
  }
  cacheRead = Math.max(cacheRead, envelopeRead)
  return {
    input: Math.max(gross, envelopeInput) - cacheRead - cacheWrite,
    output: Math.max(output, envelopeOutput),
    cacheRead,
    cacheWrite,
    ...(reasoning > 0 && output >= envelopeOutput
      ? { reasoning: Math.min(reasoning, output) }
      : {}),
  }
}

async function sessionPaths(root: string) {
  const paths: string[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isFile() && /^session_.*\.json$/.test(entry.name))
      paths.push(join(root, entry.name))
    if (!entry.isDirectory()) continue
    if (entry.name === 'unified') {
      for (const dir of await childDirectories(join(root, entry.name)))
        paths.push(join(dir, 'meta.json'))
    } else if (entry.name.startsWith('session_'))
      paths.push(join(root, entry.name, 'meta.json'))
  }
  return paths
}

export function readVibe(options: SourceOptions): Promise<SourceResult> {
  return snapshots(
    options,
    { tool: 'vibe', label: 'Mistral Vibe' },
    async (save) => {
      const home = singleRoot(
        options.env?.['VIBE_HOME'],
        join(options.home, '.vibe'),
      )
      for (const root of await listRoots(
        undefined,
        [join(home, 'logs/session')],
        options.home,
      )) {
        for (const path of await sessionPaths(root)) {
          const data = record(await optionalJson(path))
          const meta = record(data['metadata'] ?? data)
          const ms = instant(meta['start_time'])
          if (!Number.isFinite(ms)) continue
          const stats = record(meta['stats'])
          const cacheRead = count(stats['session_cached_tokens'])
          const usage = meta['stats']
            ? {
                input: count(stats['session_prompt_tokens']) - cacheRead,
                output: count(stats['session_completion_tokens']),
                cacheRead,
                cacheWrite: 0,
              }
            : await unifiedUsage(dirname(path))
          const session =
            text(meta['session_id']) ||
            (basename(path) === 'meta.json'
              ? basename(dirname(path))
              : basename(path, '.json'))
          save([session], { ms, ...modelInfo(meta), ...usage })
        }
      }
    },
  )
}
