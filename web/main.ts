import type { ProjectSnapshot } from '../src/types.js';
import { renderCockpitHtml, type CockpitUiState } from './render.js';
import { buildProjectUrl } from './url.js';

const tokenMeta = document.querySelector('meta[name="cos-token"]');
const token = tokenMeta?.getAttribute('content') ?? '';
tokenMeta?.remove();

let snapshot: ProjectSnapshot | null = null;
let eventSource: EventSource | null = null;
let toastTimer: number | undefined;

const ui: CockpitUiState = {
  projects: [],
  selectedItemId: null,
  cmdFilter: '',
  mergeConfirmId: null,
  harnessFilter: 'all',
  featureFilter: '',
};

function showToast(msg: string): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove('show'), 2800);
}

async function apiPost(path: string, body: Record<string, unknown>): Promise<Response> {
  return fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ ...body, repo: snapshot?.repoPath }),
  });
}

function render(): void {
  if (!snapshot) return;
  const app = document.getElementById('app');
  if (!app) return;

  // Preserve in-progress reply draft, focus, and audit tray open state across SSE refreshes
  const prevReply = document.getElementById('termReplyInput') as HTMLInputElement | null;
  const savedReplyValue = prevReply?.value ?? '';
  const replyWasFocused = document.activeElement === prevReply;
  const savedReplyPos = prevReply?.selectionStart ?? savedReplyValue.length;
  const auditWasOpen = Boolean(document.querySelector<HTMLDetailsElement>('details.audit-tray')?.open);
  const openPlans = new Set(
    Array.from(document.querySelectorAll<HTMLDetailsElement>('details.plan-details[open]'))
      .map((el) => el.dataset.planKey)
      .filter((k): k is string => Boolean(k)),
  );

  if (!snapshot.needsMe.some((x) => x.id === ui.selectedItemId)) {
    ui.selectedItemId = snapshot.needsMe[0]?.id ?? null;
  }
  app.innerHTML = renderCockpitHtml(snapshot, ui);

  if (auditWasOpen) {
    const tray = document.querySelector<HTMLDetailsElement>('details.audit-tray');
    if (tray) tray.open = true;
  }
  for (const el of document.querySelectorAll<HTMLDetailsElement>('details.plan-details')) {
    if (el.dataset.planKey && openPlans.has(el.dataset.planKey)) {
      el.open = true;
    }
  }
  const nextReply = document.getElementById('termReplyInput') as HTMLInputElement | null;
  if (nextReply && savedReplyValue) {
    nextReply.value = savedReplyValue;
    if (replyWasFocused) {
      nextReply.focus();
      nextReply.setSelectionRange(savedReplyPos, savedReplyPos);
    }
  }

  bindEvents();
}

async function handleReply(
  itemId: string,
  text: string,
  mode: 'reply' | 'spawn_followup' = 'reply',
): Promise<void> {
  if (!snapshot || !text.trim()) return;
  const item = snapshot.needsMe.find((x) => x.id === itemId);
  if (!item) return;

  if (item.tool === 'agy' && mode === 'reply') {
    try {
      await navigator.clipboard.writeText(text.trim());
    } catch {
      // Clipboard may be unavailable in non-focused tab
    }
  }

  const res = await apiPost(`/api/session/${encodeURIComponent(item.sessionId)}/reply`, {
    tool: item.tool,
    text: text.trim(),
    itemId: item.id,
    question: item.title,
    ticket: item.ticket,
    mode,
  });
  const data = (await res.json()) as { ok?: boolean; mode?: string; deepLink?: string; error?: string };
  if (data.ok) {
    if (data.mode === 'deeplink_copy') {
      showToast(`Copied reply for ${item.sessionName} — open ${data.deepLink ?? 'Antigravity'}`);
    } else if (data.mode === 'spawned') {
      showToast(`Spawned follow-up conversation (${data.deepLink ?? ''})`);
    } else {
      showToast(`Resumed ${item.sessionName}`);
    }
  } else {
    showToast(data.error ?? 'Reply failed');
  }
}

async function handleMerge(prNum: number, ci: string, prId: string): Promise<void> {
  if (ci === 'fail' && ui.mergeConfirmId !== prId) {
    ui.mergeConfirmId = prId;
    showToast(`CI is failing on PR #${prNum}. Click "Sure?" to confirm squash merge.`);
    render();
    return;
  }
  ui.mergeConfirmId = null;
  const res = await apiPost(`/api/pr/${prNum}/merge`, { force: ci === 'fail' });
  const data = (await res.json()) as { ok?: boolean; message?: string };
  showToast(data.message ?? (data.ok ? `Merged PR #${prNum}` : 'Merge failed'));
}

function bindEvents(): void {
  const sel = document.getElementById('projectSelect') as HTMLSelectElement | null;
  sel?.addEventListener('change', () => {
    ui.selectedItemId = null;
    ui.mergeConfirmId = null;
    ui.featureFilter = '';
    syncRepoUrl(sel.value);
    connectProject(sel.value);
  });

  const harnessSel = document.getElementById('harnessFilter') as HTMLSelectElement | null;
  harnessSel?.addEventListener('change', () => {
    const val = harnessSel.value;
    ui.harnessFilter = val === 'claude' || val === 'agy' ? val : 'all';
    render();
  });

  const featureSel = document.getElementById('featureFilter') as HTMLSelectElement | null;
  featureSel?.addEventListener('change', () => {
    ui.featureFilter = featureSel.value;
    render();
  });

  document.querySelectorAll<HTMLElement>('[data-dismiss-alert]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = el.getAttribute('data-dismiss-alert');
      const fingerprint = el.getAttribute('data-alert-fp');
      if (!id || !fingerprint) return;
      const res = await apiPost('/api/alerts/dismiss', { id, fingerprint });
      showToast(res.ok ? 'Dismissed alert' : 'Failed to dismiss alert');
    });
  });

  const restoreAlertsBtn = document.getElementById('restoreAlertsBtn');
  restoreAlertsBtn?.addEventListener('click', async () => {
    const res = await apiPost('/api/alerts/restore-all', {});
    showToast(res.ok ? 'Restored dismissed alerts' : 'Failed to restore alerts');
  });

  document.querySelectorAll<HTMLElement>('[data-select-nm]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if ((e.target as HTMLElement)?.closest('[data-dismiss]')) return;
      ui.selectedItemId = el.getAttribute('data-select-nm');
      render();
    });
  });

  document.querySelectorAll<HTMLElement>('[data-dismiss]').forEach((el) => {
    el.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = el.getAttribute('data-dismiss');
      if (!id) return;
      await apiPost(`/api/needs-me/${encodeURIComponent(id)}/dismiss`, {});
      showToast('Dismissed item');
    });
  });

  document.querySelectorAll<HTMLElement>('[data-restore]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = el.getAttribute('data-restore');
      if (!id) return;
      await apiPost(`/api/auto-resolved/${encodeURIComponent(id)}/restore`, {});
      showToast('Restored to Needs Me');
    });
  });

  document.querySelectorAll<HTMLElement>('[data-merge-pr]').forEach((el) => {
    el.addEventListener('click', () => {
      const num = Number(el.getAttribute('data-merge-pr'));
      const ci = el.getAttribute('data-merge-ci') ?? 'pending';
      const id = el.getAttribute('data-merge-id') ?? '';
      void handleMerge(num, ci, id);
    });
  });

  document.querySelectorAll<HTMLElement>('[data-quick-reply]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.getAttribute('data-quick-reply');
      const text = el.getAttribute('data-reply-text');
      if (id && text) void handleReply(id, text, 'reply');
    });
  });

  document.querySelectorAll<HTMLElement>('[data-move-type]').forEach((el) => {
    el.addEventListener('click', () => {
      const type = el.getAttribute('data-move-type');
      const id = el.getAttribute('data-move-id');
      if (type === 'nm' && id) {
        ui.selectedItemId = id;
        render();
        setTimeout(() => document.getElementById('termReplyInput')?.focus(), 20);
      } else if (type === 'pr' && id && snapshot) {
        const pr = snapshot.prsOpen.find((p) => p.id === id);
        if (pr) {
          const btn = document.querySelector<HTMLElement>(`[data-merge-id="${CSS.escape(pr.id)}"]`);
          btn?.scrollIntoView({ behavior: 'smooth', block: 'center' });
          btn?.focus();
          showToast(`Focused PR #${pr.num} — click Merge to squash-merge`);
        }
      }
    });
  });

  const replyInput = document.getElementById('termReplyInput') as HTMLInputElement | null;
  const replySend = document.getElementById('termReplySend');
  const spawnBtn = document.getElementById('termSpawnFollowup');

  if (replyInput && replySend) {
    const send = () => {
      const id = replyInput.getAttribute('data-reply-id');
      if (id && replyInput.value.trim()) {
        void handleReply(id, replyInput.value, 'reply');
        replyInput.value = '';
      }
    };
    replySend.addEventListener('click', send);
    replyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') send();
    });
  }

  if (replyInput && spawnBtn) {
    spawnBtn.addEventListener('click', () => {
      const id = replyInput.getAttribute('data-reply-id');
      const text = replyInput.value.trim() || 'Continue from previous context';
      if (id) void handleReply(id, text, 'spawn_followup');
    });
  }

  const search = document.getElementById('vcSearch') as HTMLInputElement | null;
  if (search) {
    search.addEventListener('input', () => {
      ui.cmdFilter = search.value;
      const pos = search.selectionStart ?? search.value.length;
      render();
      const s2 = document.getElementById('vcSearch') as HTMLInputElement | null;
      if (s2) {
        s2.focus();
        s2.setSelectionRange(pos, pos);
      }
    });
  }
}

function syncRepoUrl(repoPath?: string): void {
  if (!repoPath) return;
  const nextUrl = buildProjectUrl(window.location.href, repoPath);
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  if (nextUrl !== currentUrl) {
    window.history.replaceState(null, '', nextUrl);
  }
}

function connectProject(repoPath?: string): void {
  if (eventSource) {
    eventSource.close();
    eventSource = null;
  }
  const qs = repoPath ? `?repo=${encodeURIComponent(repoPath)}` : '';
  eventSource = new EventSource(`/api/events${qs}`);
  eventSource.addEventListener('snapshot', (ev) => {
    snapshot = JSON.parse((ev as MessageEvent).data) as ProjectSnapshot;
    render();
  });
}

document.addEventListener('keydown', (e) => {
  const tag = (document.activeElement?.tagName ?? '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

  if ((e.key === 'j' || e.key === 'k') && snapshot?.needsMe.length) {
    const list = snapshot.needsMe;
    const idx = list.findIndex((x) => x.id === ui.selectedItemId);
    const delta = e.key === 'j' ? 1 : -1;
    ui.selectedItemId = list[(idx + delta + list.length) % list.length].id;
    render();
  } else if (e.key === 'r') {
    const inp = document.getElementById('termReplyInput');
    if (inp) {
      e.preventDefault();
      inp.focus();
    }
  } else if (e.key === '/') {
    const s = document.getElementById('vcSearch');
    if (s) {
      e.preventDefault();
      s.focus();
    }
  }
});

async function boot(): Promise<void> {
  const authHeaders = { Authorization: `Bearer ${token}` };
  const projRes = await fetch('/api/projects', { headers: authHeaders });
  if (projRes.ok) {
    const data = (await projRes.json()) as { projects?: string[] };
    ui.projects = data.projects ?? [];
  }
  const requestedRepo = new URLSearchParams(window.location.search).get('repo');
  const initialRepo =
    requestedRepo && ui.projects.includes(requestedRepo) ? requestedRepo : ui.projects[0];
  syncRepoUrl(initialRepo);
  const snapRes = await fetch(
    initialRepo ? `/api/snapshot?repo=${encodeURIComponent(initialRepo)}` : '/api/snapshot',
    { headers: authHeaders },
  );
  if (snapRes.ok) {
    snapshot = (await snapRes.json()) as ProjectSnapshot;
    render();
  }
  connectProject(initialRepo);
}

void boot();
