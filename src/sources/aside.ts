import { join } from 'node:path'
import {
  count,
  jsonLines,
  modelName,
  providerName,
  record,
  unsupported,
} from '../aggregate'
import type { SourceResult } from '../aggregate'
import { kstDateOf } from '../kst'
import { Calls, eventMs, projectedRows, subdirs, text } from './aside-devin'
import type { Call } from './aside-devin'
import { listRoots } from './roots'
import { sqlitePaths } from './sqlite-reader'
import type { SqliteReaderOptions } from './sqlite-reader'
import { inferProvider } from './vendor'

const failure = 'Aside 기록을 읽지 못해 이번에는 빼고 올려요.'
const sql = `SELECT at,
  body ->> '$.message.timestamp' AS timestamp,
  body ->> '$.message.model' AS model,
  body ->> '$.message.provider' AS provider,
  body ->> '$.message.responseId' AS responseId,
  body ->> '$.message.usage.input' AS input,
  body ->> '$.message.usage.output' AS output,
  body ->> '$.message.usage.cacheRead' AS cacheRead,
  body ->> '$.message.usage.cacheWrite' AS cacheWrite,
  body ->> '$.message.usage.reasoning' AS reasoning
  FROM bayside_events WHERE kind='message' AND json_valid(body)
  AND body ->> '$.message.role'='assistant' ORDER BY session, seq`

function vendor(value: unknown, model: string) {
  const route = providerName(text(value))
  if (route === 'claude-code') return 'anthropic'
  if (route === 'openai-codex') return 'openai'
  return ['unknown', 'ai-gateway', 'aside'].includes(route)
    ? inferProvider(model)
    : route
}

function response(
  message: Record<string, unknown>,
  usage: Record<string, unknown>,
  at?: unknown,
): Call | undefined {
  const ms = eventMs(message['timestamp']) ?? eventMs(at)
  if (!ms) return
  const input = count(usage['input'])
  const output = count(usage['output'])
  const cacheRead = count(usage['cacheRead'])
  const cacheWrite = count(usage['cacheWrite'])
  const tokens = input + output + cacheRead + cacheWrite
  if (!tokens) return
  const model = modelName(text(message['model']))
  const provider = vendor(message['provider'], model)
  const id = text(message['responseId'])
  return {
    ms,
    key: id && JSON.stringify([provider, id]),
    row: {
      tool: 'aside',
      date: kstDateOf(ms),
      model,
      provider,
      tokens,
      input,
      output,
      cacheRead,
      cacheWrite,
      ...(usage['reasoning'] == null
        ? {}
        : { reasoning: Math.min(output, count(usage['reasoning'])) }),
    },
  }
}

export async function readAside(
  options: SqliteReaderOptions,
): Promise<SourceResult> {
  try {
    const roots = await listRoots(
      options.env?.['ASIDE_HOME'],
      [join(options.home, '.aside')],
      options.home,
    )
    const paths: string[] = []
    const logs: string[] = []
    for (const root of roots) {
      for (const account of await subdirs(join(root, 'u'))) {
        paths.push(join(account, 'bayside.sqlite'))
        for (const session of await subdirs(join(account, 'sessions')))
          logs.push(join(session, 'messages.jsonl'))
      }
    }
    const calls = new Calls()
    for (const row of await projectedRows(
      { paths, table: 'bayside_events', sql },
      options.timeoutMs,
    ))
      calls.add(response(row, row, row['at']))
    for (const log of await sqlitePaths(logs)) {
      for await (const line of jsonLines(log)) {
        const message = record(line)
        if (message['role'] === 'assistant')
          calls.add(response(message, record(message['usage'])))
      }
    }
    return calls.result(options.sinceMs, failure)
  } catch (error) {
    return unsupported(error, failure)
  }
}
