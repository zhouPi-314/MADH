import type {
  AgentRecord,
  ExecutionResult,
  ProjectRecord,
  ProjectSnapshot,
  TaskPriority,
  TaskRecord,
  TaskStatus,
} from '@madh/contracts';
import {
  BadgeCheck,
  CheckCircle2,
  CircleAlert,
  GitBranch,
  ListTree,
  Plus,
  Route,
  ShieldCheck,
  Sparkles,
  UserRoundCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useUiSettings } from './i18n';

export interface TaskCreateInput {
  parentTaskId: string | null;
  title: string;
  description: string;
  priority: TaskPriority;
  weight: number;
  requiredCapabilities: string[];
  permissionScope: string[];
  acceptanceGate: string;
}

interface TaskGraphPanelProps {
  projects: ProjectRecord[];
  selectedProjectId: string | null;
  snapshot: ProjectSnapshot | null;
  agents: AgentRecord[];
  executionsByTask: Record<string, ExecutionResult[]>;
  busy: boolean;
  onSelectProject: (projectId: string) => void;
    onArchiveProject: () => void;
  onCreateProject: (name: string, workspaceRoot: string) => void;
  onCreateTask: (input: TaskCreateInput) => void;
  onTransition: (
    taskId: string,
    status: TaskStatus,
    expectedRevision: number,
  ) => void;
  onReplaceDependencies: (
    taskId: string,
    dependsOnTaskIds: string[],
    expectedRevision: number,
  ) => void;
  onApprove: (
    taskId: string,
    evidence: string,
    expectedRevision: number,
  ) => void;
  onAssign: (
    taskId: string,
    agentId: string,
    reason: string,
    expectedRevision: number,
  ) => void;
  onExecute: (
    taskId: string,
    instruction: string,
    expectedRevision: number,
    estimatedTokens: number,
  ) => void;
}

const statusLabels: Record<TaskStatus, string> = {
  draft: 'Draft',
  planned: 'Planned',
  ready: 'Ready',
  assigned: 'Assigned',
  running: 'Running',
  blocked: 'Blocked',
  review: 'Review',
  completed: 'Completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  skipped: 'Skipped',
};

const nextActions: Partial<
  Record<TaskStatus, { status: TaskStatus; label: string }>
> = {
  draft: { status: 'planned', label: 'Plan task' },
  planned: { status: 'ready', label: 'Mark ready' },
  ready: { status: 'running', label: 'Start task' },
  assigned: { status: 'running', label: 'Start task' },
  running: { status: 'review', label: 'Send to review' },
  blocked: { status: 'ready', label: 'Unblock' },
  review: { status: 'completed', label: 'Complete task' },
  failed: { status: 'ready', label: 'Retry task' },
};

function progressPercent(snapshot: ProjectSnapshot): number {
  return Math.round(snapshot.progress.completion * 100);
}

function dependencyIds(
  snapshot: ProjectSnapshot,
  taskId: string,
): string[] {
  return snapshot.dependencies
    .filter((dependency) => dependency.taskId === taskId)
    .map((dependency) => dependency.dependsOnTaskId)
    .sort((left, right) => left.localeCompare(right));
}

function AgentName({
  agents,
  agentId,
}: {
  agents: AgentRecord[];
  agentId: string;
}) {
  return <>{agents.find((agent) => agent.id === agentId)?.displayName ?? agentId}</>;
}

function TaskCard({
  task,
  snapshot,
  agents,
  executions,
  busy,
  onTransition,
  onReplaceDependencies,
  onApprove,
  onAssign,
  onExecute,
}: {
  task: TaskRecord;
  snapshot: ProjectSnapshot;
  agents: AgentRecord[];
  executions: ExecutionResult[];
  busy: boolean;
  onTransition: (status: TaskStatus) => void;
  onReplaceDependencies: (dependsOnTaskIds: string[]) => void;
  onApprove: (evidence: string) => void;
  onAssign: (agentId: string, reason: string) => void;
  onExecute: (
    instruction: string,
    estimatedTokens: number,
  ) => void;
}) {
  const { t } = useUiSettings();
  const [reviewEvidence, setReviewEvidence] = useState(
    'Review approved with local test evidence.',
  );
  const [instruction, setInstruction] = useState(
    task.description || task.title,
  );
  const [estimatedTokens, setEstimatedTokens] = useState(2_000);
  const [manualAgentId, setManualAgentId] = useState(
    agents[0]?.id ?? '',
  );
  const [manualReason, setManualReason] = useState(
    'User selected this Agent for the task.',
  );
  const effectiveManualAgentId = manualAgentId || agents[0]?.id || '';
  const action = nextActions[task.status];
  const dependencies = new Set(dependencyIds(snapshot, task.id));
  const scheduled = snapshot.scheduledTasks.find(
    (item) => item.taskId === task.id,
  );
  const invalidDependency = snapshot.invalidDependencies.includes(task.id);
  const gatesPassed =
    task.acceptanceGates.length > 0 &&
    task.acceptanceGates.every((gate) => gate.status === 'passed');
  const latestExecution = executions[0] ?? null;

  useEffect(() => {
    if (latestExecution?.status === 'completed') {
      setReviewEvidence(`execution:${latestExecution.id}`);
    }
  }, [latestExecution?.id, latestExecution?.status]);

  return (
    <article className={`task-card task-card-${task.status}`}>
      <div className="task-card-heading">
        <div>
          <span className={`task-status task-status-${task.status}`}>
            {t(statusLabels[task.status])}
          </span>
          <strong>{task.title}</strong>
          {task.description ? <p>{task.description}</p> : null}
        </div>
        <span className={`task-priority task-priority-${task.priority}`}>
          {task.priority}
        </span>
      </div>

      <div className="task-progress">
        <div>
          <span>{t('Weight')} {task.weight}</span>
          <strong>{Math.round(task.completion * 100)}%</strong>
        </div>
        <span className="task-progress-track">
          <span style={{ width: `${task.completion * 100}%` }} />
        </span>
      </div>

      {invalidDependency ? (
        <p className="task-warning">
          <CircleAlert aria-hidden="true" />
          This task is marked ready but a prerequisite is incomplete.
        </p>
      ) : null}

      {scheduled ? (
        <div className="task-recommendation">
          <span>
            <Sparkles aria-hidden="true" />
            {t('Recommended')}
          </span>
          {scheduled.recommendations.length > 0 ? (
            scheduled.recommendations.slice(0, 2).map((recommendation) => (
              <div key={recommendation.agentId}>
                <strong>
                  <AgentName
                    agents={agents}
                    agentId={recommendation.agentId}
                  />
                </strong>
                <small>score {recommendation.score}</small>
                <p>{recommendation.reasons.join(' · ')}</p>
              </div>
            ))
          ) : (
            <p>
              {t('No verified Agent matches')}
              {scheduled.missingCapabilities.length > 0
                ? `; missing ${scheduled.missingCapabilities.join(', ')}`
                : '.'}
            </p>
          )}
        </div>
      ) : null}

      {task.assignment.agentId ? (
        <p className="task-assignment">
          <UserRoundCheck aria-hidden="true" />
          <span>
            <strong>
              <AgentName
                agents={agents}
                agentId={task.assignment.agentId}
              />
            </strong>
            {task.assignment.source} assignment
            {task.assignment.reason ? ` — ${task.assignment.reason}` : ''}
          </span>
        </p>
      ) : null}

      <div className="task-execution">
        <div>
          <strong>{t('Agent execution')}</strong>
          {latestExecution ? (
            <span
              className={`execution-status execution-status-${latestExecution.status}`}
            >
              {latestExecution.status} · {latestExecution.usage?.trust ?? 'unavailable'}
            </span>
          ) : (
            <span>{t('No execution evidence yet')}</span>
          )}
        </div>
        {latestExecution ? (
          <p>{latestExecution.summary || latestExecution.errorMessage}</p>
        ) : null}
        <label>
          {t('Execution instruction')}
          <textarea
            disabled={busy}
            rows={2}
            value={instruction}
            onChange={(event) => setInstruction(event.target.value)}
          />
        </label>
        <label>
          {t('Estimated tokens')}
          <input
            disabled={busy}
            min={2}
            type="number"
            value={estimatedTokens}
            onChange={(event) =>
              setEstimatedTokens(Math.max(2, Number(event.target.value)))
            }
          />
        </label>
        <button
          className="secondary-action"
          disabled={
            busy ||
            instruction.trim().length === 0 ||
            task.assignment.agentId === null ||
            (task.status !== 'ready' && task.status !== 'assigned')
          }
          type="button"
          onClick={() =>
            onExecute(instruction.trim(), Math.floor(estimatedTokens / 2))
          }
        >
          <Sparkles aria-hidden="true" />
          {t('Run assigned Agent')}
        </button>
      </div>

      <details className="task-controls">
        <summary>
          <ListTree aria-hidden="true" />
          {t('Dependencies and controls')}
        </summary>

        <div className="task-dependencies">
          <span>{t('Prerequisites')}</span>
          {snapshot.tasks.filter((candidate) => candidate.id !== task.id)
            .length === 0 ? (
            <small>{t('No other tasks in this project.')}</small>
          ) : (
            snapshot.tasks
              .filter((candidate) => candidate.id !== task.id)
              .map((candidate) => (
                <label key={candidate.id}>
                  <input
                    checked={dependencies.has(candidate.id)}
                    disabled={busy}
                    type="checkbox"
                    onChange={(event) => {
                      const next = new Set(dependencies);
                      if (event.target.checked) {
                        next.add(candidate.id);
                      } else {
                        next.delete(candidate.id);
                      }
                      onReplaceDependencies([...next]);
                    }}
                  />
                  {candidate.title}
                </label>
              ))
          )}
        </div>

        {task.status === 'review' && !gatesPassed ? (
          <div className="task-approval">
            <label>
              {t('Review evidence')}
              <input
                disabled={busy}
                value={reviewEvidence}
                onChange={(event) => setReviewEvidence(event.target.value)}
              />
            </label>
            <button
              className="secondary-action"
              disabled={busy || reviewEvidence.trim().length === 0}
              type="button"
              onClick={() => onApprove(reviewEvidence.trim())}
            >
              <CheckCircle2 aria-hidden="true" />
              {t('Approve and pass gates')}
            </button>
          </div>
        ) : null}

        {agents.length > 0 ? (
          <div className="task-manual-assignment">
            <label>
              {t('Manual Agent')}
              <select
                disabled={busy}
                value={effectiveManualAgentId}
                onChange={(event) => setManualAgentId(event.target.value)}
              >
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    {agent.displayName}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Override reason')}
              <input
                disabled={busy}
                value={manualReason}
                onChange={(event) => setManualReason(event.target.value)}
              />
            </label>
            <button
              className="secondary-action"
              disabled={
                busy ||
                !effectiveManualAgentId ||
                manualReason.trim().length === 0
              }
              type="button"
              onClick={() =>
                onAssign(effectiveManualAgentId, manualReason.trim())
              }
            >
              <ShieldCheck aria-hidden="true" />
              {t('Assign manually')}
            </button>
          </div>
        ) : null}

        {task.acceptanceGates.length > 0 ? (
          <div className="task-gates">
            {task.acceptanceGates.map((gate) => (
              <span className={`task-gate task-gate-${gate.status}`} key={gate.id}>
                <BadgeCheck aria-hidden="true" />
                {gate.name}: {gate.status}
              </span>
            ))}
          </div>
        ) : null}
      </details>

      <div className="task-card-footer">
        <span>
          <GitBranch aria-hidden="true" />
          {dependencies.size} prerequisite{dependencies.size === 1 ? '' : 's'}
        </span>
        {action ? (
          <button
            className="secondary-action"
            disabled={busy}
            type="button"
            onClick={() => onTransition(action.status)}
          >
            <Route aria-hidden="true" />
            {t(action.label)}
          </button>
        ) : null}
      </div>
    </article>
  );
}

export function TaskGraphPanel({
  projects,
  selectedProjectId,
  snapshot,
  agents,
  executionsByTask,
  busy,
  onSelectProject,
    onArchiveProject,
  onCreateProject,
  onCreateTask,
  onTransition,
  onReplaceDependencies,
  onApprove,
  onAssign,
  onExecute,
}: TaskGraphPanelProps) {
  const { t } = useUiSettings();
  const selectedProject =
    projects.find((project) => project.id === selectedProjectId) ?? null;
  const [projectName, setProjectName] = useState('');
  const [projectWorkspaceRoot, setProjectWorkspaceRoot] = useState('');
  const [parentTaskId, setParentTaskId] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [weight, setWeight] = useState(5);
  const [requiredCapabilities, setRequiredCapabilities] = useState('');
  const [permissionScope, setPermissionScope] = useState(
    'workspace.read, workspace.write, process.spawn',
  );
  const [acceptanceGate, setAcceptanceGate] = useState('Review approved');

  return (
    <section className="panel task-graph-panel" id="tasks">
      <div className="panel-heading">
        <div>
          <p className="eyebrow eyebrow-with-icon">
            <ListTree aria-hidden="true" />
            {t('TASK GRAPH')}
          </p>
          <h2>{t('Plan verified work, not status prose')}</h2>
          <p className="panel-intro">
            {t('Dependencies, acceptance gates, weighted progress, and explainable Agent recommendations.')}
          </p>
        </div>
        {projects.length > 0 ? (
          <div className="task-project-controls">
            <span
              className={`task-project-root ${
                selectedProject?.workspaceRoot
                  ? ''
                  : 'task-project-root-missing'
              }`}
              title={
                selectedProject?.workspaceRoot ?? t('No workspace root')
              }
            >
              {selectedProject?.workspaceRoot ?? t('No workspace root')}
            </span>
            <label className="task-project-select">
              {t('Active project')}
              <select
                value={selectedProjectId ?? ''}
                onChange={(event) => onSelectProject(event.target.value)}
              >
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="secondary-action"
              disabled={busy || snapshot?.project.status === 'archived'}
              type="button"
              onClick={onArchiveProject}
            >
              {t('Archive project')}
            </button>
          </div>
        ) : null}
      </div>

      <form
        className="task-project-create"
        onSubmit={(event) => {
          event.preventDefault();
          if (projectName.trim() && projectWorkspaceRoot.trim()) {
            onCreateProject(
              projectName.trim(),
              projectWorkspaceRoot.trim(),
            );
            setProjectName('');
            setProjectWorkspaceRoot('');
          }
        }}
      >
        <div>
          <strong>{t('Create a local project')}</strong>
          <p>
            {t('Projects bind tasks to an existing workspace directory. No Agent is started by this action.')}
          </p>
        </div>
        <label>
          {t('Project name')}
          <input
            disabled={busy}
            required
            value={projectName}
            onChange={(event) => setProjectName(event.target.value)}
          />
        </label>
        <label>
          {t('Workspace root')}
          <input
            disabled={busy}
            placeholder="D:\\projects\\example"
            required
            value={projectWorkspaceRoot}
            onChange={(event) =>
              setProjectWorkspaceRoot(event.target.value)
            }
          />
        </label>
        <button className="primary-action" disabled={busy} type="submit">
          <Plus aria-hidden="true" />
          {t('Create project')}
        </button>
      </form>

      {snapshot ? (
        <>
          <div className="task-summary" aria-label="Project progress">
            <div>
              <span>{t('Weighted progress')}</span>
              <strong>
                {snapshot.progress.known ? `${progressPercent(snapshot)}%` : 'Unknown'}
              </strong>
              <span className="task-summary-track">
                <span style={{ width: `${progressPercent(snapshot)}%` }} />
              </span>
            </div>
            <div>
              <span>{t('Tasks')}</span>
              <strong>{snapshot.tasks.length}</strong>
            </div>
            <div>
              <span>{t('Ready to schedule')}</span>
              <strong>{snapshot.scheduledTasks.length}</strong>
            </div>
            <div>
              <span>{t('Invalid dependencies')}</span>
              <strong>{snapshot.invalidDependencies.length}</strong>
            </div>
          </div>

          <form
            className="task-create"
            onSubmit={(event) => {
              event.preventDefault();
              if (!title.trim()) {
                return;
              }
              onCreateTask({
                parentTaskId: parentTaskId || null,
                title: title.trim(),
                description: description.trim(),
                priority,
                weight,
                requiredCapabilities: requiredCapabilities
                  .split(',')
                  .map((item) => item.trim())
                  .filter(Boolean),
                permissionScope: permissionScope
                  .split(',')
                  .map((item) => item.trim())
                  .filter(Boolean),
                acceptanceGate: acceptanceGate.trim(),
              });
              setTitle('');
              setParentTaskId('');
              setDescription('');
              setRequiredCapabilities('');
            }}
          >
            <label className="task-create-title">
              {t('New task')}
              <input
                disabled={busy}
                required
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label>
              {t('Parent task')}
              <select
                disabled={busy}
                value={parentTaskId}
                onChange={(event) => setParentTaskId(event.target.value)}
              >
                <option value="">{t('No parent')}</option>
                {snapshot.tasks.map((task) => (
                  <option key={task.id} value={task.id}>
                    {task.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t('Details')}
              <input
                disabled={busy}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <label>
              {t('Priority')}
              <select
                disabled={busy}
                value={priority}
                onChange={(event) =>
                  setPriority(event.target.value as TaskPriority)
                }
              >
                <option value="low">{t('Low')}</option>
                <option value="normal">{t('Normal')}</option>
                <option value="high">{t('High')}</option>
                <option value="critical">{t('Critical')}</option>
              </select>
            </label>
            <label>
              {t('Weight')}
              <input
                disabled={busy}
                max={100}
                min={1}
                type="number"
                value={weight}
                onChange={(event) => setWeight(Number(event.target.value))}
              />
            </label>
            <label>
              {t('Required capabilities')}
              <input
                disabled={busy}
                placeholder="code.edit, test.run"
                value={requiredCapabilities}
                onChange={(event) =>
                  setRequiredCapabilities(event.target.value)
                }
              />
            </label>
            <label>
              {t('Permission scope')}
              <input
                disabled={busy}
                placeholder="workspace.read, workspace.write"
                value={permissionScope}
                onChange={(event) =>
                  setPermissionScope(event.target.value)
                }
              />
            </label>
            <label>
              {t('Acceptance gate')}
              <input
                disabled={busy}
                value={acceptanceGate}
                onChange={(event) => setAcceptanceGate(event.target.value)}
              />
            </label>
            <button className="primary-action" disabled={busy} type="submit">
              <Plus aria-hidden="true" />
              {t('Add task')}
            </button>
          </form>

          {snapshot.tasks.length > 0 ? (
            <div className="task-grid">
              {snapshot.tasks
                .slice()
                .sort(
                  (left, right) =>
                    left.createdAt.localeCompare(right.createdAt) ||
                    left.id.localeCompare(right.id),
                )
                .map((task) => (
                  <TaskCard
                    agents={agents}
                    busy={busy}
                    key={task.id}
                    snapshot={snapshot}
                    task={task}
                    executions={executionsByTask[task.id] ?? []}
                    onApprove={(evidence) =>
                      onApprove(task.id, evidence, task.revision)
                    }
                    onAssign={(agentId, reason) =>
                      onAssign(
                        task.id,
                        agentId,
                        reason,
                        task.revision,
                      )
                    }
                    onReplaceDependencies={(dependsOnTaskIds) =>
                      onReplaceDependencies(
                        task.id,
                        dependsOnTaskIds,
                        task.revision,
                      )
                    }
                    onTransition={(status) =>
                      onTransition(task.id, status, task.revision)
                    }
                    onExecute={(instruction, estimatedTokens) =>
                      onExecute(
                        task.id,
                        instruction,
                        task.revision,
                        estimatedTokens,
                      )
                    }
                  />
                ))}
            </div>
          ) : (
            <div className="environment-empty">
              <span aria-hidden="true">
                <ListTree />
              </span>
              <div>
                <strong>No tasks yet</strong>
                <p>Add a task with weight and a verifiable acceptance gate.</p>
              </div>
            </div>
          )}
        </>
      ) : projects.length > 0 ? (
        <div className="task-loading">Loading project graph…</div>
      ) : null}
    </section>
  );
}
