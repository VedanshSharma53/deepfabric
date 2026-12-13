import { useEffect, useRef, useState } from 'react';
import { errorMessage, useSummarizeExceptionMutation } from '../api/api';
import type { AiSummary } from '../api/types';
import { providerLabel } from '../lib/format';
import { AiActions } from './AiActions';

/**
 * AI feature B: "explain this exception". What happened / current plan / next best actions.
 * The facts and the candidate actions (with engine previews) are computed by our code;
 * the AI only words the explanation and picks which candidates to recommend.
 */
export function ExplainException({ exceptionId, title, onClose }: { exceptionId: number; title: string; onClose: () => void }) {
  const [summarize, { isLoading }] = useSummarizeExceptionMutation();
  const [data, setData] = useState<AiSummary | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Ask once per exception (React's dev double-run of effects would otherwise log two AI calls).
  const asked = useRef<number | null>(null);
  useEffect(() => {
    if (asked.current === exceptionId) return;
    asked.current = exceptionId;
    summarize(exceptionId)
      .unwrap()
      .then(setData)
      .catch((e) => setError(errorMessage(e)));
  }, [exceptionId, summarize]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const recommendedIds = data?.recommended.map((r) => r.candidateId) ?? [];
  const recommendedActions = data ? data.actions.filter((a) => recommendedIds.includes(a.id)) : [];
  const notes = Object.fromEntries((data?.recommended ?? []).map((r) => [r.candidateId, r.why]));

  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide" role="dialog" aria-label={title}>
        <h2>{title}</h2>
        <div className="modal-body">
          {isLoading && <p className="muted">Looking at the plan…</p>}
          {error && <p className="error">{error}</p>}
          {data && (
            <>
              <h3>What happened</h3>
              <p>{data.whatHappened}</p>
              <h3>Current plan</h3>
              <p>{data.currentPlan}</p>
              <h3>Next best actions</h3>
              {recommendedActions.length ? (
                <AiActions
                  interactionId={data.interactionId}
                  actions={recommendedActions}
                  initiallySelected={[]}
                  fromNote={false}
                  notes={notes}
                />
              ) : (
                <p className="muted">
                  No planner action fixes this with the current supply. It needs new stock: create or expedite a receipt on
                  the Supply page.
                </p>
              )}
              <p className="muted small">
                Written by {data.provider === 'FALLBACK' ? 'the rules engine' : providerLabel(data.provider)} from live plan data. Previews come from
                the planning engine.
              </p>
            </>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
