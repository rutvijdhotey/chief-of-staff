import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const COS_HOOK_MARKER = '# cos-hook';
const CLAUDE_HOOK_EVENTS = ['PermissionRequest', 'Notification', 'Stop'] as const;

function isLoopbackUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return (
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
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
  const tmpPath = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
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
      ((h as { command: string }).command.includes(COS_HOOK_MARKER)),
  );
}

export async function installClaudeConfig(
  settingsPath: string,
  hookEndpoint: string,
  cosBin = 'cos',
): Promise<void> {
  if (!isLoopbackUrl(hookEndpoint)) {
    throw new Error(`Refusing non-loopback hook endpoint: ${hookEndpoint}`);
  }

  const settings = await readJsonFileOrEmpty(settingsPath);
  const existingHooks =
    settings.hooks && typeof settings.hooks === 'object' && !Array.isArray(settings.hooks)
      ? ({ ...(settings.hooks as Record<string, unknown>) })
      : {};

  for (const eventName of CLAUDE_HOOK_EVENTS) {
    const currentList = Array.isArray(existingHooks[eventName])
      ? (existingHooks[eventName] as unknown[])
      : [];
    const preserved = currentList.filter((item) => !isCosHookEntry(item));
    preserved.push({
      matcher: '*',
      hooks: [
        {
          type: 'command',
          command: `${cosBin} hook ${eventName} --endpoint ${hookEndpoint} ${COS_HOOK_MARKER}`,
        },
      ],
    });
    existingHooks[eventName] = preserved;
  }

  settings.hooks = existingHooks;
  await atomicWriteJson(settingsPath, settings);
}

export async function installMcpConfig(
  mcpPath: string,
  cosBinPath = 'cos',
): Promise<void> {
  const cfg = await readJsonFileOrEmpty(mcpPath);
  const servers =
    cfg.mcpServers && typeof cfg.mcpServers === 'object' && !Array.isArray(cfg.mcpServers)
      ? ({ ...(cfg.mcpServers as Record<string, unknown>) })
      : {};

  servers['chief-of-staff'] = {
    command: cosBinPath,
    args: ['mcp'],
  };

  cfg.mcpServers = servers;
  await atomicWriteJson(mcpPath, cfg);
}
