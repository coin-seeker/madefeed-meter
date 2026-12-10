import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { files } from '../aggregate'
import { unavailable } from './orca-roots'

export async function optionalRead<T>(
  optional: boolean,
  read: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await read()
  } catch (error) {
    if (optional && unavailable(error)) return undefined
    throw error
  }
}

export async function* usageFiles(
  root: string,
  optional: boolean,
): AsyncGenerator<string> {
  if (!optional) {
    yield* files(root)
    return
  }
  const entries = await optionalRead(true, () =>
    readdir(root, { withFileTypes: true }),
  )
  for (const entry of entries ?? []) {
    const path = join(root, entry.name)
    if (entry.isDirectory()) yield* usageFiles(path, true)
    else if (entry.isFile()) yield path
  }
}
