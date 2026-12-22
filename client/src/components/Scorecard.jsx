export default function Scorecard({ card }) {
  if (!card) return <div className="skeleton tall" aria-busy="true" aria-label="Loading scorecard" />;
  if (!card.innings.length) return <div className="state empty"><p>The scorecard fills in once the first ball is bowled.</p></div>;
  return (
    <div className="scorecard">
      {card.result && <p className="result banner">{card.result}</p>}
      {[...card.innings].reverse().map((inn) => (
        <section key={inn.innings} aria-labelledby={`inn-${inn.innings}`} className="card">
          <h2 id={`inn-${inn.innings}`} className="sec-title">
            {inn.battingTeam} <span className="muted">{inn.runs}/{inn.wickets} ({inn.overs} ov)</span>
          </h2>
          <div className="table-wrap">
            <table>
              <caption className="sr-only">Batting, {inn.battingTeam}</caption>
              <thead><tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr></thead>
              <tbody>
                {inn.batting.map((b) => (
                  <tr key={b.name} className={inn.atCrease.includes(b.name) ? 'at-crease' : ''}>
                    <th scope="row">{b.name}{inn.atCrease.includes(b.name) && <span aria-label="batting"> *</span>}<div className="how">{b.howOut}</div></th>
                    <td><strong>{b.runs}</strong></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strikeRate.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small muted">Extras {inn.extras.total} (wd {inn.extras.wd}, nb {inn.extras.nb}, b {inn.extras.b}, lb {inn.extras.lb}). Run rate {inn.runRate.toFixed(2)}.</p>
          <div className="table-wrap">
            <table>
              <caption className="sr-only">Bowling, {inn.bowlingTeam}</caption>
              <thead><tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr></thead>
              <tbody>
                {inn.bowling.map((b) => (
                  <tr key={b.name}><th scope="row">{b.name}</th><td>{b.overs}</td><td>{b.runs}</td><td><strong>{b.wickets}</strong></td><td>{b.economy.toFixed(2)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {inn.fallOfWickets.length > 0 && (
            <p className="small muted"><strong>Fall of wickets:</strong> {inn.fallOfWickets.map((w) => `${w.runs}-${w.wicket} (${w.batter}, ${w.over})`).join(', ')}</p>
          )}
        </section>
      ))}
    </div>
  );
}
