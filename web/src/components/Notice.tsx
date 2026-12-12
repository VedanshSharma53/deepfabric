import { errorMessage } from '../api/api';

/** Loading / error / empty states, so every page handles them the same way. */
export function Loading() {
  return <div className="notice">Loading…</div>;
}

export function ErrorNotice({ error }: { error: unknown }) {
  return <div className="notice error">{errorMessage(error)}</div>;
}

export function Empty({ text }: { text: string }) {
  return <div className="notice muted">{text}</div>;
}
