import { access, readFile, readdir, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import {
  count,
  directory,
  parseJson,
  record,
  timestamp,
  modelName,
  providerName,
  MeterError,
  unsupported,
} from '../aggregate'
import type { SourceOptions, SourceResult, UsageRow } from '../aggregate'
import { effortLevel, EFFORT_LEVELS } from '../efforts'
import { kstDateOf } from '../kst'
import { databaseWorker } from './opencode-db'
import type { DatabaseInput, DatabaseResult } from './opencode-db-types'
import { orderRoots, wrapperBases, wrapperOpenCodeRoots } from './wrapper-roots'
import type { Root } from './wrapper-roots'
import { optionalRead, usageFiles } from './wrapper-files'
import { wrapperSessions } from './wrapper-sessions'
import type { WrapperSessions } from './wrapper-sessions'
import { attribute } from './attribution'

const failure = 'OpenCode 기록을 제한 시간 안에 읽지 못해 이번에는 빼고 올려요.'

async function databaseRows(input: DatabaseInput): Promise<DatabaseResult> {
  const worker = new Worker(
    `const {parentPort,workerData}=require('node:worker_threads'); parentPort.postMessage((${databaseWorker.toString()})(workerData))`,
    {
      eval: true,
      workerData: input,
    },
  )
  try {
    return await new Promise<DatabaseResult>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer)
        reject(new MeterError(failure))
      }
      const timer = setTimeout(fail, 45_000)
      worker.once('error', fail)
      worker.once('exit', fail)
      worker.once('message', (value: DatabaseResult) => {
        clearTimeout(timer)
        resolve(value)
      })
    })
  } finally {
    await worker.terminate()
  }
}

async function legacyRows(
  { dir: root, owner, optional }: Root,
  options: SourceOptions,
  sessions: WrapperSessions['opencode'],
) {
  const rows = new Map<string, UsageRow>()
  const storage = join(root, 'storage/message')
  if (!(await optionalRead(optional, () => directory(storage)))) return rows
  for await (const path of usageFiles(storage, optional)) {
    if (!path.endsWith('.json')) continue
    const text = await optionalRead(optional, async () =>
      (await stat(path)).mtimeMs >= options.sinceMs
        ? readFile(path, 'utf8')
        : undefined,
    )
    if (text === undefined) continue
    const data = record(parseJson(text))
    const ms = timestamp(record(data['time'])['created'])
    if (
      !Number.isFinite(ms) ||
      ms < options.sinceMs ||
      typeof data['modelID'] !== 'string'
    )
      continue
    const raw = data['tokens']
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
    const tokens = record(raw)
    const cache = record(tokens['cache'])
    const input = count(tokens['input'])
    const reasoning = count(tokens['reasoning'])
    const output = count(tokens['output']) + reasoning
    const cacheRead = count(cache['read'])
    const cacheWrite = count(cache['write'])
    const sum = Math.max(
      count(tokens['total']),
      count(tokens['input']) +
        count(tokens['output']) +
        count(tokens['reasoning']) +
        count(cache['read']) +
        count(cache['write']),
    )
    if (sum === 0) continue
    const effort = effortLevel(data['variant'])
    const id =
      typeof data['id'] === 'string' ? data['id'] : basename(path, '.json')
    rows.set(id, {
      date: kstDateOf(ms),
      ...attribute('opencode', {
        session:
          typeof data['sessionID'] === 'string'
            ? sessions.get(data['sessionID'])
            : undefined,
        owner,
      }),
      model: modelName(data['modelID']),
      provider: providerName(data['providerID']),
      tokens: sum,
      ...(effort ? { efforts: { [effort]: sum } } : {}),
      ...(input + output + cacheRead + cacheWrite > 0
        ? { input, output, cacheRead, cacheWrite, reasoning }
        : {}),
    })
  }
  return rows
}

export async function readOpenCode(
  options: SourceOptions,
  registries = wrapperSessions(options),
): Promise<SourceResult> {
  try {
    const env = options.env ?? {}
    const custom = env['OPENCODE_DATA_DIR']
    const xdg = env['XDG_DATA_HOME']
    const roots =
      custom !== undefined
        ? custom.split(',')
        : [
            xdg && isAbsolute(xdg)
              ? join(xdg, 'opencode')
              : join(options.home, '.local/share/opencode'),
            ...[env['LOCALAPPDATA'], env['APPDATA']].flatMap((dir) =>
              dir ? [join(dir, 'opencode')] : [],
            ),
          ]
    const [bases, { opencode: sessions }, discovered] = await Promise.all([
      wrapperBases(options),
      registries,
      custom === undefined ? wrapperOpenCodeRoots(options) : [],
    ])
    const { plain, owned } = await orderRoots(
      roots,
      bases.filter(({ owner }) => owner === 'orca'),
    )
    const rows: UsageRow[] = []
    const seen = new Set<string>()
    const uniqueRoots = new Map<string, Root>()
    for (const root of [...plain, ...owned, ...discovered]) {
      const key = resolve(root.dir)
      if (!uniqueRoots.has(key)) uniqueRoots.set(key, root)
    }
    for (const location of uniqueRoots.values()) {
      const { dir: root, owner, optional } = location
      if (!(await optionalRead(optional, () => directory(root)))) continue
      const legacy = await legacyRows(location, options, sessions)
      const entries = await optionalRead(optional, () =>
        readdir(root, { withFileTypes: true }),
      )
      if (!entries) continue
      const names = entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
      const db = names.includes('opencode.db')
        ? 'opencode.db'
        : names.filter((name) => /^opencode-.*\.db$/.test(name)).sort()[0]
      const dbPath = db ? join(root, db) : undefined
      if (
        dbPath &&
        (!optional ||
          (await optionalRead(true, async () => {
            await access(dbPath, constants.R_OK)
            return true
          })))
      ) {
        const result = await databaseRows({
          path: dbPath,
          levels: EFFORT_LEVELS,
          sinceMs: options.sinceMs,
          legacyIds: [...legacy.keys()],
          excludedIds: [...seen],
          sessions: [...sessions],
          owner: owner ?? null,
        })
        if ('error' in result)
          return { supported: false, reason: failure, rows: [] }
        rows.push(
          ...result.totals.map(
            ([
              date,
              model,
              provider,
              tokens,
              input,
              output,
              cacheRead,
              cacheWrite,
              reasoning,
              reported,
              tool,
              efforts,
            ]) => ({
              date,
              ...attribute('opencode', { owner: tool }),
              model: modelName(model),
              provider: providerName(provider),
              tokens,
              ...(efforts ? { efforts } : {}),
              ...(reported
                ? { input, output, cacheRead, cacheWrite, reasoning }
                : {}),
            }),
          ),
        )
        for (const id of result.knownIds) seen.add(id)
      }
      for (const [id, row] of legacy) {
        if (seen.has(id)) continue
        rows.push(row)
        seen.add(id)
      }
    }
    return { supported: true, rows }
  } catch (error) {
    return unsupported(error, failure)
  }
}
