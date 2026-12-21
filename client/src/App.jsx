import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, session } from './api.js';
import Home from './components/Home.jsx';
import MatchPage from './components/MatchPage.jsx';
import AuthForm from './components/AuthForm.jsx';

// ---- tiny router (pushState) ----
export function navigate(to) {
  window.history.pushState({}, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
}
function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const on = () => setPath(location.pathname);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return path;
}
export function Link({ to, children, ...rest }) {
  return (
    <a href={to} onClick={(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate(to); }} {...rest}>{children}</a>
  );
}

// ---- auth context ----
const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

export default function App() {
  const path = usePath();
  const [user, setUser] = useState(session.user);

  useEffect(() => {
    if (!session.token) return;
    api('/api/auth/me').then((d) => setUser(d.user)).catch((e) => { if (e.status === 401) { session.clear(); setUser(null); } });
  }, []);

  const login = useCallback((token, u) => { session.save(token, u); setUser(u); }, []);
  const logout = useCallback(() => { session.clear(); setUser(null); }, []);
  const auth = useMemo(() => ({ user, login, logout }), [user, login, logout]);

  // Move focus to main content on navigation (screen-reader friendly SPA routing).
  useEffect(() => { document.getElementById('main')?.focus({ preventScroll: true }); }, [path]);

  let page;
  const m = path.match(/^\/match\/([a-z0-9-]+)\/?$/);
  if (m) page = <MatchPage matchId={m[1]} />;
  else if (path === '/login') page = <AuthForm mode="login" />;
  else if (path === '/signup') page = <AuthForm mode="signup" />;
  else page = <Home />;

  return (
    <AuthCtx.Provider value={auth}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <Link to="/" className="brand" aria-label="Krikbuzz Live home">
          <span className="brand-ball" aria-hidden="true" />Krikbuzz<span className="brand-live">Live</span>
        </Link>
        <nav aria-label="Account" className="account">
          {user ? (
            <>
              <span className="who" title={user.email}>{user.name}{user.role === 'admin' && <span className="badge">admin</span>}</span>
              <button className="btn ghost sm" onClick={logout}>Log out</button>
            </>
          ) : (
            <>
              <Link to={`/login?next=${encodeURIComponent(path)}`} className="btn ghost sm">Log in</Link>
              <Link to={`/signup?next=${encodeURIComponent(path)}`} className="btn sm">Sign up</Link>
            </>
          )}
        </nav>
      </header>
      <main id="main" tabIndex={-1}>{page}</main>
    </AuthCtx.Provider>
  );
}
