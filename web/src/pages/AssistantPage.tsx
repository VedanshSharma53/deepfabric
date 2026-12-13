import { useState } from 'react';
import {
  errorMessage,
  useGetAiInteractionsQuery,
  useGetAiStatusQuery,
  useProposeFromNoteMutation,
  useRejectAiMutation,
} from '../api/api';
import type { AiProposal } from '../api/types';
import { AiActions } from '../components/AiActions';
import { label, providerLabel, when } from '../lib/format';

const EXAMPLES = [
  'Supplier says R-101 slipped to the 22nd. Move SO-2003 to BLR.',
  'R-102 can be air-freighted, arriving on the 15th. Lotus is urgent, make it high priority.',
  'Customer of SO-2002 agreed to take it on the 22nd.',
];

/**
 * AI feature A: a planner pastes a free-text note (an email from a supplier, a call summary)
 * and gets back concrete, checked, previewed planner actions to approve.
 */
export function AssistantPage() {
  const { data: status } = useGetAiStatusQuery();
  const [note, setNote] = useState('');
  const [propose, { isLoading }] = useProposeFromNoteMutation();
  const [reject] = useRejectAiMutation();
  const [proposal, setProposal] = useState<AiProposal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);

  const submit = async () => {
    setError(null);
    setFinished(false);
    try {
      setProposal(await propose(note).unwrap());
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  const discard = async () => {
    if (proposal && !finished) await reject(proposal.interactionId);
    setProposal(null);
  };

  return (
    <>
      <div className="page-head">
        <h1>AI assist</h1>
        {status && (
          <span className="chip" title="Which reader is active. If a model fails, the built-in rules take over.">
            {status.provider === 'FALLBACK' ? 'Rules engine' : `${providerLabel(status.provider)} · ${status.model}`}
          </span>
        )}
      </div>
      {status && !status.ready && (
        <div className="notice error">
          <strong>The local model isn't ready, so the built-in rules will answer.</strong> {status.problem}
          {status.installed.length > 0 && <div className="small">Installed models: {status.installed.join(', ')}</div>}
        </div>
      )}

      <div className="panel">
        <h2>Turn a note into actions</h2>
        <p className="muted small">
          Paste what a supplier or customer told you. Suggestions are checked against live data and previewed with the
          planning engine. Nothing changes until you apply.
        </p>
        <textarea
          rows={4}
          className="note-box"
          value={note}
          maxLength={2000}
          onChange={(e) => setNote(e.target.value)}
          placeholder="e.g. R-104 is stuck at customs, now arriving the 24th. Ship SO-2007 from HYD instead."
        />
        <div className="actions">
          <button className="btn primary" disabled={note.trim().length < 3 || isLoading} onClick={submit}>
            {isLoading ? 'Reading…' : 'Suggest actions'}
          </button>
          <span className="muted small">Try:</span>
          {EXAMPLES.map((ex) => (
            <button key={ex} className="btn ghost small" onClick={() => setNote(ex)} title={ex}>
              {ex.slice(0, 28)}…
            </button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
      </div>

      {proposal && (
        <div className="panel">
          <div className="panel-head">
            <h2>Suggestions</h2>
            {!finished && (
              <button className="btn ghost small" onClick={discard}>
                Discard all
              </button>
            )}
          </div>
          <AiActions
            key={proposal.interactionId}
            interactionId={proposal.interactionId}
            actions={proposal.actions}
            onDone={() => setFinished(true)}
          />
          {proposal.unclear.length > 0 && (
            <div className="unclear">
              <strong className="small">Not turned into an action</strong>
              <ul>
                {proposal.unclear.map((u) => (
                  <li key={u} className="small muted">
                    “{u}”
                  </li>
                ))}
              </ul>
              <p className="muted small">Too vague, or not something the assistant is allowed to do (e.g. cancel, ship).</p>
            </div>
          )}
        </div>
      )}

      <AiLog />
    </>
  );
}

/** Every AI call is logged: who, which reader, prompt version, and what the person decided. */
function AiLog() {
  const { data = [] } = useGetAiInteractionsQuery();
  if (!data.length) return null;
  return (
    <div className="panel">
      <h2>AI activity log</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>When</th>
              <th>Who</th>
              <th>Feature</th>
              <th>Input</th>
              <th>Reader</th>
              <th>Decision</th>
            </tr>
          </thead>
          <tbody>
            {data.slice(0, 15).map((i) => (
              <tr key={i.id}>
                <td>{i.id}</td>
                <td className="nowrap">{when(i.createdAt)}</td>
                <td>{i.user.name}</td>
                <td className="nowrap">{label(i.feature)}</td>
                <td className="small">{i.input.note ?? `Exception #${i.input.exceptionId}`}</td>
                <td className="small nowrap">
                  {providerLabel(i.provider)} · {i.promptVersion}
                  {i.error && <div className="error">fell back: {i.error.slice(0, 60)}</div>}
                </td>
                <td>
                  <span className={`badge ai-${i.status.toLowerCase()}`}>{label(i.status)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
