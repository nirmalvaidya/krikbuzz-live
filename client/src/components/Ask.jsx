import { useRef, useState } from 'react';
import { api } from '../api.js';

const SUGGESTIONS = ['Who is the top scorer?', 'Best bowler so far?', 'What is the required run rate?', 'Who is batting now?', 'Last wicket?'];
const SOURCE = { rules: 'From the scorecard', ai: 'AI, fact-checked', refusal: "Not in the match data" };

const Recognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null;

export default function Ask({ matchId }) {
  const [q, setQ] = useState('');
  const [items, setItems] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [listening, setListening] = useState(false);
  const inputRef = useRef(null);

  const ask = async (question) => {
    const text = question.trim();
    if (!text) return;
    setBusy(true);
    setError(null);
    try {
      const d = await api(`/api/matches/${matchId}/ask`, { method: 'POST', body: { question: text } });
      setItems((xs) => [{ q: text, ...d, id: Date.now() }, ...xs].slice(0, 20));
      setQ('');
    } catch (e) {
      setError(e.status === 429 ? 'Too many questions. Try again in a minute.' : e.message);
    } finally { setBusy(false); }
  };

  // Bonus: voice "Ask the match" (Web Speech API; Chrome/Edge/Safari).
  const listen = () => {
    if (!Recognition) return;
    const rec = new Recognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.onresult = (e) => { const t = e.results[0][0].transcript; setQ(t); ask(t); };
    rec.onerror = (e) => setError(e.error === 'not-allowed' ? 'Microphone permission denied.' : 'Could not hear that, try again.');
    rec.onend = () => setListening(false);
    setListening(true);
    rec.start();
  };

  return (
    <div className="ask">
      <form className="ask-form" onSubmit={(e) => { e.preventDefault(); ask(q); }}>
        <label htmlFor="ask-input" className="sr-only">Ask a question about this match</label>
        <input id="ask-input" ref={inputRef} value={q} onChange={(e) => setQ(e.target.value.slice(0, 300))} placeholder="Ask the match… e.g. who is the top scorer?" autoComplete="off" />
        {Recognition && (
          <button type="button" className={`btn ghost icon ${listening ? 'rec' : ''}`} onClick={listen} aria-label={listening ? 'Listening' : 'Ask by voice'} aria-pressed={listening}>
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.9V21h2v-3.1A7 7 0 0 0 19 11h-2Z" /></svg>
          </button>
        )}
        <button className="btn" disabled={busy || !q.trim()}>{busy ? '…' : 'Ask'}</button>
      </form>
      <div className="chips" aria-label="Suggested questions">
        {SUGGESTIONS.map((s) => <button key={s} className="chip-btn" onClick={() => ask(s)} disabled={busy}>{s}</button>)}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <ol className="answers" aria-live="polite">
        {items.length === 0 && <li className="muted">Answers come only from this match's stored ball-by-ball data. If the data can't answer, it says so.</li>}
        {items.map((it) => (
          <li key={it.id} className={`answer ${it.source}`}>
            <p className="a-q">{it.q}</p>
            <p className="a-a">{it.answer}</p>
            <p className="a-meta"><span className={`src ${it.source}`}>{SOURCE[it.source] || it.source}</span><span>{it.basis}</span></p>
          </li>
        ))}
      </ol>
    </div>
  );
}
