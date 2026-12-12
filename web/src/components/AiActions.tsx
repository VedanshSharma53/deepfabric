import { useState } from 'react';
import { errorMessage, useApplyAiMutation } from '../api/api';
import type { AiAction, AiApplyResult, PreviewChange } from '../api/types';
import { label } from '../lib/format';

/**
 * The human-in-the-loop part of both AI features: every suggestion shows WHY (the note's words),
 * HOW SURE, whether the server accepted it, and WHAT THE ENGINE SAYS WILL HAPPEN. Nothing runs
 * until the planner ticks it and presses Apply. Apply calls the same services as the buttons.
 */
export function AiActions(props: {
  interactionId: number;
  actions: AiAction[];
  /** Ids to tick at the start (e.g. the AI's recommendations). Default: valid + confidence ≥ 70%. */
  initiallySelected?: number[];
  /** Extra line under each action, keyed by id (e.g. the AI's "why"). */
  notes?: Record<number, string>;
  /** Show the note's words + confidence. Off for system-built candidates (nothing was "read"). */
  fromNote?: boolean;
  onDone?: (r: AiApplyResult) => void;
}) {
  const { actions, interactionId } = props;
  const [selected, setSelected] = useState<number[]>(
    props.initiallySelected ?? actions.filter((a) => a.valid && a.confidence >= 0.7).map((a) => a.id),
  );
  const [apply, { isLoading }] = useApplyAiMutation();
  const [result, setResult] = useState<AiApplyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const toggle = (id: number) =>
    setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const submit = async () => {
    setError(null);
    try {
      const r = await apply({ interactionId, actionIds: selected }).unwrap();
      setResult(r);
      props.onDone?.(r);
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  if (!actions.length) return <p className="muted">No actions to suggest.</p>;
  const done = result !== null;

  return (
    <div className="ai-actions">
      {actions.map((a) => {
        const outcome = result?.results.find((r) => r.id === a.id);
        return (
          <label key={a.id} className={`ai-action ${a.valid ? '' : 'invalid'}`}>
            <input
              type="checkbox"
              disabled={!a.valid || done}
              checked={selected.includes(a.id)}
              onChange={() => toggle(a.id)}
            />
            <div className="ai-action-body">
              <div className="ai-action-head">
                <span className="chip">{label(a.type)}</span>
                <strong>{a.description}</strong>
                {props.fromNote !== false && <Confidence value={a.confidence} />}
              </div>
              {props.fromNote !== false && <div className="muted small">“{a.evidence}”</div>}
              {props.notes?.[a.id] && <div className="small ai-why">{props.notes[a.id]}</div>}
              {!a.valid && <div className="error small">Not possible: {a.problem}</div>}
              {a.valid && <Preview changes={a.preview} />}
              {outcome && (
                <div className={`small ${outcome.ok ? 'good' : 'error'}`}>
                  {outcome.ok ? '✓ Applied' : `✗ ${outcome.message}`}
                </div>
              )}
            </div>
          </label>
        );
      })}
      {error && <p className="error">{error}</p>}
      {!done && (
        <div className="actions">
          <button className="btn primary" disabled={!selected.length || isLoading} onClick={submit}>
            {isLoading ? 'Applying…' : `Apply selected (${selected.length})`}
          </button>
          <span className="muted small">Each action is checked again against live data when applied.</span>
        </div>
      )}
    </div>
  );
}

function Confidence({ value }: { value: number }) {
  const pct = Math.round(value * 100);
  const cls = pct >= 80 ? 'good' : pct >= 60 ? 'warn-text' : 'error';
  return <span className={`small ${cls}`} title="How sure the reader is that the note asks for this">{pct}% sure</span>;
}

/** Engine dry-run: which order lines change and how. */
function Preview({ changes }: { changes: PreviewChange[] }) {
  if (!changes.length) return <div className="muted small">Preview: no promise changes.</div>;
  const show = (s: PreviewChange['before']) => (s.promised ? s.promised : `${s.backordered} short`);
  return (
    <table className="preview">
      <tbody>
        {changes.map((c) => {
          const better = score(c.after) > score(c.before);
          const worse = score(c.after) < score(c.before);
          return (
            <tr key={`${c.orderNumber}-${c.lineNo}`}>
              <td className="nowrap">{c.orderNumber} · line {c.lineNo}</td>
              <td className="nowrap">{show(c.before)}</td>
              <td>→</td>
              <td className={`nowrap ${better ? 'good' : worse ? 'late' : ''}`}>{show(c.after)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Higher = better for the customer: fewer units short, then an earlier date. */
function score(s: PreviewChange['before']) {
  return -s.backordered * 1e9 - (s.promised ? Date.parse(s.promised) / 1e5 : 1e8);
}
