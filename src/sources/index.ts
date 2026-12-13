import type { SourceOptions } from '../aggregate'
import { readClaude } from './claude'
import { readCodex } from './codex'
import { readOpenCode } from './opencode'
import { readGemini } from './gemini'
import { readPi } from './pi'
import { readOmp } from './omp'
import { readOmo } from './omo'
import { readAgy } from './agy'
import { readHermes } from './hermes'
import { readGrok } from './grok'
import { readAmp } from './amp'
import { readDroid } from './droid'
import { readCodebuff } from './codebuff'
import { readCline } from './cline'
import { readKimi } from './kimi'
import { readQwen } from './qwen'
import { readGoose } from './goose'
import { readKilo } from './kilo'
import { readZcode } from './zcode'
import { readOpenClaw } from './openclaw'
import { readCopilot } from './copilot'
import { readDsh } from './dsh'
import { readMuse } from './muse'
import { readGjc } from './gjc'
import { readKimchi } from './kimchi'
import { readMimo } from './mimo'
import { readJunie } from './junie'
import { readVibe } from './vibe'
import { readRoo } from './roo'
import { readAside } from './aside'
import { readDevin } from './devin'
import { withholdIncompleteAttribution, withSiblingZeros } from './attribution'
import { presentWrappers } from './wrapper-roots'
import { wrapperSessions } from './wrapper-sessions'
import { WRAPPER_TOOLS } from '../tools'

const newSourceReaders = [
  readAmp,
  readDroid,
  readCodebuff,
  readCline,
  readKimi,
  readQwen,
  readGoose,
  readKilo,
  readZcode,
  readOpenClaw,
  readCopilot,
  readDsh,
] as const

export const sourceReaders = [
  readClaude,
  readCodex,
  readOpenCode,
  readGemini,
  readPi,
  readOmp,
  readOmo,
  readAgy,
  readHermes,
  readGrok,
  ...newSourceReaders,
  readMuse,
  readGjc,
  readKimchi,
  readMimo,
  readJunie,
  readVibe,
  readRoo,
  readAside,
  readDevin,
] as const

export async function readSources(options: SourceOptions) {
  const registries = wrapperSessions(options)
  const [raw, present] = await Promise.all([
    Promise.all(
      sourceReaders.map((read) =>
        read === readClaude
          ? readClaude(options, registries)
          : read === readCodex
            ? readCodex(options, registries)
            : read === readOpenCode
              ? readOpenCode(options, registries)
              : read(options),
      ),
    ),
    presentWrappers(options),
  ])
  const emitted = new Set(
    raw.flatMap(({ rows }) => rows.map(({ tool }) => tool)),
  )
  for (const tool of WRAPPER_TOOLS) if (emitted.has(tool)) present.add(tool)
  const { results, partialAgyDates, withheldRows } =
    withholdIncompleteAttribution(
      raw.map((result, index) => {
        const read = sourceReaders[index]
        const base =
          read === readClaude
            ? 'claude-code'
            : read === readCodex
              ? 'codex'
              : read === readOpenCode
                ? 'opencode'
                : read === readAgy
                  ? 'agy'
                  : undefined
        return {
          base,
          result: base
            ? { ...result, rows: withSiblingZeros(base, result.rows, present) }
            : result,
        }
      }),
    )
  const codex = results[sourceReaders.indexOf(readCodex)]?.supported === true
  const agy = results[sourceReaders.indexOf(readAgy)]?.supported === true
  const hermes = results[sourceReaders.indexOf(readHermes)]?.supported === true
  const newSourcesOk = newSourceReaders.every(
    (read) => results[sourceReaders.indexOf(read)]?.supported === true,
  )
  return {
    results,
    codex,
    agy,
    hermes,
    newSourcesOk,
    partialAgyDates,
    withheldRows,
  }
}
