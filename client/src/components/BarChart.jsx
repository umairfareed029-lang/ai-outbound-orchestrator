// Simple accessible bar chart (emails sent per day) with a hover tooltip and a text table fallback.
import { useState } from 'react';

export default function BarChart({ data, label = 'Emails sent per day' }) {
  const [tip, setTip] = useState(null);
  if (!data || !data.length) return <p className="muted">No emails sent yet.</p>;
  const W = 640; const H = 220; const P = { l: 36, r: 10, t: 10, b: 34 };
  const max = Math.max(...data.map((d) => d.sent), 1);
  const step = Math.ceil(max / 4 / 10) * 10 || 1;
  const top = step * 4;
  const bw = Math.min(42, ((W - P.l - P.r) / data.length) * 0.62);
  const x = (i) => P.l + ((W - P.l - P.r) / data.length) * (i + 0.5);
  const y = (v) => H - P.b - ((H - P.t - P.b) * v) / top;
  return (
    <div style={{ position: 'relative' }}>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}. ${data.map((d) => `${d.day}: ${d.sent} sent`).join('; ')}`}>
        {[0, 1, 2, 3, 4].map((k) => (
          <g key={k}>
            <line x1={P.l} x2={W - P.r} y1={y(k * step)} y2={y(k * step)} stroke="#e3e8e5" strokeWidth="1" />
            <text x={P.l - 6} y={y(k * step) + 4} fontSize="11" textAnchor="end" fill="#5b6660">{k * step}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const h = Math.max(0, y(0) - y(d.sent));
          const r = Math.min(4, h / 2, bw / 2);
          const x0 = x(i) - bw / 2; const y0 = y(d.sent);
          return (
            <g key={d.day} onMouseEnter={() => setTip({ i, d })} onMouseLeave={() => setTip(null)}>
              <rect x={x(i) - (W - P.l - P.r) / data.length / 2} y={P.t} width={(W - P.l - P.r) / data.length} height={H - P.t - P.b} fill="transparent" />
              {h > 0 && <path d={`M${x0},${y(0)} V${y0 + r} Q${x0},${y0} ${x0 + r},${y0} H${x0 + bw - r} Q${x0 + bw},${y0} ${x0 + bw},${y0 + r} V${y(0)} Z`} fill={tip && tip.i === i ? '#08552d' : '#0b6e3b'} />}
              <text x={x(i)} y={H - P.b + 15} fontSize="11" textAnchor="middle" fill="#5b6660">{d.day.slice(5)}</text>
            </g>
          );
        })}
        <line x1={P.l} x2={W - P.r} y1={y(0)} y2={y(0)} stroke="#9aa69f" />
      </svg>
      {tip && (
        <div className="chart-tip" style={{ left: `${(x(tip.i) / W) * 100}%`, top: 0, transform: 'translateX(-50%)' }}>
          <strong>{tip.d.day}</strong><br />{tip.d.sent} sent · {tip.d.bounced} bounced · {tip.d.replies} replies
        </div>
      )}
    </div>
  );
}
