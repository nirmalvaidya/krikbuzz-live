import { useState } from 'react';
import { api } from '../api.js';
import { Link, navigate, useAuth } from '../App.jsx';

export default function AuthForm({ mode }) {
  const { login } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const isSignup = mode === 'signup';
  const next = new URLSearchParams(location.search).get('next') || '/match/demo';
  const safeNext = next.startsWith('/') && !next.startsWith('//') && !/^\/(login|signup)/.test(next) ? next : '/match/demo';

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = isSignup ? form : { email: form.email, password: form.password };
      const d = await api(`/api/auth/${isSignup ? 'signup' : 'login'}`, { method: 'POST', body });
      login(d.token, d.user);
      navigate(safeNext);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  return (
    <section className="card auth" aria-labelledby="auth-title">
      <h1 id="auth-title">{isSignup ? 'Join the match' : 'Welcome back'}</h1>
      <p className="muted">{isSignup ? 'Predict overs, climb the leaderboard and chat with fans.' : 'Log in to predict and chat.'}</p>
      <form onSubmit={submit} noValidate>
        {isSignup && (
          <label>Name
            <input value={form.name} onChange={set('name')} autoComplete="nickname" required maxLength={60} />
          </label>
        )}
        <label>Email
          <input type="email" value={form.email} onChange={set('email')} autoComplete="email" required />
        </label>
        <label>Password
          <input type="password" value={form.password} onChange={set('password')} autoComplete={isSignup ? 'new-password' : 'current-password'} required minLength={8} aria-describedby={isSignup ? 'pw-hint' : undefined} />
        </label>
        {isSignup && <p id="pw-hint" className="hint">At least 8 characters.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn block" disabled={busy}>{busy ? 'Please wait…' : isSignup ? 'Create account' : 'Log in'}</button>
      </form>
      <p className="muted small">
        {isSignup ? <>Have an account? <Link to={`/login?next=${encodeURIComponent(safeNext)}`}>Log in</Link></> : <>New here? <Link to={`/signup?next=${encodeURIComponent(safeNext)}`}>Create an account</Link></>}
      </p>
    </section>
  );
}
