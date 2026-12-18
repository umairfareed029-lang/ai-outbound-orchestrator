// Manage users (administrator): create owners and administrators, change roles, deactivate.
import { useState } from 'react';
import api from '../api';
import { useAuth } from '../auth';
import { Banner, Chip, Loading, Modal, fmtDate, useAction, useLoad } from '../components/ui';

export default function Users() {
  const { user: me } = useAuth();
  const { data, loading, error, reload } = useLoad(() => api.get('/users').then((r) => r.data.users), []);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', role: 'owner', password: '' });
  const [run, busy] = useAction();
  if (loading && !data) return <Loading />;
  if (error) return <Banner level="error">{error}</Banner>;
  return (
    <>
      <div className="page-head"><div><h1>Users</h1><div className="sub">Owners run campaigns; administrators also manage providers, inboxes, settings and users.</div></div><button type="button" className="btn" onClick={() => setAdding(true)}>Add user</button></div>
      <div className="card"><div className="table-wrap"><table>
        <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th className="num">Campaigns</th><th>Last sign-in</th><th /></tr></thead>
        <tbody>{data.map((u) => (
          <tr key={u.user_id}>
            <td>{u.name}{u.user_id === me.user_id && <span className="muted small"> (you)</span>}</td><td>{u.email}</td>
            <td><select aria-label={`Role of ${u.name}`} value={u.role} disabled={busy || u.user_id === me.user_id} onChange={(e) => run(() => api.patch(`/users/${u.user_id}`, { role: e.target.value }), 'Role changed.').then(reload)}><option value="owner">Owner</option><option value="admin">Administrator</option></select></td>
            <td><Chip value={u.is_active ? 'active' : 'paused'} label={u.is_active ? 'Active' : 'Deactivated'} /></td><td className="num">{u.campaigns}</td><td className="small nowrap">{fmtDate(u.last_login_at)}</td>
            <td>{u.user_id !== me.user_id && <button type="button" className={`btn small ${u.is_active ? 'danger' : ''}`} disabled={busy} onClick={() => run(() => api.patch(`/users/${u.user_id}`, { is_active: !u.is_active }), u.is_active ? 'User deactivated.' : 'User reactivated.').then(reload)}>{u.is_active ? 'Deactivate' : 'Reactivate'}</button>}</td>
          </tr>
        ))}</tbody>
      </table></div></div>
      {adding && (
        <Modal title="Add user" onClose={() => setAdding(false)}>
          <label className="field"><span>Full name</span><input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="field"><span>Email</span><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
          <label className="field"><span>Role</span><select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="owner">Owner / operator</option><option value="admin">Administrator</option></select></label>
          <label className="field"><span>Temporary password</span><input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /><span className="help">At least 8 characters with letters and numbers. Share it securely; the user can change it in Profile.</span></label>
          <button type="button" className="btn" disabled={busy} onClick={() => run(() => api.post('/users', form), 'User created.').then((r) => { if (r) { setAdding(false); setForm({ name: '', email: '', role: 'owner', password: '' }); reload(); } })}>Create user</button>
        </Modal>
      )}
    </>
  );
}
