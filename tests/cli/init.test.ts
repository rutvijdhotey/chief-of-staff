import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  installClaudeConfig,
  installClaudeSlashCommand,
  installMcpConfig,
} from '../../src/cli/init.js';

describe('cos init installer', () => {
  it('merges PermissionRequest, Notification, Stop hooks idempotently without clobbering existing hooks', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-init-'));
    const settingsPath = join(dir, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo existing' }] },
            ],
          },
          theme: 'dark',
        },
        null,
        2,
      ),
    );

    await installClaudeConfig(settingsPath, 'http://127.0.0.1:4848/api/hooks/event');
    await installClaudeConfig(settingsPath, 'http://127.0.0.1:4848/api/hooks/event'); // run twice

    const updated = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(updated.theme).toBe('dark');
    expect(updated.hooks.PreToolUse).toHaveLength(1);
    expect(updated.hooks.PermissionRequest).toHaveLength(1);
    expect(updated.hooks.Notification).toHaveLength(1);
    expect(updated.hooks.Stop).toHaveLength(1);
  });

  it('merges MCP server entry idempotently without overwriting existing servers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-mcp-init-'));
    const mcpPath = join(dir, 'mcp.json');
    await writeFile(
      mcpPath,
      JSON.stringify({ mcpServers: { existing: { command: 'node', args: ['a.js'] } } }, null, 2),
    );

    await installMcpConfig(mcpPath, '/usr/local/bin/cos');
    await installMcpConfig(mcpPath, '/usr/local/bin/cos');

    const updated = JSON.parse(await readFile(mcpPath, 'utf8'));
    expect(updated.mcpServers.existing).toEqual({ command: 'node', args: ['a.js'] });
    expect(updated.mcpServers['chief-of-staff']).toEqual({
      command: '/usr/local/bin/cos',
      args: ['mcp'],
    });
  });

  it('rejects shell metacharacters in cosBin or hookEndpoint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-sec-init-'));
    const settingsPath = join(dir, 'settings.json');
    await expect(
      installClaudeConfig(settingsPath, 'http://127.0.0.1:4848/api/hooks/event;rm -rf /'),
    ).rejects.toThrow();
    await expect(
      installClaudeConfig(settingsPath, 'http://127.0.0.1:4848/api/hooks/event', 'cos;echo pwn'),
    ).rejects.toThrow();
  });

  it('installs ~/.claude/commands/cos.md idempotently and rejects unsafe cosBin', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-cmd-init-'));
    const cmdPath = join(dir, 'commands', 'cos.md');

    await installClaudeSlashCommand(cmdPath, '/usr/local/bin/cos');
    const first = await readFile(cmdPath, 'utf8');
    await installClaudeSlashCommand(cmdPath, '/usr/local/bin/cos');
    const second = await readFile(cmdPath, 'utf8');

    expect(first).toBe(second);
    expect(first).toContain('cos_get_brief');
    expect(first).toContain('/usr/local/bin/cos open');

    await expect(installClaudeSlashCommand(cmdPath, 'cos;rm -rf /')).rejects.toThrow();
  });

  it('configures statusLine idempotently and wraps an existing user statusLine command without double-wrapping', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'cos-statusline-init-'));
    const settingsPath = join(dir, 'settings.json');
    await writeFile(
      settingsPath,
      JSON.stringify({
        statusLine: { type: 'command', command: 'jq -r .model.display_name' },
      }),
      'utf8',
    );

    await installClaudeConfig(settingsPath, 'http://127.0.0.1:4848/api/hooks/event', '/usr/local/bin/cos');
    const first = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(first.statusLine.type).toBe('command');
    expect(first.statusLine.command).toContain('/usr/local/bin/cos statusline');
    expect(first.statusLine.command).toContain('--chain-b64');
    expect(first.statusLine.command).toContain('# cos-statusline');

    // Second run must be idempotent and preserve the exact same chain
    await installClaudeConfig(settingsPath, 'http://127.0.0.1:4848/api/hooks/event', '/usr/local/bin/cos');
    const second = JSON.parse(await readFile(settingsPath, 'utf8'));
    expect(second.statusLine.command).toBe(first.statusLine.command);
  });
});
