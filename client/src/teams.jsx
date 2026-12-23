// Team badge colours. Known demo teams get fixed colours; any other team gets a stable colour from its name.
const KNOWN = {
  'Mumbai Monsoons': { bg: '#1e4fa3', fg: '#ffffff' },
  'Chennai Cyclones': { bg: '#f4c20d', fg: '#1b1b1b' },
};
const FALLBACK = ['#7c3aed', '#0f766e', '#b45309', '#be123c', '#334155'];

export const shortName = (team = '') => team.slice(0, 3).toUpperCase();

export function teamColors(team = '') {
  if (KNOWN[team]) return KNOWN[team];
  let h = 0;
  for (const ch of team) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { bg: FALLBACK[h % FALLBACK.length], fg: '#ffffff' };
}

export function TeamBadge({ team, size = 32 }) {
  const c = teamColors(team);
  return (
    <span className="team-badge" aria-hidden="true" style={{ background: c.bg, color: c.fg, width: size, height: size, fontSize: size * 0.36 }}>
      {shortName(team)}
    </span>
  );
}
