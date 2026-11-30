import type {
  CollaborationSnapshot,
  InterventionAction,
} from '@madh/contracts';
import {
  ArrowRightLeft,
  Bot,
  CircleAlert,
  MessageSquareText,
  Pause,
  Play,
  Send,
  ShieldAlert,
  Square,
  Waypoints,
} from 'lucide-react';
import { useState } from 'react';
import { useUiSettings } from './i18n';

interface CollaborationPanelProps {
  snapshot: CollaborationSnapshot | null;
  streamState: 'connecting' | 'live' | 'reconnecting' | 'error';
  busy: boolean;
  onSendMessage: (content: string, taskId: string | null) => void;
  onHandoff: (taskId: string, toAgentId: string, reason: string) => void;
  onIntervention: (
    taskId: string,
    action: InterventionAction,
    reason: string,
  ) => void;
}

const sourceLabels = {
  user: 'You',
  agent: 'Agent',
  system: 'System',
} as const;

const taskStatusLabels = {
  running: 'Running',
  blocked: 'Blocked',
  review: 'Review',
} as const;

export function CollaborationPanel({
  snapshot,
  streamState,
  busy,
  onSendMessage,
  onHandoff,
  onIntervention,
}: CollaborationPanelProps) {
  const { t } = useUiSettings();
  const [message, setMessage] = useState('');
  const [messageTaskId, setMessageTaskId] = useState('');
  const [handoffTaskId, setHandoffTaskId] = useState('');
  const [handoffAgentId, setHandoffAgentId] = useState('');
  const [handoffReason, setHandoffReason] = useState(
    'Continue this task with the selected Agent.',
  );
  const [interventionReason, setInterventionReason] = useState(
    'User intervention from the collaboration center.',
  );

  if (!snapshot) {
    return (
      <section className="panel collaboration-panel" id="collaboration">
        <div className="panel-heading">
          <div>
            <p className="eyebrow eyebrow-with-icon">
              <MessageSquareText aria-hidden="true" />
              {t('COLLABORATION CENTER')}
            </p>
            <h2>{t('Evidence-backed multi-Agent workspace')}</h2>
          </div>
        </div>
        <div className="task-loading">{t('Select a project to open collaboration.')}</div>
      </section>
    );
  }

  const pending = snapshot.tasks.filter(
    (task) =>
      task.status === 'running' ||
      snapshot.pendingTaskIds.includes(task.id),
  );
  const agentTasks = (agentId: string) =>
    snapshot.tasks.filter(
      (task) =>
        task.assignment.agentId === agentId &&
        ['assigned', 'running', 'blocked', 'review'].includes(task.status),
    );
  const edgeName = (id: string) =>
    snapshot.agents.find((agent) => agent.id === id)?.displayName ??
    snapshot.tasks.find((task) => task.id === id)?.title ??
    id;

  return (
    <section className="panel collaboration-panel" id="collaboration">
      <div className="panel-heading collaboration-heading">
        <div>
          <p className="eyebrow eyebrow-with-icon">
            <MessageSquareText aria-hidden="true" />
            {t('COLLABORATION CENTER')}
          </p>
          <h2>{snapshot.project.name}</h2>
          <p className="panel-intro">
            {t('Actual local events, explicit user messages, and verifiable intervention results.')}
          </p>
        </div>
        <span className={`collaboration-stream stream-${streamState}`}>
          <span aria-hidden="true" />
          {streamState}
        </span>
      </div>

      <div className="collaboration-workspace">
        <aside className="collaboration-members">
          <h3>
            <Bot aria-hidden="true" />
            {t('Agent members')}
          </h3>
          {snapshot.agents.length === 0 ? (
            <p>{t('No registered Agents.')}</p>
          ) : (
            snapshot.agents.map((agent) => {
              const current = agentTasks(agent.id);
              return (
                <article className="collaboration-member" key={agent.id}>
                  <strong>{agent.displayName}</strong>
                  <span className={`member-health health-${agent.health}`}>
                    {agent.health} · {agent.verificationLevel}
                  </span>
                  <small>
                    {current.length > 0
                      ? current.map((task) => task.title).join(', ')
                      : t('No current task')}
                  </small>
                </article>
              );
            })
          )}
        </aside>

        <div className="collaboration-conversation">
          <div className="collaboration-messages">
            {snapshot.messages.length === 0 ? (
              <p className="collaboration-empty">{t('No project messages yet.')}</p>
            ) : (
              snapshot.messages.slice(-100).map((item) => (
                <article
                  className={`collaboration-message message-${item.sourceType}`}
                  key={item.eventId}
                >
                  <div>
                    <strong>
                      {item.sourceType === 'agent' && item.authorAgentId
                        ? snapshot.agents.find(
                            (agent) => agent.id === item.authorAgentId,
                          )?.displayName ?? item.authorAgentId
                        : sourceLabels[item.sourceType]}
                    </strong>
                    <span>{item.messageType}</span>
                    <time dateTime={item.timestamp}>
                      #{item.eventId}
                    </time>
                  </div>
                  <p>{item.content}</p>
                </article>
              ))
            )}
          </div>

          <form
            className="collaboration-composer"
            onSubmit={(event) => {
              event.preventDefault();
              if (!message.trim()) {
                return;
              }
              onSendMessage(message.trim(), messageTaskId || null);
              setMessage('');
            }}
          >
            <label>
              {t('Message')}
              <textarea
                disabled={busy}
                rows={3}
                value={message}
                onChange={(event) => setMessage(event.target.value)}
              />
            </label>
            <label>
              {t('Task')}
              <select
                disabled={busy}
                value={messageTaskId}
                onChange={(event) => setMessageTaskId(event.target.value)}
              >
                <option value="">{t('Project-wide')}</option>
                {snapshot.tasks.map((task) => (
                  <option key={task.id} value={task.id}>
                    {task.title}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="primary-action"
              disabled={busy || message.trim().length === 0}
              type="submit"
            >
              <Send aria-hidden="true" />
              {t('Send message')}
            </button>
          </form>
        </div>

        <aside className="collaboration-status">
          <h3>
            <ShieldAlert aria-hidden="true" />
            {t('Needs attention')}
          </h3>
          <label className="collaboration-intervention-reason">
            {t('Intervention reason')}
            <input
              disabled={busy}
              value={interventionReason}
              onChange={(event) => setInterventionReason(event.target.value)}
            />
          </label>
          {pending.length === 0 ? (
            <p>{t('No blocked or review tasks.')}</p>
          ) : (
            pending.map((task) => (
              <article className="collaboration-pending" key={task.id}>
                <strong>{task.title}</strong>
                <span>
                  {t(
                    taskStatusLabels[
                      task.status as keyof typeof taskStatusLabels
                    ] ?? task.status,
                  )}
                </span>
                <div>
                  {task.status === 'blocked' ? (
                    <button
                      disabled={busy}
                      type="button"
                      onClick={() =>
                        onIntervention(
                          task.id,
                          'resume',
                          interventionReason,
                        )
                      }
                    >
                      <Play aria-hidden="true" />
                      {t('Resume')}
                    </button>
                  ) : task.status === 'running' ? (
                    <button
                      disabled={busy}
                      type="button"
                      onClick={() =>
                        onIntervention(
                          task.id,
                          'pause',
                          interventionReason,
                        )
                      }
                    >
                      <Pause aria-hidden="true" />
                      {t('Pause')}
                    </button>
                  ) : null}
                  <button
                    disabled={busy}
                    type="button"
                    onClick={() =>
                      onIntervention(
                        task.id,
                        'cancel',
                        interventionReason,
                      )
                    }
                  >
                    <Square aria-hidden="true" />
                    {t('Cancel')}
                  </button>
                </div>
              </article>
            ))
          )}

          <form
            className="collaboration-handoff"
            onSubmit={(event) => {
              event.preventDefault();
              if (handoffTaskId && handoffAgentId && handoffReason.trim()) {
                onHandoff(
                  handoffTaskId,
                  handoffAgentId,
                  handoffReason.trim(),
                );
              }
            }}
          >
            <h3>
              <ArrowRightLeft aria-hidden="true" />
              {t('Request handoff')}
            </h3>
            <select
              disabled={busy}
              value={handoffTaskId}
              onChange={(event) => setHandoffTaskId(event.target.value)}
            >
              <option value="">{t('Select task')}</option>
              {snapshot.tasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {task.title}
                </option>
              ))}
            </select>
            <select
              disabled={busy}
              value={handoffAgentId}
              onChange={(event) => setHandoffAgentId(event.target.value)}
            >
              <option value="">{t('Select Agent')}</option>
              {snapshot.agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.displayName}
                </option>
              ))}
            </select>
            <input
              disabled={busy}
              value={handoffReason}
              onChange={(event) => setHandoffReason(event.target.value)}
            />
            <button
              className="secondary-action"
              disabled={
                busy ||
                !handoffTaskId ||
                !handoffAgentId ||
                !handoffReason.trim()
              }
              type="submit"
            >
              {t('Request handoff')}
            </button>
          </form>
        </aside>
      </div>

      <div className="collaboration-graph">
        <h3>
          <Waypoints aria-hidden="true" />
          {t('Relationship projection')}
        </h3>
        {snapshot.graphEdges.length === 0 ? (
          <p>{t('No assignments, dependencies, or handoffs.')}</p>
        ) : (
          snapshot.graphEdges.slice(0, 40).map((edge, index) => (
            <div key={`${edge.kind}-${edge.fromId}-${edge.toId}-${index}`}>
              <span>{edge.kind}</span>
              <strong>{edgeName(edge.fromId)}</strong>
              <CircleAlert aria-hidden="true" />
              <strong>{edgeName(edge.toId)}</strong>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
