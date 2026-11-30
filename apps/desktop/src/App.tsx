import type {
  AgentRecord,
  BackupManifest,
  BudgetPolicy,
  BudgetSummary,
  CollaborationSnapshot,
  DecisionRecord,
  DecisionRequest,
  EnvironmentSnapshot,
  EventEnvelope,
  ExecutionResult,
  HealthResponse,
  ProjectRecord,
  ProjectSnapshot,
  PluginCatalogItem,
  PluginInvokeRequest,
  PluginManifest,
  PluginPermission,
  RoleRecord,
  RoleBinding,
  TaskStatus,
  InterventionAction,
} from '@madh/contracts';
import {
  Activity,
  BadgeCheck,
  Blocks,
  Bot,
  Boxes,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Clock3,
  Cpu,
  Database,
  DatabaseBackup,
  FolderKanban,
  Gauge,
  GitBranch,
  HeartPulse,
  KeyRound,
  LayoutDashboard,
  MessagesSquare,
  Monitor,
  Moon,
  Power,
  Radio,
  Route,
  Scale,
  ScanSearch,
  Send,
  Server,
  ShieldCheck,
  Sun,
  Terminal,
  WalletCards,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { resolveAgentBrandIcon } from './agent-brand';
import { EnvironmentPanel } from './EnvironmentPanel';
import { CollaborationPanel } from './CollaborationPanel';
import { DecisionPanel } from './DecisionPanel';
import { EcosystemPanel } from './EcosystemPanel';
import { BackupPanel } from './BackupPanel';
import {
  BudgetPanel,
  type ResourceSnapshot,
} from './BudgetPanel';
import {
  TaskGraphPanel,
  type TaskCreateInput,
} from './TaskGraphPanel';
import { mergeEvent } from './event-state';
import { applyReviewEvidence } from './task-graph-state';
import { useUiSettings } from './i18n';

interface StatusResponse {
  service: 'madh-core';
  schemaVersion: '1.0';
  version: string;
  uptimeSeconds: number;
  eventCount: number;
  database: {
    journalMode: 'wal';
    sqliteVersion: string;
  };
}

interface EventPage {
  events: EventEnvelope[];
  latestId: number;
}

interface BudgetResponse {
  summary: BudgetSummary;
  resources: ResourceSnapshot;
  resourceHistoryCount?: number;
}

type StreamState = 'connecting' | 'live' | 'reconnecting' | 'error';

interface PlannedArea {
  name: string;
  description: string;
  stage: string;
  icon: LucideIcon;
}

const navigation: ReadonlyArray<{
  label: string;
  href: string;
  icon: LucideIcon;
}> = [
  { label: 'Overview', href: '#overview', icon: LayoutDashboard },
  { label: 'Agent registry', href: '#agents', icon: Bot },
  { label: 'Environment', href: '#environment', icon: Cpu },
  { label: 'Ecosystem Hub', href: '#ecosystem', icon: Blocks },
  { label: 'Task graph', href: '#tasks', icon: Workflow },
  { label: 'Decisions', href: '#decisions', icon: Scale },
  { label: 'Collaboration', href: '#collaboration', icon: MessagesSquare },
  { label: 'Budget & resources', href: '#budget', icon: Gauge },
  { label: 'Backups', href: '#backups', icon: DatabaseBackup },
  { label: 'Event stream', href: '#events', icon: Activity },
  { label: 'Roadmap', href: '#roadmap', icon: Route },
];

const plannedAreas: ReadonlyArray<PlannedArea> = [
  {
    name: 'Task graph',
    description: 'Dependencies, weights, acceptance gates, and recovery',
    stage: 'S4',
    icon: Workflow,
  },
  {
    name: 'Collaboration Center',
    description: 'Real Agent messages, handoffs, decisions, and intervention',
    stage: 'S5',
    icon: MessagesSquare,
  },
  {
    name: 'Deterministic budgets',
    description: 'Token, call, retry, concurrency, time, and cost enforcement',
    stage: 'S6',
    icon: WalletCards,
  },
  {
    name: 'Decision strategies',
    description: 'Explainable centralized, voting, predictive, and adaptive decisions',
    stage: 'S7',
    icon: Scale,
  },
  {
    name: 'Ecosystem Hub',
    description: 'Verified plugins, tools, permissions, updates, and rollback',
    stage: 'S8',
    icon: Blocks,
  },
  {
    name: 'Release hardening',
    description: 'Installer, signing, backup/restore, SBOM, and pressure testing',
    stage: 'S9',
    icon: ShieldCheck,
  },
];

const streamLabels: Record<StreamState, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  error: 'Service error',
};

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: { message?: string; code?: string };
    } | null;
    throw new Error(
      payload?.error?.message ??
        payload?.error?.code ??
        `request failed with status ${response.status}`,
    );
  }
  return (await response.json()) as T;
}

function relativeTime(timestamp: string): string {
  const seconds = Math.max(
    0,
    Math.floor((Date.now() - new Date(timestamp).getTime()) / 1_000),
  );
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  return `${Math.floor(seconds / 60)}m ago`;
}

function BrandMark() {
  return (
    <svg
      aria-hidden="true"
      className="brand-glyph"
      viewBox="0 0 40 40"
      fill="none"
    >
      <path
        d="M8 29V11.8L20 23.2 32 11.8V29"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="8" cy="31.4" r="2.2" fill="currentColor" />
      <circle cx="20" cy="25.6" r="2.2" fill="currentColor" />
      <circle cx="32" cy="31.4" r="2.2" fill="currentColor" />
    </svg>
  );
}

function AgentKindIcon({ kind }: { kind: AgentRecord['kind'] }) {
  const Icon =
    kind === 'desktop'
      ? Monitor
      : kind === 'mcp'
        ? Blocks
        : kind === 'api'
          ? Workflow
          : Terminal;

  return <Icon aria-hidden="true" />;
}

function EventTypeIcon({ eventType }: { eventType: string }) {
  const Icon =
    eventType === 'service.started'
      ? Power
      : eventType === 'diagnostic.ping'
        ? Send
        : eventType === 'agent.discovered'
          ? ScanSearch
          : Activity;

  return <Icon aria-hidden="true" />;
}

export function App() {
  const {
    locale,
    setLocale,
    theme,
    setTheme,
    t,
  } = useUiSettings();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [events, setEvents] = useState<EventEnvelope[]>([]);
  const [agents, setAgents] = useState<AgentRecord[]>([]);
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [roleBindings, setRoleBindings] = useState<RoleBinding[]>([]);
  const [roleName, setRoleName] = useState('');
  const [rolePermissions, setRolePermissions] = useState('');
  const [environment, setEnvironment] =
    useState<EnvironmentSnapshot | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [selectedProjectId, setSelectedProjectId] =
    useState<string | null>(null);
  const [taskSnapshot, setTaskSnapshot] =
    useState<ProjectSnapshot | null>(null);
  const [collaboration, setCollaboration] =
    useState<CollaborationSnapshot | null>(null);
  const [executionsByTask, setExecutionsByTask] = useState<
    Record<string, ExecutionResult[]>
  >({});
  const [budget, setBudget] = useState<BudgetResponse | null>(null);
  const [decisions, setDecisions] = useState<DecisionRecord[]>([]);
  const [pluginCatalog, setPluginCatalog] = useState<PluginCatalogItem[]>([]);
  const [pluginOutput, setPluginOutput] = useState<string | null>(null);
  const [backups, setBackups] = useState<BackupManifest[]>([]);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [streamState, setStreamState] =
    useState<StreamState>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [pinging, setPinging] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [scanningEnvironment, setScanningEnvironment] = useState(false);
  const [taskBusy, setTaskBusy] = useState(false);
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function initialize() {
      try {
        const [
          healthResponse,
          statusResponse,
          eventPage,
          agentPage,
          rolePage,
          environmentSnapshot,
          projectPage,
          budgetResponse,
          bindingPage,
          decisionPage,
          pluginPage,
          backupPage,
        ] = await Promise.all([
          fetch('/api/v1/health').then((response) =>
            readJson<HealthResponse>(response),
          ),
          fetch('/api/v1/status').then((response) =>
            readJson<StatusResponse>(response),
          ),
          fetch('/api/v1/events?after=0&limit=200').then((response) =>
            readJson<EventPage>(response),
          ),
          fetch('/api/v1/agents').then((response) =>
            readJson<{ agents: AgentRecord[] }>(response),
          ),
          fetch('/api/v1/roles').then((response) =>
            readJson<{ roles: RoleRecord[] }>(response),
          ),
          fetch('/api/v1/environment').then((response) =>
            readJson<EnvironmentSnapshot>(response),
          ),
          fetch('/api/v1/projects').then((response) =>
            readJson<{ projects: ProjectRecord[] }>(response),
          ),
          fetch('/api/v1/budget').then((response) =>
            readJson<BudgetResponse>(response),
          ),
          fetch('/api/v1/role-bindings').then((response) =>
            readJson<{ bindings: RoleBinding[] }>(response),
          ),
          fetch('/api/v1/decisions?limit=100').then((response) =>
            readJson<{ decisions: DecisionRecord[] }>(response),
          ),
          fetch('/api/v1/plugins/catalog').then((response) =>
            readJson<{ plugins: PluginCatalogItem[] }>(response),
          ),
          fetch('/api/v1/backups').then((response) =>
            readJson<{ backups: BackupManifest[] }>(response),
          ),
        ]);

        if (cancelled) {
          return;
        }

        setHealth(healthResponse);
        setStatus(statusResponse);
        setEvents(eventPage.events);
        setAgents(agentPage.agents);
        setRoles(rolePage.roles);
        setEnvironment(environmentSnapshot);
        setBudget(budgetResponse);
        setRoleBindings(bindingPage.bindings);
        setDecisions(decisionPage.decisions);
        setPluginCatalog(pluginPage.plugins);
        setBackups(backupPage.backups);
        setProjects(projectPage.projects);

        const firstProject = projectPage.projects
          .slice()
          .sort(
            (left, right) =>
              right.updatedAt.localeCompare(left.updatedAt) ||
              right.createdAt.localeCompare(left.createdAt),
          )[0];
        if (firstProject) {
          setSelectedProjectId(firstProject.id);
          const [snapshot, collaborationSnapshot] = await Promise.all([
            fetch(`/api/v1/projects/${firstProject.id}/snapshot`).then(
              (response) => readJson<ProjectSnapshot>(response),
            ),
            fetch(`/api/v1/projects/${firstProject.id}/collaboration`).then(
              (response) => readJson<CollaborationSnapshot>(response),
            ),
          ]);
          if (cancelled) {
            return;
          }
          setTaskSnapshot(snapshot);
          setCollaboration(collaborationSnapshot);
          setExecutionsByTask(
            await loadTaskExecutions(firstProject.id, snapshot),
          );
        }

        const eventSource = new EventSource(
          `/api/v1/events/stream?after=${eventPage.latestId}`,
        );
        eventSourceRef.current = eventSource;

        const onEvent = (event: MessageEvent<string>) => {
          const envelope = JSON.parse(event.data) as EventEnvelope;
          setEvents((current) => mergeEvent(current, envelope));
          setStatus((current) =>
            current
              ? {
                  ...current,
                  eventCount: Math.max(current.eventCount, envelope.eventId),
                }
              : current,
          );
        };

        eventSource.addEventListener('service.started', onEvent);
        eventSource.addEventListener('diagnostic.ping', onEvent);
        eventSource.addEventListener('agent.discovered', onEvent);
        eventSource.addEventListener('environment.discovered', onEvent);
        eventSource.addEventListener('decision.created', onEvent);
        eventSource.addEventListener('decision.overridden', onEvent);
        eventSource.addEventListener('plugin.installed', onEvent);
        eventSource.addEventListener('plugin.enabled', onEvent);
        eventSource.addEventListener('plugin.invocation_completed', onEvent);
        eventSource.addEventListener('backup.created', onEvent);
        eventSource.onopen = () => {
          setStreamState('live');
          setError(null);
        };
        eventSource.onerror = () => {
          setStreamState(
            eventSource.readyState === EventSource.CLOSED
              ? 'error'
              : 'reconnecting',
          );
        };
      } catch (reason) {
        if (!cancelled) {
          setStreamState('error');
          setError(
            reason instanceof Error ? reason.message : 'startup failed',
          );
        }
      }
    }

    void initialize();

    return () => {
      cancelled = true;
      eventSourceRef.current?.close();
      eventSourceRef.current = null;
    };
  }, []);

  async function sendPing() {
    setPinging(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/diagnostics/ping', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: JSON.stringify({
          message: 'Foundation connectivity check',
        }),
      });

      if (!response.ok) {
        throw new Error(`diagnostic request failed with ${response.status}`);
      }
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'diagnostic request failed',
      );
    } finally {
      setPinging(false);
    }
  }

  async function discoverAgents() {
    setDiscovering(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/agents/discover', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: '{}',
      });
      if (!response.ok) {
        throw new Error(`Agent discovery failed with ${response.status}`);
      }
      const result = await readJson<{ agents: AgentRecord[] }>(response);
      setAgents(result.agents);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Agent discovery failed',
      );
    } finally {
      setDiscovering(false);
    }
  }

  async function scanEnvironment() {
    setScanningEnvironment(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/environment/discover', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: '{}',
      });
      if (!response.ok) {
        throw new Error(`Environment scan failed with ${response.status}`);
      }
      setEnvironment(await readJson<EnvironmentSnapshot>(response));
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Environment scan failed',
      );
    } finally {
      setScanningEnvironment(false);
    }
  }

  async function loadTaskSnapshot(projectId: string) {
    const [snapshot, collaborationSnapshot] = await Promise.all([
      fetch(`/api/v1/projects/${projectId}/snapshot`).then((response) =>
        readJson<ProjectSnapshot>(response),
      ),
      fetch(`/api/v1/projects/${projectId}/collaboration`).then((response) =>
        readJson<CollaborationSnapshot>(response),
      ),
    ]);
    setTaskSnapshot(snapshot);
    setCollaboration(collaborationSnapshot);
    setExecutionsByTask(await loadTaskExecutions(projectId, snapshot));
  }

  async function loadTaskExecutions(
    projectId: string,
    snapshot: ProjectSnapshot,
  ): Promise<Record<string, ExecutionResult[]>> {
    const entries = await Promise.all(
      snapshot.tasks.map(async (task) => {
        const page = await fetch(
          `/api/v1/projects/${projectId}/tasks/${task.id}/executions`,
        ).then((response) =>
          readJson<{ executions: ExecutionResult[] }>(response),
        );
        return [task.id, page.executions] as const;
      }),
    );
    return Object.fromEntries(entries);
  }

  async function selectProject(projectId: string) {
    setSelectedProjectId(projectId);
    setTaskBusy(true);
    setError(null);
    try {
      await loadTaskSnapshot(projectId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Project load failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function createProject(name: string, workspaceRoot: string) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/projects', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: JSON.stringify({ name, description: '', workspaceRoot }),
      });
      const project = await readJson<ProjectRecord>(response);
      setProjects((current) => [...current, project]);
      setSelectedProjectId(project.id);
      await loadTaskSnapshot(project.id);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Project creation failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function archiveSelectedProject() {
    if (!selectedProjectId) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/archive`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: '{}',
        },
      );
      const project = await readJson<ProjectRecord>(response);
      setProjects((current) =>
        current.map((item) => (item.id === project.id ? project : item)),
      );
      await loadTaskSnapshot(project.id);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Project archive failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function createTask(input: TaskCreateInput) {
    if (!selectedProjectId) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/tasks`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({
            parentTaskId: input.parentTaskId,
            title: input.title,
            description: input.description,
            priority: input.priority,
            weight: input.weight,
            requiredCapabilities: input.requiredCapabilities,
            permissionScope: input.permissionScope,
            acceptanceGates: input.acceptanceGate
              ? [
                  {
                    id: `gate.${crypto.randomUUID()}`,
                    name: input.acceptanceGate,
                    kind: 'manual',
                    status: 'pending',
                    evidence: null,
                  },
                ]
              : [],
          }),
        },
      );
      await readJson(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Task creation failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function transitionTask(
    taskId: string,
    status: TaskStatus,
    expectedRevision: number,
  ) {
    if (!selectedProjectId) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/tasks/${taskId}/transition`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({ status, expectedRevision }),
        },
      );
      await readJson(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Task transition failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function replaceTaskDependencies(
    taskId: string,
    dependsOnTaskIds: string[],
    expectedRevision: number,
  ) {
    if (!selectedProjectId) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/tasks/${taskId}/dependencies`,
        {
          method: 'PUT',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({ dependsOnTaskIds, expectedRevision }),
        },
      );
      await readJson(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Dependency update failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function approveTask(
    taskId: string,
    evidence: string,
    expectedRevision: number,
  ) {
    if (!selectedProjectId || !taskSnapshot) {
      return;
    }
    const task = taskSnapshot.tasks.find((candidate) => candidate.id === taskId);
    if (!task) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/tasks/${taskId}`,
        {
          method: 'PATCH',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({
            expectedRevision,
            completion: 1,
            reviewStatus: 'approved',
            acceptanceGates: applyReviewEvidence(
              task.acceptanceGates,
              evidence,
            ),
          }),
        },
      );
      await readJson(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Task approval failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function assignTask(
    taskId: string,
    agentId: string,
    reason: string,
    expectedRevision: number,
  ) {
    if (!selectedProjectId) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/tasks/${taskId}/assignment`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({ agentId, reason, expectedRevision }),
        },
      );
      await readJson(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Manual assignment failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function executeTask(
    taskId: string,
    instruction: string,
    expectedRevision: number,
    estimatedTokens: number,
  ) {
    if (!selectedProjectId) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/tasks/${taskId}/executions`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({
            expectedRevision,
            instruction,
            estimatedInputTokens: estimatedTokens,
            estimatedOutputTokens: estimatedTokens,
            estimatedCostUsd: null,
            requestedDurationMs: 5 * 60 * 1_000,
            isRetry: false,
          }),
        },
      );
      await readJson<ExecutionResult>(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Agent execution failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function sendCollaborationMessage(
    content: string,
    taskId: string | null,
  ) {
    if (!selectedProjectId) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/messages`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({ content, taskId }),
        },
      );
      await readJson(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Message send failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function requestHandoff(
    taskId: string,
    toAgentId: string,
    reason: string,
  ) {
    if (!selectedProjectId) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/handoffs`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({ taskId, toAgentId, reason }),
        },
      );
      await readJson(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Handoff request failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function interveneOnTask(
    taskId: string,
    action: InterventionAction,
    reason: string,
  ) {
    const task = taskSnapshot?.tasks.find((item) => item.id === taskId);
    if (!selectedProjectId || !task) {
      return;
    }
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/projects/${selectedProjectId}/interventions`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({
            taskId,
            expectedRevision: task.revision,
            action,
            reason,
          }),
        },
      );
      await readJson(response);
      await loadTaskSnapshot(selectedProjectId);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Task intervention failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function updateBudgetPolicy(policy: BudgetPolicy) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/budget/policy', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: JSON.stringify(policy),
      });
      await readJson(response);
      const refreshed = await fetch('/api/v1/budget').then((result) =>
        readJson<BudgetResponse>(result),
      );
      setBudget(refreshed);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Budget update failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function createDecision(request: DecisionRequest) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/decisions', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: JSON.stringify(request),
      });
      await readJson<DecisionRecord>(response);
      const updated = await fetch('/api/v1/decisions?limit=100').then(
        (result) =>
          readJson<{ decisions: DecisionRecord[] }>(result),
      );
      setDecisions(updated.decisions);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Decision evaluation failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function overrideDecision(
    decisionId: string,
    candidateId: string | null,
    reason: string,
  ) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/decisions/${decisionId}/override`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({
            selectedCandidateId: candidateId,
            reason,
          }),
        },
      );
      await readJson<DecisionRecord>(response);
      const updated = await fetch('/api/v1/decisions?limit=100').then(
        (result) =>
          readJson<{ decisions: DecisionRecord[] }>(result),
      );
      setDecisions(updated.decisions);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Decision override failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function loadPluginCatalog() {
    const page = await fetch('/api/v1/plugins/catalog').then((response) =>
      readJson<{ plugins: PluginCatalogItem[] }>(response),
    );
    setPluginCatalog(page.plugins);
  }

  async function runPluginAction(
    pluginId: string,
    action: 'install' | 'enable' | 'disable' | 'update' | 'uninstall',
  ) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/plugins/${pluginId}${action === 'uninstall' ? '' : `/${action}`}`,
        {
          method: action === 'uninstall' ? 'DELETE' : 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: '{}',
        },
      );
      if (!response.ok) {
        await readJson(response);
      }
      await loadPluginCatalog();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Plugin action failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function grantPluginPermissions(
    pluginId: string,
    permissions: PluginPermission[],
  ) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/plugins/${pluginId}/permissions`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify({ permissions }),
        },
      );
      await readJson(response);
      await loadPluginCatalog();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Plugin permission update failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function invokePlugin(
    pluginId: string,
    request: PluginInvokeRequest,
  ) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/v1/plugins/${pluginId}/invoke`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: JSON.stringify(request),
        },
      );
      const result = await readJson<{ output: string }>(response);
      setPluginOutput(result.output);
      await loadPluginCatalog();
      setBudget(
        await fetch('/api/v1/budget').then((value) =>
          readJson<BudgetResponse>(value),
        ),
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Plugin invocation failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function importPlugin(manifest: PluginManifest) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/plugins/import', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: JSON.stringify(manifest),
      });
      await readJson(response);
      await loadPluginCatalog();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : 'Local plugin import failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function loadBackups() {
    const page = await fetch('/api/v1/backups').then((response) =>
      readJson<{ backups: BackupManifest[] }>(response),
    );
    setBackups(page.backups);
  }

  async function createBackup() {
    setTaskBusy(true);
    setError(null);
    setBackupNotice(null);
    try {
      const response = await fetch('/api/v1/backups', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: '{}',
      });
      const backup = await readJson<BackupManifest>(response);
      setBackupNotice(
        t('Verified backup created: {backupId}', {
          backupId: backup.id,
        }),
      );
      await loadBackups();
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Backup creation failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function verifyBackup(backupId: string) {
    setTaskBusy(true);
    setError(null);
    setBackupNotice(null);
    try {
      const response = await fetch(
        `/api/v1/backups/${backupId}/verify`,
      );
      await readJson(response);
      setBackupNotice(
        t('Backup verified: {backupId}', { backupId }),
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Backup verification failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function restoreBackup(backupId: string) {
    setTaskBusy(true);
    setError(null);
    setBackupNotice(null);
    try {
      const response = await fetch(
        `/api/v1/backups/${backupId}/restore`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-madh-request': '1',
          },
          body: '{}',
        },
      );
      await readJson(response);
      setBackupNotice(
        t('Restore scheduled for next launch: {backupId}', {
          backupId,
        }),
      );
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Backup restore failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function createRole() {
    if (!roleName.trim()) return;
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/roles', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: JSON.stringify({
          id: `role.${crypto.randomUUID()}`,
          name: roleName.trim(),
          description: '',
          permissions: rolePermissions
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean),
        }),
      });
      const role = await readJson<RoleRecord>(response);
      setRoles((current) => [...current, role]);
      setRoleName('');
      setRolePermissions('');
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Role creation failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  async function bindRole(roleId: string, agentId: string) {
    setTaskBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/v1/role-bindings', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-madh-request': '1',
        },
        body: JSON.stringify({ roleId, agentId, enabled: true }),
      });
      const binding = await readJson<RoleBinding>(response);
      setRoleBindings((current) => [
        ...current.filter(
          (item) =>
            item.roleId !== binding.roleId ||
            item.agentId !== binding.agentId,
        ),
        binding,
      ]);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : 'Role binding failed',
      );
    } finally {
      setTaskBusy(false);
    }
  }

  const uptime = health
    ? health.uptimeSeconds < 60
      ? `${health.uptimeSeconds}s`
      : `${Math.floor(health.uptimeSeconds / 60)}m ${health.uptimeSeconds % 60}s`
    : '—';

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#overview" aria-label="MADH home">
          <span className="brand-mark" aria-hidden="true">
            <BrandMark />
          </span>
          <span className="brand-copy">
            <strong>MADH</strong>
            <small>Multi-Agent Development Hub</small>
          </span>
        </a>

        <nav className="sidebar-nav" aria-label="Workspace sections">
          {navigation.map(({ label, href, icon: Icon }, index) => (
            <a
              className="nav-item"
              href={href}
              key={href}
              aria-current={index === 0 ? 'page' : undefined}
            >
              <Icon aria-hidden="true" className="nav-icon" />
              <span>{t(label)}</span>
              {href === '#agents' ? (
                <span className="nav-count">{agents.length}</span>
              ) : href === '#environment' ? (
                <span className="nav-count">
                  {environment?.tools.filter((tool) => tool.installed)
                    .length ?? 0}
                </span>
              ) : null}
            </a>
          ))}
        </nav>

        <div className="sidebar-promo">
          <div className="promo-orbit" aria-hidden="true">
            <span />
            <span />
            <span />
          </div>
          <span className="promo-icon" aria-hidden="true">
            <ShieldCheck />
          </span>
          <p className="eyebrow eyebrow-light">LOCAL BY DESIGN</p>
          <strong>Your workspace stays yours.</strong>
          <p>Loopback service, durable state, and no cloud dependency.</p>
        </div>

        <div className="sidebar-service">
          <div className="service-line">
            <span className="service-icon" aria-hidden="true">
              <Server />
            </span>
            <div>
              <strong>MADH Core</strong>
              <small>v{health?.version ?? 'starting'}</small>
            </div>
            <span
              className={`connection connection-${streamState}`}
              role="status"
              aria-live="polite"
            >
              <span className="connection-dot" aria-hidden="true" />
              {streamLabels[streamState]}
            </span>
          </div>
        </div>
      </aside>

      <div className="workspace">
        <header className="topbar">
          <div className="page-title">
            <p className="breadcrumb">{t('Workspace / Overview')}</p>
            <h1>{t('Agent control center')}</h1>
          </div>
          <div className="topbar-actions">
            <div className="ui-settings" aria-label="Interface settings">
              <button
                aria-label={t('Language')}
                className="settings-toggle"
                type="button"
                onClick={() => setLocale(locale === 'en' ? 'zh-CN' : 'en')}
                title={
                  locale === 'en'
                    ? t('Switch to Chinese')
                    : t('Switch to English')
                }
              >
                {locale === 'en' ? '中' : 'EN'}
              </button>
              <button
                aria-label={t('Appearance')}
                className="settings-toggle"
                type="button"
                onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
                title={`${t('Appearance')}: ${t(theme === 'light' ? 'Dark' : 'Light')}`}
              >
                {theme === 'light' ? (
                  <Moon aria-hidden="true" />
                ) : (
                  <Sun aria-hidden="true" />
                )}
              </button>
            </div>
            <span className="secure-label">
              <ShieldCheck aria-hidden="true" />
              {t('Local & private')}
            </span>
            <button
              className="primary-action"
              data-testid="diagnostic-ping"
              type="button"
              onClick={() => void sendPing()}
              disabled={pinging || streamState !== 'live'}
            >
              <span className="button-icon">
                <Send aria-hidden="true" />
              </span>
              {pinging ? t('Sending…') : t('Send diagnostic ping')}
            </button>
          </div>
        </header>

        <main id="overview">
          <section className="hero" aria-labelledby="overview-heading">
            <div className="hero-copy-wrap">
              <p className="eyebrow">{t('LOCAL CONTROL PLANE · S9')}</p>
              <h2 id="overview-heading">
                {t('One clear workspace for every Agent you run.')}
              </h2>
              <p className="hero-copy">
                {t('Discover what is installed, inspect local evidence, and follow every service event without handing your workspace to a cloud provider.')}
              </p>
              <div className="hero-points" aria-label="Core capabilities">
                <span>
                  <CheckCircle2 aria-hidden="true" />
                  {t('Loopback only')}
                </span>
                <span>
                  <Database aria-hidden="true" />
                  SQLite WAL
                </span>
                <span>
                  <Gauge aria-hidden="true" />
                  {t('No model call')}
                </span>
              </div>
              <p className="action-note">
                {t('Diagnostics write one auditable local event.')}
              </p>
            </div>

            <div className="hero-visual" aria-hidden="true">
              <span className="visual-ring visual-ring-one" />
              <span className="visual-ring visual-ring-two" />
              <span className="visual-orbit" />
              <span className="visual-core">
                <BrandMark />
              </span>
              <span className="visual-chip visual-chip-agents">
                <span className="agent-stack">
                  {agents.length === 0 ? (
                    <Bot />
                  ) : (
                    agents.slice(0, 3).map((agent) => {
                      const brand = resolveAgentBrandIcon(agent);
                      return brand ? (
                        <img
                          alt=""
                          draggable={false}
                          key={agent.id}
                          src={brand.src}
                        />
                      ) : (
                        <Bot key={agent.id} />
                      );
                    })
                  )}
                </span>
                <span>Agents</span>
                <strong>{agents.length}</strong>
              </span>
              <span className="visual-chip visual-chip-events">
                <Radio />
                <span>Events</span>
                <strong>{status?.eventCount ?? 0}</strong>
              </span>
              <span className="visual-chip visual-chip-roles">
                <FolderKanban />
                <span>Roles</span>
                <strong>{roles.length}</strong>
              </span>
              <span className="visual-dot visual-dot-one" />
              <span className="visual-dot visual-dot-two" />
              <span className="visual-dot visual-dot-three" />
            </div>
          </section>

          {error ? (
            <div className="error-banner" role="alert">
              <CircleAlert aria-hidden="true" />
              <div>
                <strong>{t('Local service issue')}</strong>
                <span>{error}</span>
              </div>
            </div>
          ) : null}

          <section className="metrics" aria-label="Service status">
            <article className="metric-card">
              <span className="metric-icon metric-icon-green" aria-hidden="true">
                <Server />
              </span>
              <div>
                <span className="metric-label">{t('Core service')}</span>
                <strong>
                  {health?.status === 'ok' ? t('Healthy') : t('Starting')}
                </strong>
                <small>{t('Loopback only')}</small>
              </div>
            </article>
            <article className="metric-card">
              <span className="metric-icon metric-icon-blue" aria-hidden="true">
                <Activity />
              </span>
              <div>
                <span className="metric-label">{t('Durable events')}</span>
                <strong>{status?.eventCount ?? 0}</strong>
                <small>SQLite WAL</small>
              </div>
            </article>
            <article className="metric-card">
              <span className="metric-icon metric-icon-violet" aria-hidden="true">
                <Database />
              </span>
              <div>
                <span className="metric-label">{t('SQLite')}</span>
                <strong>{health?.database.sqliteVersion ?? '—'}</strong>
                <small>{t('Bundled and patched')}</small>
              </div>
            </article>
            <article className="metric-card">
              <span className="metric-icon metric-icon-amber" aria-hidden="true">
                <Clock3 />
              </span>
              <div>
                <span className="metric-label">{t('Uptime')}</span>
                <strong>{uptime}</strong>
                <small>{t('Current process')}</small>
              </div>
            </article>
          </section>

          <BudgetPanel
            busy={taskBusy}
            historyCount={budget?.resourceHistoryCount ?? 0}
            resources={budget?.resources ?? null}
            summary={budget?.summary ?? null}
            onUpdatePolicy={(policy) => void updateBudgetPolicy(policy)}
          />

          <BackupPanel
            backups={backups}
            busy={taskBusy}
            notice={backupNotice}
            onCreate={() => void createBackup()}
            onRestore={(backupId) => void restoreBackup(backupId)}
            onVerify={(backupId) => void verifyBackup(backupId)}
          />

          <EnvironmentPanel
            snapshot={environment}
            scanning={scanningEnvironment}
            onScan={() => void scanEnvironment()}
          />

          <EcosystemPanel
            agents={agents}
            busy={taskBusy}
            catalog={pluginCatalog}
            environment={environment}
            output={pluginOutput}
            onDisable={(pluginId) =>
              void runPluginAction(pluginId, 'disable')
            }
            onEnable={(pluginId) =>
              void runPluginAction(pluginId, 'enable')
            }
            onInstall={(pluginId) =>
              void runPluginAction(pluginId, 'install')
            }
            onImport={(manifest) => void importPlugin(manifest)}
            onInvoke={(pluginId, request) =>
              void invokePlugin(pluginId, request)
            }
            onPermissions={(pluginId, permissions) =>
              void grantPluginPermissions(pluginId, permissions)
            }
            onUninstall={(pluginId) =>
              void runPluginAction(pluginId, 'uninstall')
            }
            onUpdate={(pluginId) =>
              void runPluginAction(pluginId, 'update')
            }
          />

          <TaskGraphPanel
            agents={agents}
            busy={taskBusy}
            executionsByTask={executionsByTask}
            projects={projects}
            selectedProjectId={selectedProjectId}
            snapshot={taskSnapshot}
            onApprove={(taskId, evidence, expectedRevision) =>
              void approveTask(taskId, evidence, expectedRevision)
            }
            onAssign={(taskId, agentId, reason, expectedRevision) =>
              void assignTask(
                taskId,
                agentId,
                reason,
                expectedRevision,
              )
            }
            onExecute={(
              taskId,
              instruction,
              expectedRevision,
              estimatedTokens,
            ) =>
              void executeTask(
                taskId,
                instruction,
                expectedRevision,
                estimatedTokens,
              )
            }
            onArchiveProject={() => void archiveSelectedProject()}
            onCreateProject={(name, workspaceRoot) =>
              void createProject(name, workspaceRoot)
            }
            onCreateTask={(input) => void createTask(input)}
            onReplaceDependencies={(
              taskId,
              dependsOnTaskIds,
              expectedRevision,
            ) =>
              void replaceTaskDependencies(
                taskId,
                dependsOnTaskIds,
                expectedRevision,
              )
            }
            onSelectProject={(projectId) => void selectProject(projectId)}
            onTransition={(taskId, status, expectedRevision) =>
              void transitionTask(taskId, status, expectedRevision)
            }
          />

          <DecisionPanel
            agents={agents}
            busy={taskBusy}
            decisions={decisions}
            projectId={selectedProjectId}
            onCreate={(request) => void createDecision(request)}
            onOverride={(decisionId, candidateId, reason) =>
              void overrideDecision(decisionId, candidateId, reason)
            }
          />

          <CollaborationPanel
            busy={taskBusy}
            snapshot={collaboration}
            streamState={streamState}
            onHandoff={(taskId, agentId, reason) =>
              void requestHandoff(taskId, agentId, reason)
            }
            onIntervention={(taskId, action, reason) =>
              void interveneOnTask(taskId, action, reason)
            }
            onSendMessage={(content, taskId) =>
              void sendCollaborationMessage(content, taskId)
            }
          />

          <section className="panel agents-panel" id="agents">
            <div className="panel-heading">
              <div>
                <p className="eyebrow eyebrow-with-icon">
                  <Bot aria-hidden="true" />
                  {t('AGENT REGISTRY')}
                </p>
                <h2>{t('Installed and verified locally')}</h2>
                <p className="panel-intro">
                  {t('Evidence-backed records from safe, configured probes.')}
                </p>
              </div>
              <button
                className="secondary-action"
                type="button"
                onClick={() => void discoverAgents()}
                disabled={discovering || streamState !== 'live'}
              >
                <span className="button-icon">
                  <ScanSearch aria-hidden="true" />
                </span>
                {discovering ? t('Scanning…') : t('Run safe discovery')}
              </button>
            </div>
            {agents.length === 0 ? (
              <div className="agent-empty">
                <span aria-hidden="true">
                  <Bot />
                </span>
                <div>
                  <strong>{t('No Agent records yet')}</strong>
                  <p>
                    Discovery only runs configured, low-risk probes and never
                    sends a model prompt.
                  </p>
                </div>
              </div>
            ) : (
              <div className="agent-grid">
                {agents.map((agent) => {
                  const brand = resolveAgentBrandIcon(agent);
                  const evidencePath =
                    agent.installLocation ??
                    agent.endpoint ??
                    agent.source;
                  return (
                    <article className="agent-card" key={agent.id}>
                      <div className="agent-card-top">
                        <div className="agent-identity">
                          <span
                            className={`agent-icon ${
                              brand
                                ? `agent-icon-brand agent-icon-${brand.tone}`
                                : ''
                            }`}
                          >
                            {brand ? (
                              <img
                                alt=""
                                draggable={false}
                                src={brand.src}
                              />
                            ) : (
                              <AgentKindIcon kind={agent.kind} />
                            )}
                          </span>
                          <div>
                            <strong title={agent.displayName}>
                              {agent.displayName}
                            </strong>
                            <span title={agent.provider}>
                              {agent.provider}
                            </span>
                          </div>
                        </div>
                        <span
                          className={`level level-${agent.verificationLevel}`}
                        >
                          <BadgeCheck aria-hidden="true" />
                          {agent.verificationLevel}
                        </span>
                      </div>
                      <dl>
                        <div>
                          <dt>
                            <GitBranch aria-hidden="true" />
                            {t('Version')}
                          </dt>
                          <dd title={agent.version ?? 'Unknown'}>
                            {agent.version ?? 'Unknown'}
                          </dd>
                        </div>
                        <div>
                          <dt>
                            <KeyRound aria-hidden="true" />
                            {t('Auth')}
                          </dt>
                          <dd title={agent.authStatus}>
                            {agent.authStatus}
                          </dd>
                        </div>
                        <div>
                          <dt>
                            <HeartPulse aria-hidden="true" />
                            {t('Health')}
                          </dt>
                          <dd className={`health health-${agent.health}`}>
                            <span aria-hidden="true" />
                            {agent.health}
                          </dd>
                        </div>
                        <div>
                          <dt>
                            <Boxes aria-hidden="true" />
                            {t('Type')}
                          </dt>
                          <dd title={agent.kind}>{agent.kind}</dd>
                        </div>
                      </dl>
                      <details className="agent-details">
                        <summary>
                          <ChevronRight aria-hidden="true" />
                          {t('Evidence')}
                        </summary>
                        <p className="agent-path" title={evidencePath}>
                          {evidencePath}
                        </p>
                      </details>
                    </article>
                  );
                })}
              </div>
            )}
            <div className="role-strip">
              <span className="role-summary">
                <BadgeCheck aria-hidden="true" />
                {roles.length} {t('roles configured')}
              </span>
              {roles.map((role) => (
                <span className="role-chip" key={role.id}>
                  {role.name}
                </span>
              ))}
            </div>
            <form
              className="role-editor"
              onSubmit={(event) => {
                event.preventDefault();
                void createRole();
              }}
            >
              <input
                aria-label={t('Role name')}
                placeholder={t('Role name')}
                value={roleName}
                onChange={(event) => setRoleName(event.target.value)}
              />
              <input
                aria-label={t('Permissions')}
                placeholder="workspace.read, workspace.write, process.spawn"
                value={rolePermissions}
                onChange={(event) =>
                  setRolePermissions(event.target.value)
                }
              />
              <button className="secondary-action" disabled={taskBusy} type="submit">
                {t('Create role')}
              </button>
            </form>
            {roles.length > 0 && agents.length > 0 ? (
              <form
                className="role-editor"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  void bindRole(
                    String(data.get('roleId')),
                    String(data.get('agentId')),
                  );
                }}
              >
                <select name="roleId" aria-label={t('Role')}>
                  {roles.map((role) => (
                    <option key={role.id} value={role.id}>{role.name}</option>
                  ))}
                </select>
                <select name="agentId" aria-label={t('Agent')}>
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>{agent.displayName}</option>
                  ))}
                </select>
                <button className="secondary-action" disabled={taskBusy} type="submit">
                  {t('Bind role')}
                </button>
              </form>
            ) : null}
            <p className="role-binding-count">
              {roleBindings.length} {t('role bindings enabled')}
            </p>
          </section>

          <div className="content-grid">
            <section className="panel event-panel" id="events">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow eyebrow-with-icon">
                    <Activity aria-hidden="true" />
                    {t('LIVE EVENT STREAM')}
                  </p>
                  <h2>{t('What the local service is doing')}</h2>
                </div>
                <span className="event-count">{events.length} shown</span>
              </div>

              <ol className="event-list" aria-live="polite">
                {events.length === 0 ? (
                  <li className="empty-event">
                    {t('Waiting for the first service event…')}
                  </li>
                ) : (
                  events
                    .slice()
                    .reverse()
                    .map((event) => (
                      <li key={event.eventId}>
                        <span
                          className={`severity severity-${event.severity}`}
                          aria-label={`${event.severity} severity`}
                        />
                        <span className="event-type-icon">
                          <EventTypeIcon eventType={event.eventType} />
                        </span>
                        <div>
                          <div className="event-title">
                            <strong>{event.eventType}</strong>
                            <time dateTime={event.timestamp}>
                              {relativeTime(event.timestamp)}
                            </time>
                          </div>
                          <p>
                            #{event.eventId} · {event.source} ·{' '}
                            {event.correlationId}
                          </p>
                        </div>
                      </li>
                    ))
                )}
              </ol>
            </section>

            <aside className="panel roadmap-panel" id="roadmap">
              <p className="eyebrow eyebrow-with-icon">
                <Route aria-hidden="true" />
                {t('CAPABILITY MAP')}
              </p>
              <h2>{t('Implemented stages and the next boundary')}</h2>
              <p className="roadmap-intro">
                {t('Stage labels separate verified capabilities from the next planned subsystem.')}
              </p>
              <ul>
                {plannedAreas.map(
                  ({ name, description, stage, icon: Icon }) => (
                    <li key={name}>
                      <span className="roadmap-icon" aria-hidden="true">
                        <Icon />
                      </span>
                      <div>
                        <span className="stage-label">{stage}</span>
                        <strong>{t(name)}</strong>
                        <p>{t(description)}</p>
                      </div>
                    </li>
                  ),
                )}
              </ul>
            </aside>
          </div>
        </main>

        <footer>
          <span>{t('Desktop ↔ local service ↔ durable event log')}</span>
          <span>{t('No cloud dependency required')}</span>
        </footer>
      </div>
    </div>
  );
}
