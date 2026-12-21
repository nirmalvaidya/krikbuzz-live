import { useAuth } from '../App.jsx';

export default function Leaderboard({ data }) {
  const { user } = useAuth();
  const rows = data?.leaderboard || [];
  if (!rows.length) return <div className="state empty"><p>No scored predictions yet. Make a pick in the Predict tab. The board updates after every over.</p></div>;
  const meInTop = data.me && rows.some((r) => r.userId === data.me.userId);
  return (
    <section aria-labelledby="lb-title">
      <h2 id="lb-title" className="sec-title">Prediction leaderboard <span className="muted small">· {data.players} players</span></h2>
      <div className="table-wrap">
        <table className="lb">
          <thead><tr><th scope="col">#</th><th scope="col">Fan</th><th scope="col">Points</th><th scope="col">Exact</th><th scope="col">Picks</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.userId} className={r.userId === user?.id ? 'me' : ''} aria-current={r.userId === user?.id ? 'true' : undefined}>
                <td>{r.rank}</td><th scope="row">{r.name}{r.userId === user?.id && ' (you)'}</th><td><strong>{r.points}</strong></td><td>{r.correct}</td><td>{r.predictions}</td>
              </tr>
            ))}
            {data.me && !meInTop && (
              <tr className="me"><td>{data.me.rank}</td><th scope="row">{data.me.name} (you)</th><td><strong>{data.me.points}</strong></td><td>{data.me.correct}</td><td>{data.me.predictions}</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
