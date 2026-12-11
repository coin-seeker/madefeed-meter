import { aggregate, modelName, payload } from './aggregate'
import type { UsageRow } from './aggregate'
import { uploadUsage } from './api'
import type { Api, UploadResult } from './api'
import { foldWrappers, isWrapperBase } from './sources/attribution'
import { foldSpeed } from './sources/speed'
import { WRAPPER_TOOLS } from './tools'

const launchers = new Set<string>(WRAPPER_TOOLS)
const groupKey = (row: UsageRow, tool = row.tool) =>
  JSON.stringify([row.date, tool, modelName(row.model)])

function partition(rows: readonly UsageRow[]) {
  const involvedBases = new Set<string>()
  for (const row of rows) {
    if (launchers.has(row.tool) && row.base && isWrapperBase(row.base)) {
      involvedBases.add(groupKey(row, row.base))
    }
  }
  const attributed: UsageRow[] = []
  const other: UsageRow[] = []
  for (const row of rows) {
    const involved =
      launchers.has(row.tool) ||
      (isWrapperBase(row.tool) && involvedBases.has(groupKey(row)))
    if (involved) attributed.push(row)
    else other.push(row)
  }
  return { attributed, other }
}

type UploadRun = {
  readonly deviceName: string
  readonly rows: readonly UsageRow[]
  readonly withheldRows: readonly UsageRow[]
  readonly machineId: string | undefined
  readonly backfillRevision: number | undefined
  /** Report fast usage under its base model (see foldSpeed). */
  readonly unsplit: boolean
}

export async function uploadRun(
  api: Api,
  token: string,
  input: UploadRun,
): Promise<{
  readonly result: UploadResult
  readonly backfillDone: boolean
}> {
  const { deviceName, machineId, backfillRevision } = input
  const unsplit = input.unsplit || backfillRevision !== undefined
  const rows = unsplit ? foldSpeed(input.rows) : input.rows
  const withheldRows = unsplit
    ? foldSpeed(input.withheldRows)
    : input.withheldRows
  const send = (batch: readonly UsageRow[], revision?: number) =>
    uploadUsage(api, token, {
      ...payload(deviceName, batch),
      ...(machineId ? { machineId } : {}),
      ...(revision !== undefined
        ? { backfill: true, backfillRevision: revision }
        : {}),
    })
  if (backfillRevision === undefined) {
    const { attributedFrom: _, ...result } = await send(rows)
    return { result, backfillDone: false }
  }
  const { attributed, other } = partition(rows)
  if (attributed.length === 0 && withheldRows.length === 0) {
    const { attributedFrom: _, ...result } = await send(rows, backfillRevision)
    return { result, backfillDone: true }
  }
  const { attributedFrom, ...normal } = await send(attributed)
  if (!attributedFrom) return { result: normal, backfillDone: false }
  const earlier = attributed.filter((row) => row.date < attributedFrom)
  const earlierWithheld = withheldRows.filter(
    (row) => row.date < attributedFrom,
  )
  const { attributedFrom: _, ...history } = await send(
    [...other, ...foldWrappers([...earlier, ...earlierWithheld])],
    backfillRevision,
  )
  return {
    backfillDone: true,
    result: {
      ...history,
      accepted: normal.accepted + history.accepted,
      ignored:
        Math.max(0, normal.ignored - aggregate(earlier).length) +
        history.ignored,
      votesGranted: normal.votesGranted + history.votesGranted,
    },
  }
}
