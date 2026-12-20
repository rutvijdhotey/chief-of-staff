import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const COS_HOOK_MARKER = '# cos-hook';
const COS_STATUSLINE_MARKER = '# cos-statusline';
const CLAUDE_HOOK_EVENTS = ['PermissionRequest', 'Notification', 'Stop'] as const;

export function defaultStatusLineChainPath(): string {
  return join(homedir(), '.cos-dash', 'statusline-chain.json');
}
const SAFE_BIN_RE = /^[A-Za-z0-9/._-]+$/;
const SAFE_URL_RE = /^[A-Za-z0-9:/._-]+$/;

function isSafeLoopbackUrl(urlStr: string): boolean {
  if (!SAFE_URL_RE.test(urlStr)) return false;
  try {
    const parsed = new URL(urlStr);
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

async function readJsonFileOrEmpty(filePath: string): Promise<Record<string, unknown>> {
  try {
    const raw = await readFile(filePath, 'utf8');
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`Expected JSON object in ${filePath}`);
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return {};
    }
    throw err;
  }
}

async function atomicWriteJson(filePath: string, data: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  let mode = 0o600;
  try {
    const existing = await stat(filePath);
    mode = existing.mode & 0o777;
  } catch {
    // New file defaults to 0o600
  }
  const tmpPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode });
  await rename(tmpPath, filePath);
}

function isCosHookEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const hooks = (entry as { hooks?: unknown }).hooks;
  if (!Array.isArray(hooks)) return false;
  return hooks.some(
    (h) =>
      h &&
      typeof h === 'object' &&
      typeof (h as { command?: unknown }).command === 'string' &&
      (h as { command: string }).command.includes(COS_HOOK_MARKER),
  );
}

export async function installClaudeConfig(
  settingsPath: string,
  hookEndpoint: string,
  cosBin = 'cos',
  chainFilePath: string = defaultStatusLineChainPath(),
): Promise<void> {
  if (!isSafeLoopbackUrl(hookEndpoint)) {
    throw new Error(`Refusing unsafe or non-loopback hook endpoint: ${hookEndpoint}`);
  }
  if (!SAFE_BIN_RE.test(cosBin)) {
    throw new Error(`Refusing unsafe cos binary path: ${cosBin}`);
  }

  const settings = await readJsonFileOrEmpty(settingsPath);
  const existingHooks =
    settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
      ? { ...(settings.hooks as Record<string, unknown>) }
      : {};

  for (const eventName of CLAUDE_HOOK_EVENTS) {
    const currentList = Array.isArray(existingHooks[eventName])
      ? (existingHooks[eventName] as unknown[])
      : [];
    const preserved = currentList.filter((item) => !isCosHookEntry(item));
    // Hook command resolves active port & bearer token dynamically from ~/.cos-dash/daemon.json
    preserved.push({
      matcher: '*',
      hooks: [
        {
          type: 'command',
          command: `${cosBin} hook ${eventName} ${COS_HOOK_MARKER}`,
        },
      ],
    });
    existingHooks[eventName] = preserved;
  }

  settings.hooks = existingHooks;

  // Idempotently wire passive Claude statusLine capture while preserving any existing user statusLine command
  // in a 0o600 local file (never passing executable shell commands via CLI args).
  const existingSl =
    settings.statusLine &&
    typeof settings.statusLine === 'object' &&
    !Array.isArray(settings.statusLine)
      ? (settings.statusLine as Record<string, unknown>)
      : null;
  const existingSlCmd =
    existingSl && typeof existingSl.command === 'string' ? existingSl.command.trim() : '';

  let hasChain = false;
  if (existingSlCmd) {
    if (existingSlCmd.includes(COS_STATUSLINE_MARKER)) {
      hasChain = existingSlCmd.includes('--chain');
    } else {
      await atomicWriteJson(chainFilePath, { command: existingSlCmd });
      hasChain = true;
    }
  }

  const slCmd = hasChain
    ? `${cosBin} statusline --chain ${COS_STATUSLINE_MARKER}`
    : `${cosBin} statusline ${COS_STATUSLINE_MARKER}`;
  settings.statusLine = {
    ...(existingSl ?? {}),
    type: 'command',
    command: slCmd,
  };

  await atomicWriteJson(settingsPath, settings);
}

export async function installMcpConfig(
  mcpPath: string,
  cosBinPath = 'cos',
): Promise<void> {
  if (!SAFE_BIN_RE.test(cosBinPath)) {
    throw new Error(`Refusing unsafe cos binary path: ${cosBinPath}`);
  }
  const cfg = await readJsonFileOrEmpty(mcpPath);
  const servers =
    cfg.mcpServers && typeof cfg.mcpServers === 'object' && !Array.isArray(cfg.mcpServers)
      ? { ...(cfg.mcpServers as Record<string, unknown>) }
      : {};

  servers['chief-of-staff'] = {
    command: cosBinPath,
    args: ['mcp'],
  };

  cfg.mcpServers = servers;
  await atomicWriteJson(mcpPath, cfg);
}

export async function installClaudeSlashCommand(
  commandPath: string,
  cosBin = 'cos',
): Promise<void> {
  if (!SAFE_BIN_RE.test(cosBin)) {
    throw new Error(`Refusing unsafe cos binary path: ${cosBin}`);
  }
  const content = [
    '---',
    'description: Show Chief of Staff executive brief or open the live cockpit',
    '---',
    '',
    `Run the \`cos_get_brief\` MCP tool for the current repository (or run \`${cosBin} brief\` if the MCP server is unavailable) and present the 30-second executive brief: Needs Me queue, open PRs, 24h burn/rework, and Next 3 Moves.`,
    '',
    `If the user passed \`open\` (e.g. \`/cos open\`), run \`${cosBin} open\` to launch the live Chief of Staff cockpit in the browser.`,
    '',
  ].join('\n');

  await mkdir(dirname(commandPath), { recursive: true });
  let mode = 0o600;
  try {
    const existing = await stat(commandPath);
    mode = existing.mode & 0o777;
  } catch {
    // New file defaults to 0o600
  }
  const tmpPath = `${commandPath}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmpPath, content, { encoding: 'utf8', mode });
    await chmod(tmpPath, mode);
    await rename(tmpPath, commandPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}
