import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function t3Home(home: string, base = '.t3'): Promise<string> {
  const state = join(home, base, 'userdata')
  await mkdir(state, { recursive: true })
  return state
}

export async function t3Settings(state: string, value: unknown): Promise<void> {
  await writeFile(join(state, 'settings.json'), JSON.stringify(value))
}
