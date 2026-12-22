import { afterEach, expect, it } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { aggregate } from '../src/aggregate'
import { readClaude } from '../src/sources/claude'

const sinceMs = Date.parse('2026-11-14T15:00:00Z')
const homes: string[] = []
afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true })
})
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'madefeed-claude-wrappers-'))
  homes.push(home)
  return { home, sinceMs, env: {} }
}
type Message = {
  readonly id: string
  readonly input: number
  readonly output: number
}
async function transcript(path: string, messages: readonly Message[]) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(
    path,
    messages
      .map(({ id, input, output }) =>
        JSON.stringify({
          type: 'assistant',
          timestamp: '2026-11-15T03:00:00Z',
          requestId: `request-${id}`,
          message: {
            id,
            model: 'claude-test',
            usage: { input_tokens: input, output_tokens: output },
          },
        }),
      )
      .join('\n'),
  )
}
const orca = (home: string) =>
  join(home, 'Library/Application Support/orca/claude-profiles/p/home')

it('counts transcripts from Orca profiles and T3 Code instance homes', async () => {
  // Given
  const options = await fixture()
  await transcript(join(orca(options.home), 'projects/x/s.jsonl'), [
    { id: 'm1', input: 10, output: 5 },
  ])
  await transcript(
    join(
      options.home,
      '.local/share/orca/claude-profiles/g/home/projects/x/s.jsonl',
    ),
    [{ id: 'm3', input: 1, output: 1 }],
  )
  await transcript(join(options.home, 't3-claude/projects/y/s.jsonl'), [
    { id: 'm2', input: 20, output: 5 },
  ])
  await mkdir(join(options.home, '.t3/userdata'), { recursive: true })
  await writeFile(
    join(options.home, '.t3/userdata/settings.json'),
    JSON.stringify({
      providerInstances: {
        work: {
          driver: 'claudeAgent',
          environment: [
            {
              name: 'CLAUDE_CONFIG_DIR',
              value: '~/t3-claude',
              sensitive: false,
            },
          ],
        },
      },
    }),
  )
  // When
  const result = await readClaude(options)
  // Then
  expect(result.supported).toBe(true)
  expect(aggregate(result.rows)).toEqual([
    {
      date: '2026-11-15',
      tool: 'claude-code',
      model: 'claude-test',
      provider: 'anthropic',
      tokens: 25,
      input: 20,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
    },
    {
      date: '2026-11-15',
      tool: 'orca',
      model: 'claude-test',
      provider: 'anthropic',
      tokens: 17,
      input: 11,
      output: 6,
      cacheRead: 0,
      cacheWrite: 0,
    },
  ])
})

it('counts a message kept in ~/.claude and in an Orca profile once', async () => {
  // Given: Orca merges a profile's history into the default home.
  const options = await fixture()
  const shared = [{ id: 'm1', input: 10, output: 5 }]
  await transcript(join(options.home, '.claude/projects/x/a.jsonl'), shared)
  await transcript(join(orca(options.home), 'projects/x/a.jsonl'), shared)
  // When
  const result = await readClaude(options)
  // Then
  expect(aggregate(result.rows).map((row) => row.tokens)).toEqual([15])
})

it('reads a profile whose projects folder is a link to ~/.claude', async () => {
  // Given: the layout Orca leaves once it shares a profile's history.
  const options = await fixture()
  await transcript(join(options.home, '.claude/projects/x/a.jsonl'), [
    { id: 'm1', input: 10, output: 5 },
  ])
  await mkdir(orca(options.home), { recursive: true })
  await symlink(
    join(options.home, '.claude/projects'),
    join(orca(options.home), 'projects'),
  )
  // When
  const result = await readClaude(options)
  // Then
  expect(result.supported).toBe(true)
  expect(aggregate(result.rows).map((row) => row.tokens)).toEqual([15])
})
