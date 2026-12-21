import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { Link, useAuth } from '../App.jsx';

const MAX = 280;

export default function Chat({ matchId, messages }) {
  const { user } = useAuth();
  const [text, setText] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const listRef = useRef(null);
  const stick = useRef(true);

  // Auto-scroll only if the reader is already at the bottom.
  useEffect(() => {
    const el = listRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages.length]);

  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/matches/${matchId}/chat`, { method: 'POST', body: { text } });
      setText('');
      stick.current = true;
    } catch (err) {
      if (err.status === 429) setError(`Slow down: 5 messages per 10 seconds. Try again in ${Math.ceil((err.body?.error?.retryAfterMs ?? 2000) / 1000)}s.`);
      else if (err.status === 422) setError('That message was blocked by moderation. Keep it about the cricket.');
      else setError(err.message);
    } finally { setBusy(false); }
  };

  return (
    <div className="chat">
      <ol className="chat-list" ref={listRef} aria-label="Fan chat messages" aria-live="polite" aria-relevant="additions"
        onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}>
        {messages.length === 0 && <li className="muted empty-chat">No messages yet. Say hello!</li>}
        {messages.map((m) => (
          <li key={m.id} className={m.userId === user?.id ? 'me' : ''}>
            <span className="chat-name">{m.name}</span>
            <span className="chat-text">{m.text}</span>
            <time className="chat-time" dateTime={new Date(m.ts).toISOString()}>{new Date(m.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
          </li>
        ))}
      </ol>
      {user ? (
        <form className="chat-form" onSubmit={send}>
          <label htmlFor="chat-input" className="sr-only">Message</label>
          <input id="chat-input" value={text} onChange={(e) => setText(e.target.value.slice(0, MAX))} placeholder="Say something about the match…" autoComplete="off" aria-describedby="chat-count" />
          <span id="chat-count" className="count" aria-live="off">{text.length}/{MAX}</span>
          <button className="btn" disabled={busy || !text.trim()}>Send</button>
        </form>
      ) : <p className="muted"><Link to={`/login?next=/match/${matchId}%23chat`}>Log in</Link> to chat.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
