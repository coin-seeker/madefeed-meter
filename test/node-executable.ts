import { execFileSync } from 'node:child_process'

// Resolve before the CLI fixtures clear the child environment, including PATH.
export const nodeExecutable = execFileSync('node', ['-p', 'process.execPath'], {
  encoding: 'utf8',
}).trim()
