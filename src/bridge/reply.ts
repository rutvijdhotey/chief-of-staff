import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ToolKind } from '../types.js';
import type { ExecFn } from '../collectors/git-gh.js';

const execFileAsync = promisify(execFile);

const defaultExec: ExecFn = async (cmd, args, opts) => {
  const res = await execFileAsync(cmd, args, {
    cwd: opts?.cwd,
    timeout: opts?.timeout ?? 30_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return { stdout: String(res.stdout), stderr: String(res.stderr) };
};

const SAFE_SESSION_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export async function sendSessionReply(opts: {
  tool: ToolKind;
  sessionId: string;
  repoPath: string;
  text: string;
  mode?: 'reply' | 'spawn_followup';
  execFn?: ExecFn;
  fetchFn?: typeof fetch;
}): Promise<{
  ok: boolean;
  mode: 'resumed' | 'deeplink_copy' | 'spawned';
  deepLink?: string;
  output?: string;
  error?: string;
}> {
  if (!SAFE_SESSION_ID.test(opts.sessionId)) {
    return {
      ok: false,
      mode: opts.tool === 'claude' ? 'resumed' : 'deeplink_copy',
      error: 'Invalid session ID format',
    };
  }

  const text = opts.text.trim();
  if (!text) {
    return {
      ok: false,
      mode: opts.tool === 'claude' ? 'resumed' : 'deeplink_copy',
      error: 'Reply text cannot be empty',
    };
  }

  if (opts.tool === 'claude') {
    const execFn = opts.execFn ?? defaultExec;
    try {
      const res = await execFn('claude', ['--resume', opts.sessionId, '-p', '--', text], {
        cwd: opts.repoPath,
      });
      return {
        ok: true,
        mode: 'resumed',
        output: res.stdout.trim(),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        mode: 'resumed',
        error: `Failed to resume Claude session: ${msg}`,
      };
    }
  }

  // Antigravity: ConversationService has no SendMessage on existing chats (D11)
  const deepLink = `conversation://${opts.sessionId}`;
  if (opts.mode === 'spawn_followup') {
    const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS;
    const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN;
    if (!lsAddress) {
      return {
        ok: false,
        mode: 'deeplink_copy',
        deepLink,
        error: 'ANTIGRAVITY_LS_ADDRESS is not set; use copy + deep-link instead.',
      };
    }
    let endpointUrl: URL;
    try {
      endpointUrl = new URL(`http://${lsAddress}/product.v1.ConversationService/CreateConversation`);
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpointUrl.hostname)) {
        return {
          ok: false,
          mode: 'deeplink_copy',
          deepLink,
          error: 'Refusing non-loopback ANTIGRAVITY_LS_ADDRESS.',
        };
      }
    } catch {
      return {
        ok: false,
        mode: 'deeplink_copy',
        deepLink,
        error: 'Invalid ANTIGRAVITY_LS_ADDRESS.',
      };
    }
    const fetchFn = opts.fetchFn ?? fetch;
    try {
      const res = await fetchFn(endpointUrl.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          ...(csrfToken ? { 'x-antigravity-csrf-token': csrfToken } : {}),
        },
        body: JSON.stringify({
          initialPrompt: `Follow-up on conversation ${opts.sessionId} in ${opts.repoPath}:\n\n${text}`,
        }),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) {
        return {
          ok: false,
          mode: 'deeplink_copy',
          deepLink,
          error: `ConversationService returned HTTP ${res.status}`,
        };
      }
      const data = (await res.json()) as { id?: string; conversationId?: string };
      const newId = data.id ?? data.conversationId;
      return {
        ok: true,
        mode: 'spawned',
        deepLink: newId ? `conversation://${newId}` : deepLink,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        mode: 'deeplink_copy',
        deepLink,
        error: `Spawn follow-up failed: ${msg}`,
      };
    }
  }

  return {
    ok: true,
    mode: 'deeplink_copy',
    deepLink,
  };
}
