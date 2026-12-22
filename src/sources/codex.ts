import { join, basename } from 'node:path'
import {
  count,
  directory,
  textLines,
  parseJson,
  ZstdUnavailableError,
  recentFile,
  record,
  timestamp,
  modelName,
  providerName,
  unsupported,
} from '../aggregate'
import type { SourceOptions, SourceResult, UsageRow } from '../aggregate'
import { effortLevel } from '../efforts'
import type { EffortLevel } from '../efforts'
import { kstDateOf } from '../kst'
import { zstdDecompressor } from '../zstd'
import type { Decompressor } from '../zstd'
import { agentRoots } from './wrapper-roots'
import { optionalRead, usageFiles } from './wrapper-files'
import { wrapperSessions } from './wrapper-sessions'
import { attribute, CODEX_ORIGINATORS } from './attribution'
import { fastName, withBaseZeros } from './speed'
import type { WrapperTool } from '../tools'

export async function* rolloutLines(
  path: string,
  zstd?: Decompressor,
): AsyncGenerator<string> {
  let read = false
  try {
    for await (const line of textLines(path, zstd)) {
      read = true
      yield line
    }
  } catch (error) {
    if (
      read ||
      !(error instanceof Error) ||
      !('code' in error) ||
      error.code !== 'ENOENT'
    )
      throw error
    yield* textLines(counterpart(path), zstd)
  }
}

function counterpart(path: string): string {
  return path.endsWith('.zst') ? path.slice(0, -4) : `${path}.zst`
}

/** The file to read for a listed rollout: Codex may compress it meanwhile. */
export async function recentRollout(
  path: string,
  sinceMs: number,
): Promise<string | undefined> {
  for (const candidate of [path, counterpart(path)]) {
    try {
      return (await recentFile(candidate, sinceMs)) ? candidate : undefined
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      )
        throw error
    }
  }
  return undefined
}

type Rollout = {
  readonly path: string
  readonly owner: WrapperTool | undefined
  readonly optional: boolean
}
async function rollouts(options: SourceOptions): Promise<readonly Rollout[]> {
  const chosen = new Map<string, Rollout>()
  for (const { dir: home, owner, optional } of await agentRoots(
    options,
    'codex',
  )) {
    const local = new Map<string, string>()
    for (const name of ['sessions', 'archived_sessions']) {
      const root = join(home, name)
      if (!(await optionalRead(optional, () => directory(root)))) continue
      for await (const path of usageFiles(root, optional)) {
        const name = basename(path)
        if (
          !name.startsWith('rollout-') ||
          !(name.endsWith('.jsonl') || name.endsWith('.jsonl.zst'))
        )
          continue
        const key = name.endsWith('.zst') ? name.slice(0, -4) : name
        if (!local.has(key) || name.endsWith('.jsonl')) local.set(key, path)
      }
    }
    for (const [key, path] of local)
      if (!chosen.has(key)) chosen.set(key, { path, owner, optional })
  }
  const recent: Rollout[] = []
  for (const rollout of chosen.values()) {
    const present = await optionalRead(rollout.optional, () =>
      recentRollout(rollout.path, options.sinceMs),
    )
    if (present) recent.push({ ...rollout, path: present })
  }
  return recent
}

export async function readCodex(
  options: SourceOptions,
  registries = wrapperSessions(options),
): Promise<SourceResult> {
  const rows: UsageRow[] = []
  try {
    const [paths, sessions] = await Promise.all([rollouts(options), registries])
    const zstd =
      options.zstd === undefined
        ? zstdDecompressor()
        : (options.zstd ?? undefined)
    if (!zstd && paths.some(({ path }) => path.endsWith('.zst')))
      throw new ZstdUnavailableError()
    for (const { path, owner, optional } of paths) {
      const fileStart = rows.length
      const complete = await optionalRead(optional, async () => {
        let scope = attribute('codex', { owner })
        let seenMeta = false
        let rawModel: unknown
        let model = 'unknown'
        let effort: EffortLevel | undefined
        let tier = 'default'
        let provider = 'unknown'
        let previous = 0
        let previousUsage: Record<string, unknown> = {}
        for await (const line of rolloutLines(path, zstd)) {
          if (
            !line.includes('"turn_context"') &&
            !line.includes('"token_count"') &&
            !line.includes('"session_meta"') &&
            !line.includes('"thread_settings_applied"')
          )
            continue
          const event = record(parseJson(line))
          const data = record(event['payload'])
          if (event['type'] === 'session_meta') {
            provider = providerName(data['model_provider'])
            if (!seenMeta) {
              seenMeta = true
              scope = attribute('codex', {
                marker: CODEX_ORIGINATORS.get(data['originator']),
                session:
                  typeof data['id'] === 'string'
                    ? sessions.codex.get(data['id'])
                    : undefined,
                owner,
              })
              for (let i = fileStart; i < rows.length; i++) {
                const row = rows[i]
                if (row) rows[i] = { ...row, ...scope }
              }
            }
            continue
          }
          if (event['type'] === 'turn_context') {
            rawModel = data['model']
            model = modelName(rawModel)
            effort = effortLevel(data['effort'])
            continue
          }
          if (event['type'] !== 'event_msg') continue
          if (data['type'] === 'thread_settings_applied') {
            const serviceTier = record(data['thread_settings'])['service_tier']
            tier = typeof serviceTier === 'string' ? serviceTier : 'default'
            continue
          }
          if (data['type'] !== 'token_count') continue
          const info = record(data['info'])
          const cumulative = record(info['total_token_usage'])
          const total = cumulative['total_tokens']
          if (
            typeof total !== 'number' ||
            !Number.isSafeInteger(total) ||
            total < 0
          )
            continue
          const delta =
            total >= previous
              ? total - previous
              : count(record(info['last_token_usage'])['total_tokens'])
          const reset = total < previous
          const usage = reset ? record(info['last_token_usage']) : cumulative
          const difference = (name: string) =>
            Math.max(
              0,
              count(usage[name]) - (reset ? 0 : count(previousUsage[name])),
            )
          const cacheRead = difference('cached_input_tokens')
          const cacheWrite = difference('cache_write_input_tokens')
          const input = Math.max(
            0,
            difference('input_tokens') - cacheRead - cacheWrite,
          )
          const output = difference('output_tokens')
          const reasoning = difference('reasoning_output_tokens')
          const reported =
            (typeof usage['input_tokens'] === 'number' ||
              typeof usage['output_tokens'] === 'number') &&
            [
              'input_tokens',
              'output_tokens',
              'cached_input_tokens',
              'cache_write_input_tokens',
              'reasoning_output_tokens',
            ].some((name) => count(usage[name]) > 0)
          previous = total
          previousUsage = cumulative
          const ms = timestamp(event['timestamp'])
          const fast = tier === 'priority' ? fastName(rawModel) : undefined
          if (Number.isFinite(ms) && ms >= options.sinceMs && delta > 0)
            rows.push({
              date: kstDateOf(ms),
              ...scope,
              model: fast ?? model,
              ...(fast ? { speedBase: model } : {}),
              provider,
              tokens: delta,
              ...(effort ? { efforts: { [effort]: delta } } : {}),
              ...(reported
                ? { input, output, cacheRead, cacheWrite, reasoning }
                : {}),
            })
        }
        return true
      })
      if (!complete) rows.length = fileStart
    }
    return { supported: true, rows: withBaseZeros(rows) }
  } catch (error) {
    if (error instanceof ZstdUnavailableError)
      return { supported: false, rows: [], reason: error.message }
    return unsupported(error, 'Codex 기록을 읽지 못해 이번에는 빼고 올려요.')
  }
}
