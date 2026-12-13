import { readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  count,
  jsonLines,
  modelName,
  parseJson,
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

const failure = 'Devin CLI 기록을 읽지 못해 이번에는 빼고 올려요.'
const sql = `SELECT m.session_id, m.created_at, s.model,
  chat_message ->> '$.metadata.request_id' AS request_id,
  chat_message ->> '$.metadata.generation_model' AS generation_model,
  chat_message ->> '$.metadata.metrics.input_tokens' AS input_tokens,
  chat_message ->> '$.metadata.metrics.output_tokens' AS output_tokens,
  chat_message ->> '$.metadata.metrics.cache_read_tokens' AS cache_read_tokens,
  chat_message ->> '$.metadata.metrics.cache_creation_tokens' AS cache_creation_tokens
  FROM message_nodes m JOIN sessions s ON m.session_id=s.id
  WHERE json_valid(chat_message) AND chat_message ->> '$.role'='assistant'
  ORDER BY m.row_id`

function actualModel(value: unknown) {
  const model = text(value)
  return /^(adaptive$|fusion(?:-|$))/i.test(model) ? '' : model
}

type Session = { readonly id: string; readonly model: string }
function request(
  session: Session,
  metadata: Record<string, unknown>,
  ms: number | undefined,
): Call | undefined {
  const name = actualModel(metadata['generation_model']) || session.model
  if (!ms || !name || !session.id) return
  const model = modelName(name)
  const metrics = record(metadata['metrics'])
  const input = count(metrics['input_tokens'])
  const output = count(metrics['output_tokens'])
  const cacheRead = count(metrics['cache_read_tokens'])
  const cacheWrite = count(metrics['cache_creation_tokens'])
  const tokens = input + output + cacheRead + cacheWrite
  if (!tokens) return
  const id = text(metadata['request_id'])
  return {
    ms,
    key: id && JSON.stringify([session.id, id]),
    row: {
      tool: 'devin',
      date: kstDateOf(ms),
      model,
      provider: inferProvider(model),
      tokens,
      input,
      output,
      cacheRead,
      cacheWrite,
    },
  }
}

async function readLog(path: string, calls: Calls) {
  const dir = dirname(path)
  const [metaPath] = await sqlitePaths([join(dir, 'meta.json')])
  const meta = metaPath
    ? record(parseJson(await readFile(metaPath, 'utf8')))
    : {}
  const session = {
    id: text(meta['id']) || basename(dir),
    model: actualModel(meta['model']),
  }
  const nodes = new Map<number, Call | undefined>()
  for await (const line of jsonLines(path)) {
    const event = record(line)
    if (event['kind'] !== 'node') continue
    const node = record(event['node'])
    const id = node['id']
    if (typeof id !== 'number' || !Number.isSafeInteger(id)) continue
    const message = record(node['message'])
    if (message['role'] !== 'assistant') {
      nodes.delete(id)
      continue
    }
    const metadata = record(message['metadata'])
    const ms = eventMs(metadata['created_at']) ?? eventMs(event['at'])
    nodes.set(id, request(session, metadata, ms))
  }
  for (const call of nodes.values()) calls.add(call)
}

export async function readDevin(
  options: SqliteReaderOptions,
): Promise<SourceResult> {
  try {
    const defaults = [
      join(options.home, '.local/share/devin/cli'),
      join(options.home, 'AppData/Roaming/devin/cli'),
    ]
    const appData = options.env?.['APPDATA']
    if (appData) defaults.push(join(appData, 'devin/cli'))
    const roots = await listRoots(
      options.env?.['DEVIN_CLI_HOME'],
      defaults,
      options.home,
    )
    const paths = roots.map((root) => join(root, 'sessions.db'))
    const calls = new Calls()
    for (const row of await projectedRows(
      { paths, table: 'message_nodes', sql },
      options.timeoutMs,
    )) {
      const session = {
        id: text(row['session_id']),
        model: actualModel(row['model']),
      }
      calls.add(
        request(session, { ...row, metrics: row }, eventMs(row['created_at'])),
      )
    }
    const logs: string[] = []
    for (const root of roots)
      for (const session of await subdirs(join(root, 'sessions')))
        logs.push(join(session, 'log.jsonl'))
    for (const log of await sqlitePaths(logs)) await readLog(log, calls)
    return calls.result(options.sinceMs, failure)
  } catch (error) {
    return unsupported(error, failure)
  }
}
