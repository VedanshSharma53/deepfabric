import { NavLink, Outlet } from 'react-router-dom';
import { useGetExceptionSummaryQuery, useGetPlanCheckQuery, useGetUsersQuery } from '../api/api';
import { useAppDispatch, useAppSelector } from '../app/hooks';
import { setUser } from '../features/session/sessionSlice';

/** The frame around every page: top bar with navigation, plan health and the "acting as" switcher. */
export function Layout() {
  const dispatch = useAppDispatch();
  const userId = useAppSelector((s) => s.session.userId);
  const { data: users = [] } = useGetUsersQuery();
  const { data: summary = [] } = useGetExceptionSummaryQuery(undefined, { skip: !userId });
  const { data: check } = useGetPlanCheckQuery(undefined, { skip: !userId });

  const openCount = summary.filter((s) => s.status === 'OPEN').reduce((n, s) => n + s.count, 0);
  const me = users.find((u) => u.id === userId);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">◎</span> Control Tower
        </div>
        <nav>
          <NavLink to="/orders">Orders</NavLink>
          <NavLink to="/exceptions">
            Exceptions {openCount > 0 && <span className="count">{openCount}</span>}
          </NavLink>
          <NavLink to="/supply">Supply</NavLink>
          <NavLink to="/catalog">Catalog</NavLink>
          <NavLink to="/assistant">AI assist</NavLink>
        </nav>
        <div className="spacer" />
        {check && (
          <span className={`plan-check ${check.ok ? 'ok' : 'bad'}`} title={check.mismatches.join('\n') || 'Stored plan = engine output'}>
            {check.ok ? '✓ Plan in sync' : `⚠ ${check.mismatches.length} plan mismatches`}
          </span>
        )}
        <label className="acting-as">
          Acting as
          <select value={userId ?? ''} onChange={(e) => dispatch(setUser(Number(e.target.value)))}>
            {!me && <option value="">Choose…</option>}
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </label>
      </header>
      <main className="content">
        {userId && me ? <Outlet /> : <div className="notice">Choose who you are acting as (top right) to start.</div>}
      </main>
    </div>
  );
}
