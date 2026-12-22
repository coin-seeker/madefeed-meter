import { rm } from 'node:fs/promises'
import { afterEach, expect, it } from 'bun:test'
import { readAgy } from '../src/sources/agy'
import {
  chatGeneration,
  database,
  fixture,
  generation,
  seconds,
  step,
} from './agy-fixtures'

const homes: string[] = []
afterEach(async () => {
  for (const home of homes.splice(0))
    await rm(home, { recursive: true, force: true })
})

async function setup() {
  const options = await fixture()
  homes.push(options.home)
  return options
}

it('retains the exact model spelling while recognizing raw display tags and id suffixes', async () => {
  // Given
  const options = await setup()
  const names = [
    'gemini-4-neon-xhigh',
    'Gemini 3.1 Pro (Extra High)',
    'gemini-3.1-pro-high',
    'gemini-3.1-pro-extra-high',
    'gemini-3.1-pro-extra-low',
    'gemini-3.1-pro-low',
    'Gemini 3.1 Pro (Max)',
  ]
  database(options.root, 'a.db', {
    generations: names.map((text, i) =>
      chatGeneration({ secs: seconds, text, call: { input: i + 1 } }),
    ),
  })
  // When
  const result = await readAgy(options)
  // Then
  expect(result.rows).toMatchObject([
    { model: 'gemini-4-neon-xhigh', tokens: 1, efforts: { xhigh: 1 } },
    {
      model: 'gemini-3.1-pro',
      tokens: 27,
      efforts: { xhigh: 6, high: 3, low: 6, max: 7 },
    },
  ])
  expect(result.rows[1]?.efforts).toStrictEqual({
    xhigh: 6,
    high: 3,
    low: 6,
    max: 7,
  })
})

it.each(['id', 'text'])(
  'prefers the alias effort over the raw %s suffix',
  async (source) => {
    // Given
    const options = await setup()
    const names = [
      'gemini-3.5-flash-low',
      'gemini-3-flash-agent',
      'gemini-3.5-flash-extra-low',
    ]
    database(options.root, 'a.db', {
      generations: names.map((name, i) => generation(100 + i, name)),
      steps: names.map((text, i) =>
        source === 'id'
          ? step({ secs: seconds, call: { model: 100 + i, input: i + 1 } })
          : step({ secs: seconds, text, call: { input: i + 1 } }),
      ),
    })
    // When
    const result = await readAgy(options)
    // Then
    expect(result.rows).toMatchObject([
      { model: 'gemini-3.5-flash', tokens: 6 },
    ])
    expect(result.rows[0]?.efforts).toStrictEqual({ medium: 1, high: 2 })
  },
)

it('does not borrow effort from a fallback generation model', async () => {
  // Given
  const options = await setup()
  database(options.root, 'a.db', {
    generations: [generation(99, 'gemini-4-neon-high')],
    steps: [step({ secs: seconds, call: { model: 1999, input: 10 } })],
  })
  // When
  const result = await readAgy(options)
  // Then
  expect(result.rows).toMatchObject([{ model: 'gemini-4-neon', tokens: 10 }])
  expect(result.rows[0]).not.toHaveProperty('efforts')
})

it('uses effort from the winning id rather than the context or losing duplicate', async () => {
  // Given
  const options = await setup()
  database(options.root, 'a.db', {
    generations: [generation(99, 'Gemini 3.1 Pro (High)')],
    steps: [
      step({ secs: seconds, call: { id: 'same', model: 1999, input: 11 } }),
      step({
        secs: seconds,
        text: 'Gemini 3.1 Pro (Low)',
        call: { id: 'same', model: 99, output: 3 },
      }),
      step({
        secs: seconds,
        text: 'Gemini 3.1 Pro (Max)',
        call: { id: 'same', output: 7 },
      }),
    ],
  })
  // When
  const result = await readAgy(options)
  // Then
  expect(result.rows).toMatchObject([
    { model: 'gemini-3.1-pro', tokens: 18, efforts: { high: 18 } },
  ])
})
