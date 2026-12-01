// Full-window overlay while a song is being bounced (realtime): progress and Cancel (or Esc).

import { bounceStatusText } from "../project/bounce";

export function BounceOverlay({ name, seconds, total, onCancel }: { name: string; seconds: number; total: number; onCancel: () => void }) {
  const pct = total > 0 ? Math.min(100, (seconds / total) * 100) : 0;
  return (
    <div className="sx-bounce" role="dialog" aria-modal="true" aria-label="Bouncing">
      <div className="sx-bounce-box">
        <div className="sx-bounce-title">Bouncing “{name}”…</div>
        <div className="sx-bounce-bar"><div className="sx-bounce-fill" style={{ width: `${pct}%` }} /></div>
        <div className="sx-bounce-time">{bounceStatusText(seconds, total)}</div>
        <button className="sx-bounce-cancel" onClick={onCancel}>Cancel</button>
        <div className="sx-bounce-hint">Recording in real time. Esc cancels.</div>
      </div>
    </div>
  );
}
