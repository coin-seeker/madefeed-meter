/** Agents whose own records the meter reads. */
export const BASE_TOOLS = [
  'claude-code',
  'codex',
  'opencode',
  'gemini',
  'pi',
  'omp',
  'omo',
  'agy',
  'hermes',
  'grok',
  'amp',
  'droid',
  'codebuff',
  'cline',
  'goose',
  'openclaw',
  'kilo',
  'kimi',
  'qwen',
  'copilot',
  'zcode',
  'dsh',
  'muse',
  'gjc',
  'kimchi',
  'mimo',
  'junie',
  'vibe',
  'roo',
  'aside',
  'devin',
] as const

/** Launchers that run those agents; usage run through one is counted as it. */
export const WRAPPER_TOOLS = [
  'orca',
  't3code',
  'ccs',
  'ccr',
  'cmux',
  'ao',
  'cockpit',
] as const

export type BaseTool = (typeof BASE_TOOLS)[number]
export type WrapperTool = (typeof WRAPPER_TOOLS)[number]
export type Tool = BaseTool | WrapperTool
