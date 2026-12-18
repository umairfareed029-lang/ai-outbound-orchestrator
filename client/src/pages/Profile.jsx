import { useState } from 'react';
import api from '../api';
import { useAuth } from '../auth';
import { tokenStore } from '../api';
import { useAction } from '../components/ui';

export default function Profile() {
  const { user, setUser } = useAuth();
  const [p, setP] = useState({ name: user.name, timezone: user.timezone, notify_email: user.notify_email });
  const [pw, setPw] = useState({ current: '', next: '', confirm: '' });
  const [run, busy] = useAction();
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [user.timezone];
  return (
    <>
      <div className="page-head"><div><h1>Profile</h1><div className="sub">{user.email} · {user.role === 'admin' ? 'Administrator' : 'Owner / operator'}</div></div></div>
      <div className="grid two">
        <div className="card">
          <h2>Your details</h2>
          <label className="field"><span>Full name</span><input type="text" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} /></label>
          <label className="field"><span>Time zone</span><select value={p.timezone} onChange={(e) => setP({ ...p, timezone: e.target.value })}>{zones.map((z) => <option key={z}>{z}</option>)}</select></label>
          <label className="check"><input type="checkbox" checked={p.notify_email} onChange={(e) => setP({ ...p, notify_email: e.target.checked })} /> Email me about interested replies and critical alerts</label>
          <div style={{ marginTop: 12 }}><button type="button" className="btn" disabled={busy} onClick={() => run(() => api.patch('/profile', p).then((r) => setUser(r.data.user)), 'Profile saved.')}>Save</button></div>
        </div>
        <div className="card">
          <h2>Change password</h2>
          <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></label>
          <label className="field"><span>New password</span><input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /><span className="help">At least 8 characters with letters and numbers.</span></label>
          <label className="field"><span>Confirm new password</span><input type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></label>
          {pw.confirm && pw.next !== pw.confirm && <p className="small" style={{ color: 'var(--red)' }}>The passwords do not match.</p>}
          <button type="button" className="btn" disabled={busy || !pw.current || !pw.next || pw.next !== pw.confirm} onClick={() => run(async () => { const r = await api.post('/auth/change-password', { current: pw.current, next: pw.next }); tokenStore.set(r.data.token); setPw({ current: '', next: '', confirm: '' }); }, 'Password changed.')}>Change password</button>
        </div>
      </div>
    </>
  );
}
