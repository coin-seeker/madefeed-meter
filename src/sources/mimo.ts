import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { SourceResult } from '../aggregate'
import { mimoWorker } from './mimo-db'
import { listRoots, singleRoot } from './roots'
import { readSqliteSource, sqlitePaths } from './sqlite-reader'
import type { SqliteReaderOptions } from './sqlite-reader'

export function readMimo(options: SqliteReaderOptions): Promise<SourceResult> {
  return readSqliteSource(options, {
    tool: 'mimo',
    label: 'MiMo Code',
    worker: mimoWorker,
    paths: async () => {
      const data = singleRoot(
        options.env?.['XDG_DATA_HOME'],
        join(options.home, '.local/share'),
      )
      const roots = await listRoots(
        options.env?.['MIMOCODE_DATA_DIR'],
        [
          join(data, 'mimocode'),
          join(
            options.home,
            'Library/Application Support/orca/mimocode-hooks/shared/data',
          ),
        ],
        options.home,
      )
      const paths: string[] = []
      for (const root of roots) {
        for (const name of (await readdir(root)).toSorted())
          if (/^mimocode(?:-[A-Za-z0-9._-]+)?\.db$/.test(name))
            paths.push(join(root, name))
      }
      return sqlitePaths(paths)
    },
  })
}
