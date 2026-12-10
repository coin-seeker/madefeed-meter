import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export async function jsonl(path: string, values: readonly unknown[]) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, values.map((value) => JSON.stringify(value)).join('\n'))
}

export function claudeEvent(
  id: string,
  ms: number,
  tokens: number,
  entrypoint?: string,
) {
  return {
    type: 'assistant',
    timestamp: new Date(ms).toISOString(),
    requestId: id,
    sessionId: id,
    entrypoint,
    message: { id, model: 'claude-test', usage: { input_tokens: tokens } },
  }
}

export function rollout(
  id: string,
  ms: number,
  tokens: number,
  originator?: string,
) {
  return [
    {
      type: 'session_meta',
      payload: { id, originator, model_provider: 'openai' },
    },
    { type: 'turn_context', payload: { model: 'gpt-test' } },
    {
      type: 'event_msg',
      timestamp: new Date(ms).toISOString(),
      payload: {
        type: 'token_count',
        info: { total_token_usage: { total_tokens: tokens } },
      },
    },
  ]
}

export async function registry(path: string, sql: string) {
  await mkdir(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  try {
    db.exec(sql)
  } finally {
    db.close()
  }
}

export const orcaRegistryPath =
  'Library/Application Support/orca/agent-hooks/agent-identities.db'

export async function wrapperToolsFixture(now = Date.now()) {
  const home = await mkdtemp(join(tmpdir(), 'madefeed-launchers-'))
  const owned = [
    ['ccs', '.ccs/instances/a', '.ccs/codex-instances/a'],
    [
      'ccr',
      '.claude-code-router/profiles/a/custom/claude',
      '.claude-code-router/profiles/a/codex',
    ],
    ['cmux', '.codex-accounts/claude/a', '.codex-accounts/a'],
    ['ao', '.ao/agent-accounts/claude/a', '.ao/agent-accounts/codex/a'],
    [
      'cockpit',
      '.cockpit_tools/instances/claude/a',
      '.cockpit_tools/instances/codex/a',
    ],
  ] as const
  const perTool: Record<string, number> = {
    'claude-code': 7,
    orca: 22,
    t3code: 16,
    codex: 13,
  }
  for (const [index, [tool, claude, codex]] of owned.entries()) {
    const earlier = now - ((index % 2) + 1) * 86_400_000
    await jsonl(join(home, claude, 'projects/x/log.jsonl'), [
      claudeEvent(tool, earlier, 20 + index),
    ])
    await jsonl(
      join(home, codex, `sessions/rollout-${tool}.jsonl`),
      rollout(tool, now, 30 + index),
    )
    perTool[tool] = 50 + index * 2
  }
  const duplicate = claudeEvent('duplicate', now, 7)
  await jsonl(join(home, '.claude/projects/x/log.jsonl'), [
    duplicate,
    claudeEvent('orca-registry', now, 11),
    claudeEvent('orca-marker', now, 11, 'orca'),
  ])
  await jsonl(
    join(
      home,
      'Library/Application Support/orca/claude-profiles/a/home/projects/x/log.jsonl',
    ),
    [duplicate],
  )
  await jsonl(
    join(home, '.codex/sessions/rollout-t3.jsonl'),
    rollout('t3', now, 16, 'T3 Code'),
  )
  await jsonl(
    join(home, '.codex/sessions/rollout-plain.jsonl'),
    rollout('plain', now, 13),
  )
  await registry(
    join(home, orcaRegistryPath),
    `CREATE TABLE provider_links(agent, provider_session_id, wsl_distro);
    INSERT INTO provider_links VALUES ('claude','orca-registry','');`,
  )
  return {
    home,
    env: {
      CLAUDE_CONFIG_DIR: owned
        .map(([, claude]) => join(home, claude))
        .join(','),
      CODEX_HOME: owned.map(([, , codex]) => join(home, codex)).join(','),
    },
    expected: {
      perTool,
      total: 328,
      today: new Date(now + 32_400_000).toISOString().slice(0, 10),
      orcaRegistry: 11,
    },
  }
}
