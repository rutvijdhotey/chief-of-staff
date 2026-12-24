import type { NeedsMeKind, ProjectSnapshot, ToolKind, WorkstreamLane } from '../src/types.js';

export interface CockpitUiState {
  projects: string[];
  selectedItemId: string | null;
  cmdFilter: string;
  mergeConfirmId: string | null;
  harnessFilter?: 'all' | 'claude' | 'agy';
  featureFilter?: string;
}

export function escapeHtml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeHref(url: string): string {
  if (/^https?:\/\//i.test(url) || /^conversation:\/\//i.test(url)) {
    return escapeHtml(url);
  }
  return '#';
}

function toolBadge(tool: ToolKind): string {
  return tool === 'claude'
    ? '<span class="badge badge-claude">Claude Code</span>'
    : '<span class="badge badge-agy">Antigravity</span>';
}

function kindBadge(kind: NeedsMeKind): string {
  const map: Record<NeedsMeKind, string> = {
    Decision: 'badge-purple',
    'Plan Approval': 'badge-neutral',
    'Thrash Escalation': 'badge-red',
    Permission: 'badge-amber',
    Restored: 'badge-amber',
  };
  return `<span class="badge ${map[kind] ?? 'badge-neutral'}">${escapeHtml(kind)}</span>`;
}

export function renderCockpitHtml(
  snap: ProjectSnapshot,
  ui: CockpitUiState,
): string {
  const q = ui.cmdFilter.trim().toLowerCase();
  const harness = ui.harnessFilter ?? 'all';
  const feature = ui.featureFilter?.trim().toLowerCase() ?? '';
  const matchesFeature = (text: string): boolean => !feature || text.toLowerCase().includes(feature);

  const filteredNm = snap.needsMe.filter(
    (nm) =>
      (harness === 'all' || nm.tool === harness) &&
      (!feature ||
        matchesFeature(nm.title) ||
        matchesFeature(nm.sessionSummary ?? '') ||
        matchesFeature(nm.ticket)) &&
      (!q ||
        nm.title.toLowerCase().includes(q) ||
        (nm.sessionSummary ?? '').toLowerCase().includes(q) ||
        nm.ticket.toLowerCase().includes(q) ||
        nm.kind.toLowerCase().includes(q)),
  );
  const filteredPr = snap.prsOpen.filter(
    (pr) =>
      !q ||
      pr.title.toLowerCase().includes(q) ||
      String(pr.num).includes(q) ||
      pr.branch.toLowerCase().includes(q),
  );
  const filteredAgents = snap.agents.filter(
    (ag) =>
      (harness === 'all' || ag.tool === harness) &&
      (!feature ||
        matchesFeature(ag.summary) ||
        matchesFeature(ag.ticket) ||
        matchesFeature(ag.file)),
  );
  const matchesLane = (lane: WorkstreamLane): boolean =>
      (harness === 'all' || lane.tool === harness) &&
      (!feature ||
        matchesFeature(lane.name) ||
        matchesFeature(lane.branch ?? '') ||
        matchesFeature(lane.tip.summary) ||
        matchesFeature(lane.tip.ticket) ||
        matchesFeature(lane.tip.file)) &&
      (!q ||
        lane.name.toLowerCase().includes(q) ||
        (lane.branch ?? '').toLowerCase().includes(q) ||
        lane.tip.summary.toLowerCase().includes(q) ||
        lane.activity.toLowerCase().includes(q));
  const filteredLanes = (snap.lanes ?? []).filter(matchesLane);
  const filteredStandalone = (snap.standaloneAgents ?? []).filter(
    (ag) =>
      (harness === 'all' || ag.tool === harness) &&
      (!feature ||
        matchesFeature(ag.summary) ||
        matchesFeature(ag.ticket) ||
        matchesFeature(ag.file)),
  );
  const filteredAlerts = feature
    ? snap.alerts.filter((a) => matchesFeature(`${a.title} ${a.detail} ${a.id}`))
    : snap.alerts;

  const selected =
    filteredNm.find((x) => x.id === ui.selectedItemId) ??
    filteredNm[0] ??
    null;

  const projectOptions = (ui.projects.length ? ui.projects : [snap.repoPath])
    .map((p) => {
      const label = p.split('/').filter(Boolean).pop() ?? p;
      const sel = p === snap.repoPath ? 'selected' : '';
      return `<option value="${escapeHtml(p)}" ${sel}>${escapeHtml(label)}</option>`;
    })
    .join('');

  const sortedAllPhases = [
    ...snap.progress.phases.filter((ph) => ph.pct < 100),
    ...snap.progress.phases.filter((ph) => ph.pct >= 100),
  ];
  const uniquePhaseNames = Array.from(
    new Set(sortedAllPhases.map((ph) => ph.name).filter(Boolean)),
  );
  const featureOptions = [
    `<option value="" ${!ui.featureFilter ? 'selected' : ''}>All features</option>`,
    ...uniquePhaseNames.map(
      (name) =>
        `<option value="${escapeHtml(name)}" ${ui.featureFilter === name ? 'selected' : ''}>${escapeHtml(name)}</option>`,
    ),
  ].join('');

  const planStateBadge = (state?: string): string => {
    if (!state) return '';
    const safe = escapeHtml(state);
    if (state === 'done') return `<span class="badge badge-green mono plan-state">${safe}</span>`;
    if (/[1-9]\d*\s+blocked/.test(state)) return `<span class="badge badge-amber mono plan-state">${safe}</span>`;
    if (state.startsWith('next:') || state.includes('in progress')) {
      return `<span class="badge badge-neutral mono plan-state" style="color:var(--accent);">${safe}</span>`;
    }
    return `<span class="badge badge-neutral mono plan-state">${safe}</span>`;
  };

  const ticketGlyph = (state: string | null): { glyph: string; cls: string } => {
    switch (state) {
      case 'done':
        return { glyph: '✓', cls: 't-done' };
      case 'in progress':
      case 'in review':
        return { glyph: '◐', cls: 't-active' };
      case 'blocked':
        return { glyph: '✗', cls: 't-blocked' };
      default:
        return { glyph: '○', cls: 't-todo' };
    }
  };

  const orderedPhases = [
    ...snap.progress.phases.filter((ph) => ph.pct < 100),
    ...snap.progress.phases.filter((ph) => ph.pct >= 100),
  ].filter((ph) => !feature || matchesFeature(ph.name) || matchesFeature(ph.folder ?? ''));

  const renderPhaseCard = (ph: ProjectSnapshot['progress']['phases'][number]): string => {
    const barHtml = `
      <div class="progress-track">
        <div class="progress-fill ${ph.pct === 100 ? 'green' : /[1-9]\d*\s+blocked/.test(ph.state ?? '') ? 'amber' : ''}" style="width:${ph.pct}%"></div>
      </div>`;
    const branchBadge = ph.sourceBranch
      ? `<div class="dim mono" style="font-size:10px;margin-top:2px;">↳ ${escapeHtml(ph.sourceBranch)}</div>`
      : '';
    if (ph.tickets && ph.tickets.length > 0) {
      const planKey = escapeHtml(ph.folder ?? ph.name);
      const rows = ph.tickets
        .map((t) => {
          const { glyph, cls } = ticketGlyph(t.state);
          const num = String(t.num).padStart(2, '0');
          const readyPill = t.ready
            ? '<span class="ticket-ready mono">ready</span>'
            : '';
          const refHtml = t.ref
            ? `<span class="dim mono" style="font-size:10px;"> (${escapeHtml(t.ref)})</span>`
            : '';
          return `
            <div class="ticket-row">
              <span class="ticket-glyph ${cls} mono">${glyph}</span>
              <span class="mono dim" style="font-size:10.5px;">${num}</span>
              <span class="ticket-title">${escapeHtml(t.title)}${refHtml}</span>
              ${readyPill}
            </div>`;
        })
        .join('');
      return `
        <details class="plan-details" data-plan-key="${planKey}">
          <summary class="plan-summary">
            <div class="plan-head">
              <span class="plan-name ${ph.current ? '' : 'muted'}">${escapeHtml(ph.name)}</span>
              <span class="plan-meta">
                ${planStateBadge(ph.state)}
                <span class="mono dim">${ph.done}/${ph.total}</span>
              </span>
            </div>
            ${barHtml}
            ${branchBadge}
          </summary>
          <div class="plan-tickets">${rows}</div>
        </details>`;
    }
    return `
    <div style="margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:3px;">
        <span class="${ph.current ? '' : 'muted'}">${escapeHtml(ph.name)}</span>
        <span class="mono dim">${ph.pct}%</span>
      </div>
      ${barHtml}
      ${branchBadge}
    </div>`;
  };

  const summaryHtml = `
    <div class="dual-progress">
      <div style="margin-bottom:8px;">
        <div style="display:flex;justify-content:space-between;font-size:11.5px;margin-bottom:3px;">
          <span>${snap.progress.workflowProgress ? 'Main roadmap' : 'Overall'}</span>
          <span class="mono dim">${snap.progress.overallPct}% (${snap.progress.ticketsDone}/${snap.progress.ticketsTotal})</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill ${snap.progress.overallPct === 100 ? 'green' : ''}" style="width:${snap.progress.overallPct}%"></div>
        </div>
      </div>
    </div>`;

  const phasesHtml = orderedPhases.length
    ? orderedPhases.map(renderPhaseCard).join('')
    : '<div class="dim" style="font-size:11.5px;">No tracked phases yet</div>';

  const workflowHtml = (() => {
    const wf = snap.progress.workflowProgress;
    if (!wf) return '';
    const orderedWf = [
      ...wf.phases.filter((ph) => ph.pct < 100),
      ...wf.phases.filter((ph) => ph.pct >= 100),
    ].filter((ph) => !feature || matchesFeature(ph.name) || matchesFeature(ph.folder ?? ''));
    const wfBadges: string[] = [];
    if (wf.blockedPlans > 0) {
      wfBadges.push(`<span class="badge badge-amber mono plan-state">${wf.blockedPlans} blocked</span>`);
    }
    if (wf.activePlans > 0) {
      wfBadges.push(`<span class="badge badge-neutral mono plan-state" style="color:var(--accent);">${wf.activePlans} active</span>`);
    }
    const wfCards = orderedWf.length
      ? orderedWf.map(renderPhaseCard).join('')
      : '<div class="dim" style="font-size:11px;">No matching workflow plans</div>';
    return `
      <details class="plan-details workflow-details" data-plan-key="__workflow__" style="margin-top:8px;border-top:1px solid var(--border);padding-top:6px;">
        <summary class="plan-summary">
          <div class="plan-head">
            <span class="plan-name muted">Workflow &amp; Side Plans</span>
            <span class="plan-meta">
              ${wfBadges.join('')}
              <span class="mono dim">${wf.ticketsDone}/${wf.ticketsTotal}</span>
            </span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${wf.overallPct === 100 ? 'green' : wf.blockedPlans > 0 ? 'amber' : ''}" style="width:${wf.overallPct}%"></div>
          </div>
        </summary>
        <div class="workflow-phases" style="padding-left:6px;margin-top:6px;">${wfCards}</div>
      </details>`;
  })();

  const burnSummaryHtml = `
    <div class="mono" style="font-size:12px;margin-bottom:4px;">24h ${escapeHtml(snap.telemetry.spend24h)} · ${escapeHtml(snap.telemetry.costPerPr)}/PR</div>
    <div class="mono dim" style="font-size:11px;">${snap.telemetry.efficiencyPct}% eff · ${snap.telemetry.reworkPct}% rework</div>`;

  const shippedHtml = snap.prsMerged.length
    ? snap.prsMerged
        .map(
          (pr) => `
          <div style="font-size:11.5px;padding:4px 0;border-bottom:1px solid #1b202b;">
            <span class="mono dim">#${pr.num}</span> ${escapeHtml(pr.title)} <span class="dim">· ${escapeHtml(pr.mergedAt)}</span>
          </div>`,
        )
        .join('')
    : '<div class="dim" style="font-size:11.5px;">No PRs merged in last 24h</div>';

  const alertsHtml = filteredAlerts
    .map((a) => {
      const fp = a.fingerprint ?? `${a.id}:${a.detail}`;
      return `
      <div class="alert-strip ${a.severity === 'red' ? 'red' : ''}">
        <span class="mono" style="font-size:11.5px;">[${escapeHtml(a.kind.toUpperCase())}] ${escapeHtml(a.title)} — ${escapeHtml(a.detail)}</span>
        <button class="btn btn-xs" data-dismiss-alert="${escapeHtml(a.id)}" data-alert-fp="${escapeHtml(fp)}">Dismiss</button>
      </div>`;
    })
    .join('');

  const needsMeRows = filteredNm.length
    ? filteredNm
        .map(
          (nm) => `
          <tr class="clickable ${selected && nm.id === selected.id ? 'selected' : ''}" data-select-nm="${escapeHtml(nm.id)}">
            <td>${kindBadge(nm.kind)}</td>
            <td>${toolBadge(nm.tool)}</td>
            <td class="mono">${escapeHtml(nm.ticket)}</td>
            <td>
              <strong>${escapeHtml(nm.title)}</strong>
              ${nm.sessionSummary ? `<div class="dim" style="font-size:11px;margin-top:2px;">${escapeHtml(nm.sessionSummary)}</div>` : ''}
            </td>
            <td class="dim">${escapeHtml(nm.age)}</td>
            <td><button class="btn btn-xs" data-dismiss="${escapeHtml(nm.id)}">Dismiss</button></td>
          </tr>`,
        )
        .join('')
    : '<tr><td colspan="6" style="color:var(--green);padding:10px;">✓ Inbox clear</td></tr>';

  const auditTrayHtml = `
    <details class="audit-tray">
      <summary>
        <span>Auto-resolved (${snap.autoResolved.length}) — suppressed via cross-chat memory &amp; merged PRs</span>
        <span class="dim">Click to inspect / restore</span>
      </summary>
      ${
        snap.autoResolved.length
          ? snap.autoResolved
              .map(
                (ar) => `
                <div class="audit-row">
                  <div>
                    ${toolBadge(ar.tool)} <span class="mono dim">${escapeHtml(ar.ticket)}</span>
                    <strong>${escapeHtml(ar.title)}</strong>
                    <div class="dim">${escapeHtml(ar.reason)}</div>
                  </div>
                  <button class="btn btn-xs" data-restore="${escapeHtml(ar.id)}">Restore</button>
                </div>`,
              )
              .join('')
          : '<div class="dim" style="margin-top:6px;font-size:11.5px;">Nothing auto-resolved yet.</div>'
      }
    </details>`;

  const openPrRows = filteredPr.length
    ? filteredPr
        .map(
          (pr) => `
          <tr>
            <td class="mono" style="white-space:nowrap;">#${pr.num}</td>
            <td>
              <strong>${escapeHtml(pr.title)}</strong>
              <div class="dim" style="font-size:11px;">${escapeHtml(pr.diff)} · ${escapeHtml(pr.summary)}</div>
            </td>
            <td>
              <span class="badge ${pr.ci === 'pass' ? 'badge-green' : pr.ci === 'fail' ? 'badge-red' : 'badge-amber'}">
                ${pr.ci === 'pass' ? 'PASS' : pr.ci === 'fail' ? 'FAIL' : 'PEND'}
              </span>
            </td>
            <td style="white-space:nowrap;">
              <button class="btn btn-xs ${pr.ci === 'pass' ? 'btn-green' : 'btn-amber'}" data-merge-pr="${pr.num}" data-merge-ci="${pr.ci}" data-merge-id="${escapeHtml(pr.id)}">
                ${ui.mergeConfirmId === pr.id ? 'Sure?' : 'Merge'}
              </button>
              <a class="btn btn-xs" href="${safeHref(pr.url)}" target="_blank" rel="noopener noreferrer">GitHub ↗</a>
            </td>
          </tr>`,
        )
        .join('')
    : `<tr><td colspan="4" class="dim">${snap.ghAvailable ? 'No open PRs' : 'gh CLI unavailable (degraded mode)'}</td></tr>`;

function formatTokenShort(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
  return String(n);
}

function agentContextCell(ag: ProjectSnapshot['agents'][number]): {
  cls: string;
  text: string;
  tooltip: string;
} {
  if (ag.contextTokens === undefined || ag.contextPct === undefined) {
    return { cls: 'dim', text: '—', tooltip: 'Context window usage unavailable' };
  }
  const pct = ag.contextPct;
  const cls = pct >= 85 ? 'ctx-red' : pct >= 70 ? 'ctx-amber' : '';
  const text = `${formatTokenShort(ag.contextTokens)} · ${pct}%`;
  const winStr = ag.contextLabel ?? `${formatTokenShort(ag.contextTokens)}`;
  const modelPart = ag.primaryModel ? ` (${ag.primaryModel})` : '';
  return {
    cls,
    text,
    tooltip: `Context: ${winStr} tokens (${pct}%)${modelPart}`,
  };
}

function limitBadgeClass(usedPct?: number): string {
  if (usedPct === undefined) return 'badge-neutral';
  if (usedPct >= 90) return 'badge-red';
  if (usedPct >= 75) return 'badge-amber';
  return 'badge-neutral';
}

function renderCapacityPills(cap: ProjectSnapshot['capacity']): string {
  if (!cap) return '';
  const pills: string[] = [];
  const cl = cap.claude;
  if (cl.session5h.stale) {
    pills.push(
      `<span class="badge badge-neutral mono" title="Claude 5h session limit is resetting">5h resetting</span>`,
    );
  } else if (cl.session5h.usedPct !== undefined) {
    const resetPart = cl.session5h.resetLabel ? ` (${escapeHtml(cl.session5h.resetLabel)})` : '';
    const leftNote = cl.session5h.remainingPct !== undefined ? `${cl.session5h.remainingPct}% left` : '';
    pills.push(
      `<span class="badge ${limitBadgeClass(cl.session5h.usedPct)} mono" title="Claude 5h session limit (${escapeHtml(leftNote)})">5h ${cl.session5h.usedPct}%${resetPart}</span>`,
    );
  }
  if (cl.weekly7d.stale) {
    pills.push(
      `<span class="badge badge-neutral mono" title="Claude 7d weekly limit is resetting">7d resetting</span>`,
    );
  } else if (cl.weekly7d.usedPct !== undefined) {
    const resetPart = cl.weekly7d.resetLabel ? ` · resets ${escapeHtml(cl.weekly7d.resetLabel)}` : '';
    const leftNote = cl.weekly7d.remainingPct !== undefined ? `${cl.weekly7d.remainingPct}% left` : '';
    pills.push(
      `<span class="badge ${limitBadgeClass(cl.weekly7d.usedPct)} mono" title="Claude 7d weekly limit (${escapeHtml(leftNote)}${resetPart})">7d ${cl.weekly7d.usedPct}%</span>`,
    );
  }
  if (pills.length === 0) {
    const total5h = cap.claude.session5h.tokens + cap.agy.session5h.tokens;
    const total7d = cap.claude.weekly7d.tokens + cap.agy.weekly7d.tokens;
    if (total5h > 0 || total7d > 0) {
      pills.push(
        `<span class="badge badge-neutral mono" title="Local 5h / 7d rolling tokens across projects (run cos init for exact Claude limits)">5h ${formatTokenShort(total5h)} · 7d ${formatTokenShort(total7d)}</span>`,
      );
    }
  }
  return pills.join('');
}

function renderCapacityCard(cap: ProjectSnapshot['capacity']): string {
  if (!cap) return '';
  const renderBarRow = (
    name: string,
    win: NonNullable<ProjectSnapshot['capacity']>['claude']['session5h'],
  ): string => {
    if (win.usedPct !== undefined) {
      const fillCls = win.usedPct >= 90 ? 'red' : win.usedPct >= 75 ? 'amber' : '';
      const leftText = win.remainingPct !== undefined ? `${win.remainingPct}% left` : '';
      const resetText = win.resetLabel ? ` · ${escapeHtml(win.resetLabel)}` : '';
      return `
        <div class="cap-row">
          <div class="cap-head">
            <span>${escapeHtml(name)}</span>
            <span class="mono dim">${win.usedPct}% · ${escapeHtml(leftText)}${resetText}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${fillCls}" style="width:${win.usedPct}%"></div>
          </div>
        </div>`;
    }
    return `
      <div class="cap-row">
        <div class="cap-head">
          <span>${escapeHtml(name)}</span>
          <span class="mono dim">${escapeHtml(win.label)}</span>
        </div>
      </div>`;
  };

  const claudeHint =
    cap.claude.source === 'rollup'
      ? '<div class="dim" style="font-size:10px;margin-top:2px;">Run <code>cos init</code> for exact Claude % &amp; reset timers</div>'
      : '';

  return `
    <div>
      <div class="section-title" style="margin-bottom:6px;">Capacity &amp; Limits</div>
      <div class="cap-group">
        <div class="cap-harness">Claude Code</div>
        ${renderBarRow('Session 5h', cap.claude.session5h)}
        ${renderBarRow('Weekly 7d', cap.claude.weekly7d)}
        ${claudeHint}
      </div>
      <div class="cap-group" style="margin-top:8px;">
        <div class="cap-harness">Antigravity</div>
        ${renderBarRow('Session 5h', cap.agy.session5h)}
        ${renderBarRow('Weekly 7d', cap.agy.weekly7d)}
      </div>
    </div>`;
}

function agentCostTooltip(ag: ProjectSnapshot['agents'][number]): string {
  const modelPart = ag.primaryModel ? ag.primaryModel : `${ag.tool} fallback`;
  const estNote = ag.costEstimated ? ' · estimated rate' : '';
  const tb = ag.tokenBreakdown;
  if (!tb || tb.totalTokens <= 0) {
    return `API-equiv (${modelPart}${estNote})`;
  }
  const parts = [
    `${formatTokenShort(tb.inputTokens)} in`,
    `${formatTokenShort(tb.outputTokens)} out`,
    `${formatTokenShort(tb.cacheReadTokens)} cache read`,
  ];
  if (tb.cacheWriteTokens > 0) {
    parts.push(`${formatTokenShort(tb.cacheWriteTokens)} cache write`);
  }
  return `API-equiv (${modelPart}${estNote}): ${parts.join(' · ')}`;
}

  const activeAgentCount = filteredAgents.filter((ag) => ag.active).length;
  const agentRows = filteredAgents.length
    ? filteredAgents
        .map((ag) => {
          const ctx = agentContextCell(ag);
          return `
          <tr${ag.active ? '' : ' style="opacity:0.55;"'}>
            <td>${toolBadge(ag.tool)}</td>
            <td>
              <span class="mono">${escapeHtml(ag.ticket)}</span> ${escapeHtml(ag.summary)}
              ${ag.deepLink ? `<a class="btn btn-xs" style="margin-left:6px;" href="${safeHref(ag.deepLink)}">Chat ↗</a>` : ''}
              <div class="dim mono" style="font-size:10.5px;">${escapeHtml(ag.file)} ${ag.collision ? '<span style="color:var(--red);">⚠</span>' : ''}</div>
            </td>
            <td class="mono ctx-cell ${ctx.cls}" style="white-space:nowrap;text-align:right;" title="${escapeHtml(ctx.tooltip)}">${escapeHtml(ctx.text)}</td>
            <td class="mono" style="white-space:nowrap;text-align:right;" title="${escapeHtml(agentCostTooltip(ag))}">${escapeHtml(ag.costLabel ?? '—')}</td>
            <td style="width:110px;">
              ${
                ag.active
                  ? `<div class="progress-track"><div class="progress-fill ${ag.workType === 'Blocked' ? 'amber' : 'green'}" style="width:${ag.progressPct}%"></div></div>
              <div class="mono dim" style="font-size:10.5px;margin-top:2px;">${escapeHtml(ag.workType)} · ${ag.progressPct}%</div>`
                  : `<div class="mono dim" style="font-size:10.5px;">Done</div>`
              }
            </td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="5" class="dim">No active agent sessions detected</td></tr>';

  const lanesLiveCount = filteredLanes.filter((l) => l.status === 'live').length;
  const closedLanesHtml = (
    [
      ['DONE 24H', snap.finishedLanes],
      ['PARKED', snap.parkedLanes],
    ] as const
  )
    .map(([label, all]) => {
      const closed = (all ?? []).filter(matchesLane);
      if (closed.length === 0) return '';
      const chips = closed
        .slice(0, 6)
        .map(
          (l) =>
            `<span class="standalone-chip" title="${escapeHtml(l.tip.summary)}">${escapeHtml(l.name)} <span class="dim">${escapeHtml(l.reason ?? '')}</span></span>`,
        )
        .join('');
      const extra = closed.length > 6 ? `<span class="dim">+${closed.length - 6}</span>` : '';
      return `<div class="standalone-strip"><span class="mono dim" style="font-size:10.5px;">${label} (${closed.length}):</span>${chips}${extra}</div>`;
    })
    .join('');

  const lanesSectionHtml =
    filteredLanes.length > 0
      ? `
        <div>
          <div class="section-head">
            <div class="section-title">Parallel Lanes (${filteredLanes.length} workstream${filteredLanes.length === 1 ? '' : 's'} · ${lanesLiveCount} live)</div>
            <span class="dim" style="font-size:11px;">Nested handoffs collapsed to active tip</span>
          </div>
          <div class="road-grid" style="--lane-cols:${Math.min(4, filteredLanes.length)};">
            ${filteredLanes
              .slice(0, 8)
              .map((lane, idx) => {
                const ctx = agentContextCell(lane.tip);
                const statusCls =
                  lane.status === 'live'
                    ? 'active-lane'
                    : lane.status === 'waiting'
                      ? 'waiting-lane'
                      : '';
                const badgeCls =
                  lane.status === 'live'
                    ? 'badge-green'
                    : lane.status === 'waiting'
                      ? 'badge-amber'
                      : 'badge-neutral';
                const dotCls =
                  lane.status === 'live'
                    ? 'pulse-green'
                    : lane.status === 'waiting'
                      ? 'pulse-amber'
                      : 'pulse-dim';
                const trailRows = lane.trail
                  .map((t, ti) => {
                    const isTip = ti === lane.trail.length - 1;
                    const cost = t.costLabel ? ` <span class="mono dim">${escapeHtml(t.costLabel)}</span>` : '';
                    return `<div class="lane-trail-row">${isTip ? '<strong style="color:var(--text);">● ' + escapeHtml(t.title) + '</strong>' : '✓ ' + escapeHtml(t.title)}${cost}</div>`;
                  })
                  .join('');
                const trailHtml =
                  lane.handoffCount > 1
                    ? `<details class="lane-trail"><summary>↳ ${lane.handoffCount} handoffs · ${escapeHtml(lane.age)}</summary><div class="lane-trail-list">${trailRows}</div></details>`
                    : `<span class="mono dim" style="font-size:10.5px;">↳ 1 chat · ${escapeHtml(lane.age)}</span>`;
                return `
                  <div class="road-lane ${statusCls}">
                    <div class="lane-head">
                      <span class="mono dim" style="font-size:10.5px;">LANE ${idx + 1}</span>
                      <span class="badge ${badgeCls}"><span class="pulse-dot ${dotCls}"></span>${escapeHtml(lane.statusLabel)}</span>
                    </div>
                    <div class="lane-branch-row">
                      ${toolBadge(lane.tool)}
                      <span class="lane-branch mono" title="${escapeHtml(lane.branch ?? lane.name)}">${escapeHtml(lane.branch ?? lane.name)}</span>
                    </div>
                    <div class="lane-title">
                      ${escapeHtml(lane.tip.summary)}
                      ${lane.tip.deepLink ? `<a class="btn btn-xs" style="margin-left:4px;" href="${safeHref(lane.tip.deepLink)}">Chat ↗</a>` : ''}
                    </div>
                    <div class="lane-activity">${escapeHtml(lane.reason ?? lane.activity)}</div>
                    <div class="dim mono" style="font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(lane.tip.file)}</div>
                    <div class="lane-meta">
                      ${trailHtml}
                      <span class="mono ${ctx.cls}" title="${escapeHtml(ctx.tooltip)}">${ctx.text !== '—' ? escapeHtml(ctx.text) + ' · ' : ''}${escapeHtml(lane.totalCostLabel)}</span>
                    </div>
                  </div>`;
              })
              .join('')}
          </div>
          ${
            filteredStandalone.length > 0
              ? `<div class="standalone-strip">
                  <span class="mono dim" style="font-size:10.5px;">STANDALONE (${filteredStandalone.length}):</span>
                  ${filteredStandalone
                    .slice(0, 6)
                    .map(
                      (ag) =>
                        `<span class="standalone-chip">${escapeHtml(ag.summary)} <span class="mono dim">${escapeHtml(ag.costLabel ?? '')}</span></span>`,
                    )
                    .join('')}
                </div>`
              : ''
          }
        </div>`
      : '';

  const selectedBrief = selected
    ? selected.sessionSummary ||
      (selected.tool === 'claude' ? 'Claude chat' : 'Antigravity chat')
    : '';

  const terminalHtml = selected
    ? `
      <div class="terminal-head">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <span class="dot dot-accent"></span>
          ${toolBadge(selected.tool)}
          <span class="mono">${escapeHtml(selectedBrief)}</span>
          <span class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">— ${escapeHtml(selected.title)}</span>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0;">
          ${selected.quickReplies
            .map(
              (qr) =>
                `<button class="chip" data-quick-reply="${escapeHtml(selected.id)}" data-reply-text="${escapeHtml(qr)}">↵ ${escapeHtml(qr)}</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="terminal-log">
        ${selected.logTail.map((l) => `<div>${escapeHtml(l)}</div>`).join('')}
      </div>
      <div class="terminal-input-row">
        <span class="mono" style="color:var(--accent);">cos:${escapeHtml(selected.ticket)}&gt;</span>
        <input id="termReplyInput" type="text" placeholder="${
          selected.tool === 'claude'
            ? 'Reply via claude --resume… (Enter)'
            : 'Type reply to copy + open Antigravity chat or spawn follow-up… (Enter)'
        }" data-reply-id="${escapeHtml(selected.id)}" />
        ${
          selected.tool === 'claude'
            ? `<button class="btn btn-primary btn-xs" id="termReplySend" data-reply-id="${escapeHtml(selected.id)}">Send</button>`
            : `<button class="btn btn-primary btn-xs" id="termReplySend" data-reply-id="${escapeHtml(selected.id)}">Copy &amp; Open</button>
               <button class="btn btn-xs" id="termSpawnFollowup" data-reply-id="${escapeHtml(selected.id)}">Spawn Follow-up</button>
               ${selected.deepLink ? `<a class="btn btn-xs" href="${safeHref(selected.deepLink)}">Chat ↗</a>` : ''}`
        }
      </div>`
    : `
      <div class="terminal-log" style="display:flex;align-items:center;justify-content:center;color:var(--green);">
        ✓ No blocked sessions in ${escapeHtml(snap.project)}. Press / to filter or switch projects above.
      </div>`;

  return `
  <div class="vc-shell${selected ? '' : ' term-empty'}">
    <header class="vc-top">
      <span class="vc-brand">cos://</span>
      <select class="project-select" id="projectSelect" aria-label="Active project">${projectOptions}</select>
      <span class="mono dim" style="font-size:11px;">${escapeHtml(snap.branch)}</span>
      <select class="project-select" id="harnessFilter" aria-label="Harness filter">
        <option value="all" ${harness === 'all' ? 'selected' : ''}>All harnesses</option>
        <option value="claude" ${harness === 'claude' ? 'selected' : ''}>Claude Code</option>
        <option value="agy" ${harness === 'agy' ? 'selected' : ''}>Antigravity</option>
      </select>
      <select class="project-select" id="featureFilter" aria-label="Feature filter">${featureOptions}</select>
      <input id="vcSearch" class="vc-search" type="text" value="${escapeHtml(ui.cmdFilter)}" placeholder="Filter Needs Me &amp; PRs… (press /)" />
      <div class="vc-pills">
        <span class="badge badge-agy mono">${snap.progress.workflowProgress ? 'Main' : 'Progress'} ${snap.progress.overallPct}% (${snap.progress.ticketsDone}/${snap.progress.ticketsTotal})</span>
        ${
          snap.progress.workflowProgress
            ? `<span class="badge badge-neutral mono">Workflow ${snap.progress.workflowProgress.ticketsDone}/${snap.progress.workflowProgress.ticketsTotal}</span>`
            : ''
        }
        <span class="badge ${snap.telemetry.reworkPct > 20 ? 'badge-amber' : 'badge-green'} mono">${snap.telemetry.reworkPct}% rework</span>
        <span class="mono" title="True 24h API-equiv spend across turns in the last 24h">24h ${escapeHtml(snap.telemetry.spend24h)}</span>
        ${renderCapacityPills(snap.capacity)}
      </div>
    </header>

    <div class="vc-body">
      <aside class="vc-rail">
        <div>
          <div class="section-title" style="margin-bottom:6px;">Progress</div>
          ${summaryHtml}
          ${phasesHtml}
          ${workflowHtml}
          <div class="dim" style="font-size:10.5px;margin-top:6px;">Source: ${escapeHtml(snap.progress.sourceOfTruth)}</div>
        </div>
        ${renderCapacityCard(snap.capacity)}
        <div>
          <div class="section-title" style="margin-bottom:6px;">Burn &amp; Rework</div>
          ${burnSummaryHtml}
        </div>
        <div>
          <div class="section-title" style="margin-bottom:6px;color:var(--green);">Shipped 24h (${snap.prsMerged.length})</div>
          ${shippedHtml}
        </div>
      </aside>

      <main class="vc-center">
        ${alertsHtml}
        <div>
          <div class="section-head">
            <div class="section-title">Needs Me (${filteredNm.length})</div>
            <div style="display:flex;align-items:center;gap:8px;">
              <button class="btn btn-xs" id="restoreAlertsBtn">Restore alerts</button>
              <span class="dim">j/k navigate · r reply · / filter</span>
            </div>
          </div>
          <table class="vc-table">
            <thead><tr><th>Type</th><th>Tool</th><th>Ticket</th><th>Question / Escalation</th><th>Age</th><th>Action</th></tr></thead>
            <tbody>${needsMeRows}</tbody>
          </table>
          ${auditTrayHtml}
        </div>

        ${lanesSectionHtml}
        ${closedLanesHtml ? `<div>${closedLanesHtml}</div>` : ''}

        ${
          filteredLanes.length > 0
            ? `<div>
                <div class="section-title" style="margin-bottom:6px;">Open PRs (24h)</div>
                <table class="vc-table">
                  <thead><tr><th>PR</th><th>Summary</th><th>CI</th><th></th></tr></thead>
                  <tbody>${openPrRows}</tbody>
                </table>
              </div>`
            : `<div class="vc-split">
                <div>
                  <div class="section-title" style="margin-bottom:6px;">Open PRs (24h)</div>
                  <table class="vc-table">
                    <thead><tr><th>PR</th><th>Summary</th><th>CI</th><th></th></tr></thead>
                    <tbody>${openPrRows}</tbody>
                  </table>
                </div>
                <div>
                  <div class="section-title" style="margin-bottom:6px;">Active Agents (${activeAgentCount})</div>
                  <table class="vc-table">
                    <thead><tr><th>Agent</th><th>Task</th><th style="text-align:right;">Ctx</th><th style="text-align:right;">Cost</th><th>Progress</th></tr></thead>
                    <tbody>${agentRows}</tbody>
                  </table>
                </div>
              </div>`
        }
      </main>
    </div>

    <footer class="vc-bottom-term">${terminalHtml}</footer>
  </div>`;
}
