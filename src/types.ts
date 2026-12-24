export type ToolKind = 'claude' | 'agy';

export type NeedsMeKind =
  | 'Decision'
  | 'Plan Approval'
  | 'Thrash Escalation'
  | 'Permission'
  | 'Restored';

export type WorkType =
  | 'Planning'
  | 'Coding'
  | 'Testing'
  | 'Reviewing'
  | 'Blocked';

export type CiStatus = 'pass' | 'fail' | 'pending';

export interface NeedsMeItem {
  id: string;
  kind: NeedsMeKind;
  tool: ToolKind;
  sessionId: string;
  sessionName: string;
  sessionSummary?: string;
  ticket: string;
  title: string;
  age: string;
  updatedAt: string;
  quickReplies: string[];
  logTail: string[];
  deepLink?: string;
}

export interface AutoResolvedItem {
  id: string;
  kind: NeedsMeKind;
  tool: ToolKind;
  sessionId: string;
  sessionName: string;
  sessionSummary?: string;
  ticket: string;
  title: string;
  reason: string;
  age: string;
  updatedAt: string;
}

export interface PrItem {
  id: string;
  num: number;
  title: string;
  branch: string;
  diff: string;
  ci: CiStatus;
  ciText: string;
  summary: string;
  age: string;
  updatedAt?: string;
  url: string;
}

export interface MergedPrItem {
  id: string;
  num: number;
  title: string;
  branch?: string;
  mergedAt: string;
  mergedAtIso?: string;
  summary: string;
  url?: string;
  baseBranch?: string;
}

export interface TurnUsage {
  timestampMs?: number;
  model?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  rework?: boolean;
}

export interface SessionTokenBreakdown {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
}

export interface AgentTask {
  id: string;
  name: string;
  tool: ToolKind;
  ticket: string;
  summary: string;
  file: string;
  collision: boolean;
  active: boolean;
  workType: WorkType;
  progressPct: number;
  updatedAt: string;
  deepLink?: string;
  costUsd?: number;
  costLabel?: string;
  costEstimated?: boolean;
  primaryModel?: string;
  tokenBreakdown?: SessionTokenBreakdown;
  contextTokens?: number;
  contextWindow?: number;
  contextPct?: number;
  contextLabel?: string;
}

export interface LimitWindow {
  usedPct?: number;
  remainingPct?: number;
  resetsAt?: string;
  resetLabel?: string;
  tokens: number;
  usd: number;
  usdEstimated: boolean;
  label: string;
  stale?: boolean;
}

export interface HarnessCapacity {
  source: 'statusline' | 'local-budget' | 'rollup';
  session5h: LimitWindow;
  weekly7d: LimitWindow;
  updatedAt?: string;
}

export interface CapacityTelemetry {
  claude: HarnessCapacity;
  agy: HarnessCapacity;
}

export interface ThrashCallout {
  id: string;
  sessionId: string;
  sessionName: string;
  file: string;
  detail: string;
  reworkTokens: number;
  reworkUsd?: number;
  reworkCostLabel?: string;
}

export interface EfficiencyTelemetry {
  spend24h: string;
  spendEstimated?: boolean;
  tokens24h: string;
  claudeSpend: string;
  agySpend: string;
  costPerPr: string;
  costDelta: string;
  efficiencyPct: number;
  reworkPct: number;
  thrashCallouts: ThrashCallout[];
}

export interface AlertItem {
  id: string;
  kind: 'Collision' | 'Stale' | 'Drift' | 'Blocked';
  severity: 'red' | 'amber';
  title: string;
  detail: string;
  targetId?: string;
  fingerprint?: string;
}

export type TicketStatus = 'to do' | 'in progress' | 'in review' | 'blocked' | 'done';

export interface TicketItem {
  num: number;
  title: string;
  state: TicketStatus | null;
  ref?: string;
  blockers?: string;
  ready: boolean;
}

export interface PhaseProgress {
  name: string;
  pct: number;
  done: number;
  total: number;
  current?: boolean;
  folder?: string;
  state?: string;
  tickets?: TicketItem[];
  group?: 'main' | 'other';
  sourceBranch?: string;
}

export interface WorkflowProgress {
  overallPct: number;
  ticketsDone: number;
  ticketsTotal: number;
  activePlans: number;
  blockedPlans: number;
  phases: PhaseProgress[];
}

export interface ProjectProgress {
  overallPct: number;
  ticketsDone: number;
  ticketsTotal: number;
  workflowProgress?: WorkflowProgress;
  sourceOfTruth: string;
  paceEta?: string;
  phases: PhaseProgress[];
  alerts?: AlertItem[];
}

export interface ExecutiveMove {
  label: string;
  type: 'pr' | 'nm' | 'alert';
  id: string;
}

export interface HookEvent {
  id: string;
  event: 'PermissionRequest' | 'Notification' | 'Stop';
  tool: ToolKind;
  sessionId: string;
  repoPath?: string;
  message: string;
  timestamp: string;
  command?: string;
}

export interface GitWorktreeInfo {
  path: string;
  branch: string;
  isMain: boolean;
}

export interface RawSession {
  id: string;
  name: string;
  tool: ToolKind;
  active: boolean;
  editedFiles: string[];
  fileEditCounts?: Record<string, number>;
  fileLastEditedAt?: Record<string, number>;
  totalTokens: number;
  reworkTokens?: number;
  turns?: TurnUsage[];
  failedToolRuns: number;
  pendingQuestion?: string;
  recentUserAnswers?: string[];
  ticket?: string;
  summary?: string;
  customTitle?: string;
  branch?: string;
  worktreePath?: string;
  handoffGroupKey?: string;
  parentSessionId?: string;
  lastActivity?: string;
  workType?: WorkType;
  progressPct?: number;
  log: string[];
  parseWarnings: number;
  updatedAt: string;
  filePath?: string;
  deepLink?: string;
}

export interface BranchEvidence {
  merged: boolean;
  /** Tracked a remote branch that no longer exists. */
  remoteGone: boolean;
  tipMs?: number;
  unmergedCommits?: number;
}

/** `finished` = proven done in the last 24h; `parked` = quiet for 24h with its worktree still open. */
export type LaneStatus = 'live' | 'waiting' | 'idle' | 'finished' | 'parked';

export interface LaneTrailItem {
  id: string;
  title: string;
  updatedAt: string;
  age: string;
  active: boolean;
  costLabel?: string;
}

export interface WorkstreamLane {
  id: string;
  name: string;
  branch?: string;
  worktreePath?: string;
  tool: ToolKind;
  status: LaneStatus;
  statusLabel: string;
  /** Why a lane is finished, parked or possibly finished. */
  reason?: string;
  tip: AgentTask;
  activity: string;
  handoffCount: number;
  trail: LaneTrailItem[];
  totalCostUsd: number;
  totalCostLabel: string;
  updatedAt: string;
  age: string;
}

export interface ProjectSnapshot {
  project: string;
  repoPath: string;
  branch: string;
  generatedAt: string;
  ghAvailable: boolean;
  needsMe: NeedsMeItem[];
  autoResolved: AutoResolvedItem[];
  prsOpen: PrItem[];
  prsMerged: MergedPrItem[];
  agents: AgentTask[];
  lanes?: WorkstreamLane[];
  finishedLanes?: WorkstreamLane[];
  parkedLanes?: WorkstreamLane[];
  standaloneAgents?: AgentTask[];
  alerts: AlertItem[];
  moves: ExecutiveMove[];
  progress: ProjectProgress;
  telemetry: EfficiencyTelemetry;
  capacity?: CapacityTelemetry;
}
