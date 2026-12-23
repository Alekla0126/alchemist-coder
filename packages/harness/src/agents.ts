import type { HarnessAdapter } from '@alchemist-coder/core';
import { acpHarness, type AcpLaunch } from './acp.ts';
import { binaryPath, detectBinary } from './detect.ts';
import type { SpawnFn } from './process.ts';

// Pinned so an adapter update can't change behaviour under the user; bump deliberately.
export const CLAUDE_ACP = '@agentclientprotocol/claude-agent-acp@0.119.2';
export const CODEX_ACP = '@agentclientprotocol/codex-acp@2.17.0';
export const GROK_CLI = '@xai-official/grok@1.0.116';

const versionOf = (pkg: string) => pkg.slice(pkg.lastIndexOf('@') + 1);

/** Runs an npm package through npx (downloaded once into the npm cache). */
function viaNpx(pkg: string, args: string[] = [], detect = detectBinary): () => Promise<AcpLaunch | null> {
  return async () => ((await detect('npx')).installed ? { command: 'npx', args: ['-y', pkg, ...args], version: versionOf(pkg) } : null);
}

/**
 * The ACP agent while Node's npx is there, else the CLI's own headless mode. Looked up again on every
 * detection, so installing Node.js (or a PATH that arrives late) switches without a restart.
 */
export function npxOrHeadless(acp: HarnessAdapter, headless: HarnessAdapter, hasNpx: boolean, hasBinary = detectBinary): HarnessAdapter {
  let useAcp = hasNpx;
  return {
    id: acp.id,
    label: acp.label,
    async detect() {
      useAcp = (await hasBinary('npx')).installed;
      return (useAcp ? acp : headless).detect();
    },
    run: (options) => (useAcp ? acp : headless).run(options),
  };
}

interface AgentOptions {
  spawn?: SpawnFn;
}

/** Claude Code through Anthropic's ACP adapter (Claude Agent SDK). */
export function claudeAgent(options: AgentOptions = {}): HarnessAdapter {
  return acpHarness(
    {
      id: 'claude-code',
      label: 'Claude Code',
      resolve: viaNpx(CLAUDE_ACP),
      modes: {
        default: { modes: ['default'] },
        acceptEdits: { modes: ['acceptEdits'] },
        plan: { modes: ['plan'] },
        bypassPermissions: { modes: ['bypassPermissions'] },
      },
    },
    options,
  );
}

/** Use the user's installed Codex when available: its account and model catalog match that binary. */
export function codexAgent(options: AgentOptions & { detectBinary?: typeof detectBinary } = {}): HarnessAdapter {
  const detect = options.detectBinary ?? detectBinary;
  const adapter = viaNpx(CODEX_ACP, [], detect);
  return acpHarness(
    {
      id: 'codex',
      label: 'Codex',
      async resolve() {
        const launch = await adapter();
        if (!launch || process.env.CODEX_PATH) return launch;
        const codex = await detect('codex');
        // Without an installed CLI the adapter's bundled Codex remains the fallback.
        const path = codex.installed ? binaryPath(codex.path ?? 'codex') : null;
        return path ? { ...launch, env: { CODEX_PATH: path } } : launch;
      },
      modes: {
        // read-only asks before every edit and command; agent edits the workspace on its own.
        default: { modes: ['read-only'], options: { collaboration_mode: 'default' } },
        acceptEdits: { modes: ['agent'], options: { collaboration_mode: 'default' } },
        plan: { modes: ['read-only'], options: { collaboration_mode: 'plan' } },
        bypassPermissions: { modes: ['agent-full-access'], options: { collaboration_mode: 'default' } },
      },
      authMethod: (env) => (env.CODEX_API_KEY || env.OPENAI_API_KEY ? { id: 'api-key', eager: true } : { id: 'chat-gpt', eager: false }),
    },
    options,
  );
}

/** Google's Gemini CLI, which speaks ACP natively (`gemini --acp`). */
export function geminiAgent(options: AgentOptions & { bin?: string; detectBinary?: typeof detectBinary } = {}): HarnessAdapter {
  const bin = options.bin ?? 'gemini';
  const detect = options.detectBinary ?? detectBinary;
  return acpHarness(
    {
      id: 'gemini',
      label: 'Gemini CLI',
      async resolve() {
        const d = await detect(bin);
        return d.installed ? { command: bin, args: ['--acp'], version: d.version } : null;
      },
      modes: {
        default: { modes: ['default'] },
        acceptEdits: { modes: ['autoEdit'] },
        plan: { modes: ['plan'] },
        bypassPermissions: { modes: ['yolo'] },
      },
      // The CLI's own flag, so a model picked in the app reaches it whether or not the session lists it.
      args: ({ model }) => (model && model !== 'default' ? ['-m', model] : []),
      // Google no longer serves personal "Code Assist" OAuth to third-party clients: API key or Vertex.
      authMethod: (env) => (env.GEMINI_API_KEY ? { id: 'gemini-api-key', eager: true } : env.GOOGLE_GENAI_USE_VERTEXAI ? { id: 'vertex-ai', eager: true } : null),
    },
    options,
  );
}

/** Kimi Code through its native ACP mode and the user's own CLI login. */
export function kimiAgent(options: AgentOptions & { bin?: string; detectBinary?: typeof detectBinary } = {}): HarnessAdapter {
  const bin = options.bin ?? 'kimi';
  const detect = options.detectBinary ?? detectBinary;
  return acpHarness(
    {
      id: 'kimi',
      label: 'Kimi Code',
      async resolve() {
        const d = await detect(bin);
        return d.installed ? { command: bin, args: ['acp'], version: d.version } : null;
      },
      modes: {
        default: { modes: ['default'] },
        acceptEdits: { modes: ['auto', 'acceptEdits'] },
        plan: { modes: ['plan'] },
        bypassPermissions: { modes: ['yolo'] },
      },
    },
    options,
  );
}

/** xAI's Grok Build (`grok agent stdio`), from PATH or through npx. */
export function grokAgent(options: AgentOptions & { bin?: string; detectBinary?: typeof detectBinary } = {}): HarnessAdapter {
  const bin = options.bin ?? 'grok';
  const detect = options.detectBinary ?? detectBinary;
  const npx = viaNpx(GROK_CLI, ['agent'], detect);
  return acpHarness(
    {
      id: 'grok',
      label: 'Grok Build',
      async resolve() {
        const d = await detect(bin);
        return d.installed ? { command: bin, args: ['agent'], version: d.version } : npx();
      },
      modes: {
        default: { modes: ['default', 'ask'] },
        acceptEdits: { modes: ['auto-edit', 'autoEdit', 'acceptEdits', 'default'] },
        plan: { modes: ['plan'] },
        bypassPermissions: { modes: ['yolo', 'always-approve', 'bypassPermissions'] },
      },
      // `-m` and `--always-approve` belong to `grok agent`: after `stdio` the CLI refuses them.
      args: ({ model, permissionMode }) => [
        ...(model && model !== 'default' ? ['-m', model] : []),
        ...(permissionMode === 'bypassPermissions' ? ['--always-approve'] : []),
        'stdio',
      ],
      // With XAI_API_KEY the CLI needs no sign-in; otherwise it opens grok.com in the browser.
      authMethod: (env) => (env.XAI_API_KEY ? null : { id: 'grok.com', eager: false }),
    },
    options,
  );
}
