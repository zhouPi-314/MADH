import type {
  AgentRecord,
  DecisionCandidate,
  DecisionRecord,
  DecisionRequest,
  DecisionStrategyName,
  DecisionVote,
} from '@madh/contracts';
import {
  BadgeCheck,
  CircleAlert,
  Plus,
  Scale,
  Sparkles,
  Trash2,
  Vote,
} from 'lucide-react';
import { useState } from 'react';

import { useUiSettings } from './i18n';
import {
  buildDecisionVotes,
  type DecisionVoteDraft,
} from './decision-state';

interface CandidateDraft {
  id: string;
  title: string;
  description: string;
  evidenceScore: number;
  risk: number;
  estimatedCostUsd: string;
  estimatedDurationMinutes: string;
}

interface DecisionPanelProps {
  decisions: DecisionRecord[];
  agents: AgentRecord[];
  projectId: string | null;
  busy: boolean;
  onCreate: (request: DecisionRequest) => void;
  onOverride: (
    decisionId: string,
    candidateId: string | null,
    reason: string,
  ) => void;
}

function candidateDraft(index: number): CandidateDraft {
  return {
    id: `candidate.${index}`,
    title: '',
    description: '',
    evidenceScore: 50,
    risk: 30,
    estimatedCostUsd: '',
    estimatedDurationMinutes: '',
  };
}

function toCandidate(draft: CandidateDraft): DecisionCandidate {
  return {
    id: draft.id,
    title: draft.title.trim(),
    description: draft.description.trim(),
    evidenceScore: Math.max(0, Math.min(100, Math.round(draft.evidenceScore))),
    risk: Math.max(0, Math.min(100, Math.round(draft.risk))),
    estimatedCostUsd:
      draft.estimatedCostUsd.trim() === ''
        ? null
        : Number(draft.estimatedCostUsd),
    estimatedDurationMs:
      draft.estimatedDurationMinutes.trim() === ''
        ? null
        : Math.round(Number(draft.estimatedDurationMinutes) * 60_000),
  };
}

function DecisionCard({
  decision,
  busy,
  onOverride,
}: {
  decision: DecisionRecord;
  busy: boolean;
  onOverride: (
    candidateId: string | null,
    reason: string,
  ) => void;
}) {
  const { t } = useUiSettings();
  const [candidateId, setCandidateId] = useState(
    decision.override?.selectedCandidateId ??
      decision.result.selectedCandidateId ??
      '',
  );
  const [reason, setReason] = useState('Human policy decision override.');
  const selectedName =
    decision.candidates.find(
      (candidate) =>
        candidate.id === decision.result.selectedCandidateId,
    )?.title ?? decision.result.selectedCandidateId ?? 'None';

  return (
    <article className={`decision-card decision-card-${decision.status}`}>
      <div className="decision-card-heading">
        <div>
          <span className="decision-strategy">
            {decision.strategy} → {decision.strategyUsed}
          </span>
          <h3>{decision.question}</h3>
        </div>
        <span className={`decision-state decision-state-${decision.status}`}>
          {decision.status}
        </span>
      </div>
      <div className="decision-result">
        <Scale aria-hidden="true" />
        <div>
          <span>{t('Machine selection')}</span>
          <strong>{selectedName}</strong>
          <p>{decision.result.rationale}</p>
        </div>
        <span>{Math.round(decision.result.confidence * 100)}%</span>
      </div>
      {decision.result.degradedToBaseline ? (
        <p className="decision-warning">
          <CircleAlert aria-hidden="true" />
          {t('No trained model; deterministic baseline used.')}
        </p>
      ) : null}
      <details className="decision-details">
        <summary>
          <Sparkles aria-hidden="true" />
          {t('Metrics and dissent')}
        </summary>
        <div className="decision-metrics">
          {decision.result.metrics.map((metric) => (
            <div key={metric.candidateId}>
              <strong>{metric.candidateId}</strong>
              <span>
                {t('score')} {metric.baselineScore} · {t('vote weight')}{' '}
                {metric.voteWeight}
              </span>
              <small>{metric.reasons.join(' · ')}</small>
            </div>
          ))}
        </div>
        {decision.result.dissent.length > 0 ? (
          <ul className="decision-dissent">
            {decision.result.dissent.map((vote) => (
              <li key={`${vote.round}-${vote.agentId}`}>
                {vote.agentId}: {vote.rationale}
              </li>
            ))}
          </ul>
        ) : (
          <p className="decision-empty">{t('No recorded dissent.')}</p>
        )}
      </details>
      {decision.override ? (
        <div className="decision-override-record">
          <BadgeCheck aria-hidden="true" />
          <span>
            {t('Human override')}: {decision.override.selectedCandidateId} ·{' '}
            {decision.override.reason}
          </span>
        </div>
      ) : (
        <form
          className="decision-override"
          onSubmit={(event) => {
            event.preventDefault();
            onOverride(candidateId || null, reason.trim());
          }}
        >
          <label>
            {t('Override selection')}
            <select
              value={candidateId}
              onChange={(event) => setCandidateId(event.target.value)}
            >
              <option value="">{t('No candidate')}</option>
              {decision.candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>
                  {candidate.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t('Override reason')}
            <input
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <button
            className="secondary-action"
            disabled={busy || reason.trim().length === 0}
            type="submit"
          >
            {t('Apply human override')}
          </button>
        </form>
      )}
    </article>
  );
}

export function DecisionPanel({
  decisions,
  agents,
  projectId,
  busy,
  onCreate,
  onOverride,
}: DecisionPanelProps) {
  const { t } = useUiSettings();
  const [question, setQuestion] = useState('');
  const [strategy, setStrategy] =
    useState<DecisionStrategyName>('centralized');
  const [candidates, setCandidates] = useState<CandidateDraft[]>([
    candidateDraft(1),
    candidateDraft(2),
  ]);
  const [votes, setVotes] = useState<DecisionVoteDraft[]>([]);
  const [maxRisk, setMaxRisk] = useState('80');
  const [maxRounds, setMaxRounds] = useState(3);

  function updateCandidate(
    index: number,
    patch: Partial<CandidateDraft>,
  ) {
    setCandidates((current) =>
      current.map((candidate, candidateIndex) =>
        candidateIndex === index
          ? { ...candidate, ...patch }
          : candidate,
      ),
    );
  }

  function addVote() {
    const agentId = agents[0]?.id ?? '';
    setVotes((current) => [
      ...current,
      {
        agentId,
        candidateId: candidates[0]?.id ?? '',
        confidence: 1,
        rationale: 'Evidence supports this candidate.',
      },
    ]);
  }

  return (
    <section className="panel decision-panel" id="decisions">
      <div className="panel-heading">
        <div>
          <p className="eyebrow eyebrow-with-icon">
            <Scale aria-hidden="true" />
            {t('DECISION STRATEGIES')}
          </p>
          <h2>{t('Decide with replayable evidence')}</h2>
          <p className="panel-intro">
            {t('Centralized rules, bounded voting, honest prediction fallback, and adaptive routing.')}
          </p>
        </div>
      </div>

      <form
        className="decision-create"
        onSubmit={(event) => {
          event.preventDefault();
          const parsedCandidates = candidates.map(toCandidate);
          const parsedVotes: DecisionVote[] = buildDecisionVotes(votes);
          onCreate({
            projectId,
            taskId: null,
            question: question.trim(),
            strategy,
            candidates: parsedCandidates,
            votes: parsedVotes,
            constraints: {
              maxRisk:
                maxRisk.trim() === ''
                  ? null
                  : Math.max(0, Math.min(100, Number(maxRisk))),
              maxCostUsd: null,
              maxDurationMs: null,
              votingMaxRounds: maxRounds,
            },
          });
        }}
      >
        <div className="decision-create-heading">
          <strong>{t('New decision')}</strong>
          <label>
            {t('Strategy')}
            <select
              value={strategy}
              onChange={(event) =>
                setStrategy(event.target.value as DecisionStrategyName)
              }
            >
              <option value="centralized">centralized</option>
              <option value="voting">voting</option>
              <option value="predictive">predictive</option>
              <option value="adaptive">adaptive</option>
            </select>
          </label>
        </div>
        <label className="decision-question">
          {t('Decision question')}
          <input
            required
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />
        </label>

        <div className="decision-candidates">
          {candidates.map((candidate, index) => (
            <div className="decision-candidate" key={candidate.id}>
              <label>
                {t('Candidate ID')}
                <input
                  required
                  value={candidate.id}
                  onChange={(event) =>
                    updateCandidate(index, { id: event.target.value })
                  }
                />
              </label>
              <label>
                {t('Title')}
                <input
                  required
                  value={candidate.title}
                  onChange={(event) =>
                    updateCandidate(index, { title: event.target.value })
                  }
                />
              </label>
              <label>
                {t('Evidence score')}
                <input
                  max={100}
                  min={0}
                  type="number"
                  value={candidate.evidenceScore}
                  onChange={(event) =>
                    updateCandidate(index, {
                      evidenceScore: Number(event.target.value),
                    })
                  }
                />
              </label>
              <label>
                {t('Risk')}
                <input
                  max={100}
                  min={0}
                  type="number"
                  value={candidate.risk}
                  onChange={(event) =>
                    updateCandidate(index, {
                      risk: Number(event.target.value),
                    })
                  }
                />
              </label>
              <label>
                {t('Cost USD')}
                <input
                  min={0}
                  placeholder={t('unknown')}
                  step="0.01"
                  type="number"
                  value={candidate.estimatedCostUsd}
                  onChange={(event) =>
                    updateCandidate(index, {
                      estimatedCostUsd: event.target.value,
                    })
                  }
                />
              </label>
              <label>
                {t('Duration minutes')}
                <input
                  min={0}
                  placeholder={t('unknown')}
                  type="number"
                  value={candidate.estimatedDurationMinutes}
                  onChange={(event) =>
                    updateCandidate(index, {
                      estimatedDurationMinutes: event.target.value,
                    })
                  }
                />
              </label>
              <button
                aria-label={t('Remove candidate')}
                className="icon-action"
                disabled={candidates.length === 1}
                type="button"
                onClick={() =>
                  setCandidates((current) =>
                    current.filter(
                      (_candidate, candidateIndex) =>
                        candidateIndex !== index,
                    ),
                  )
                }
              >
                <Trash2 aria-hidden="true" />
              </button>
            </div>
          ))}
          <button
            className="secondary-action"
            type="button"
            onClick={() =>
              setCandidates((current) => [
                ...current,
                candidateDraft(current.length + 1),
              ])
            }
          >
            <Plus aria-hidden="true" />
            {t('Add candidate')}
          </button>
        </div>

        <div className="decision-constraints">
          <label>
            {t('Maximum risk')}
            <input
              max={100}
              min={0}
              type="number"
              value={maxRisk}
              onChange={(event) => setMaxRisk(event.target.value)}
            />
          </label>
          <label>
            {t('Maximum voting rounds')}
            <input
              max={5}
              min={1}
              type="number"
              value={maxRounds}
              onChange={(event) =>
                setMaxRounds(
                  Math.max(1, Math.min(5, Number(event.target.value))),
                )
              }
            />
          </label>
        </div>

        {agents.length > 0 ? (
          <div className="decision-votes">
            <div>
              <strong>
                <Vote aria-hidden="true" />
                {t('Votes')}
              </strong>
              <button
                className="secondary-action"
                type="button"
                onClick={addVote}
              >
                <Plus aria-hidden="true" />
                {t('Add vote')}
              </button>
            </div>
            {votes.map((vote, index) => (
              <div className="decision-vote" key={index}>
                <select
                  aria-label={t('Agent')}
                  value={vote.agentId}
                  onChange={(event) =>
                    setVotes((current) =>
                      current.map((item, voteIndex) =>
                        voteIndex === index
                          ? { ...item, agentId: event.target.value }
                          : item,
                      ),
                    )
                  }
                >
                  {agents.map((agent) => (
                    <option key={agent.id} value={agent.id}>
                      {agent.displayName}
                    </option>
                  ))}
                </select>
                <select
                  aria-label={t('Candidate')}
                  value={vote.candidateId}
                  onChange={(event) =>
                    setVotes((current) =>
                      current.map((item, voteIndex) =>
                        voteIndex === index
                          ? { ...item, candidateId: event.target.value }
                          : item,
                      ),
                    )
                  }
                >
                  {candidates.map((candidate) => (
                    <option key={candidate.id} value={candidate.id}>
                      {candidate.title || candidate.id}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={t('Confidence')}
                  max={1}
                  min={0}
                  step="0.1"
                  type="number"
                  value={vote.confidence}
                  onChange={(event) =>
                    setVotes((current) =>
                      current.map((item, voteIndex) =>
                        voteIndex === index
                          ? {
                              ...item,
                              confidence: Number(event.target.value),
                            }
                          : item,
                      ),
                    )
                  }
                />
                <input
                  aria-label={t('Vote rationale')}
                  value={vote.rationale}
                  onChange={(event) =>
                    setVotes((current) =>
                      current.map((item, voteIndex) =>
                        voteIndex === index
                          ? { ...item, rationale: event.target.value }
                          : item,
                      ),
                    )
                  }
                />
                <button
                  aria-label={t('Remove vote')}
                  className="icon-action"
                  type="button"
                  onClick={() =>
                    setVotes((current) =>
                      current.filter(
                        (_item, voteIndex) => voteIndex !== index,
                      ),
                    )
                  }
                >
                  <Trash2 aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        ) : null}

        <button
          className="primary-action"
          disabled={
            busy ||
            question.trim().length === 0 ||
            candidates.some((candidate) => !candidate.title.trim())
          }
          type="submit"
        >
          <Scale aria-hidden="true" />
          {t('Evaluate decision')}
        </button>
      </form>

      <div className="decision-history">
        {decisions.length === 0 ? (
          <p className="decision-empty">{t('No decisions recorded yet.')}</p>
        ) : (
          decisions.map((decision) => (
            <DecisionCard
              busy={busy}
              decision={decision}
              key={decision.id}
              onOverride={(candidateId, reason) =>
                onOverride(decision.id, candidateId, reason)
              }
            />
          ))
        )}
      </div>
    </section>
  );
}
