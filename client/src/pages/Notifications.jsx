import { Link } from 'react-router-dom';
import api from '../api';
import { Banner, Chip, Empty, Loading, fmtDate, useAction, useLoad } from '../components/ui';

export default function Notifications() {
  const { data, loading, error, reload } = useLoad(() => api.get('/notifications').then((r) => r.data), []);
  const [run, busy] = useAction();
  if (loading && !data) return <Loading />;
  if (error) return <Banner level="error">{error}</Banner>;
  return (
    <>
      <div className="page-head"><div><h1>Notifications</h1><div className="sub">{data.unread} unread. Interested replies and critical alerts are also emailed (and sent to Slack when connected).</div></div>
        <button type="button" className="btn secondary" disabled={busy || !data.unread} onClick={() => run(() => api.post('/notifications/read-all'), 'All marked as read.').then(reload)}>Mark all as read</button></div>
      <div className="card">
        {!data.notifications.length ? <Empty>No notifications.</Empty> : data.notifications.map((n) => (
          <div key={n.notification_id} style={{ borderBottom: '1px solid var(--line)', padding: '10px 0', opacity: n.read_at ? 0.7 : 1 }}>
            <div className="btn-row"><Chip value={n.level} />{!n.read_at && <span className="chip amber">New</span>}<strong>{n.title}</strong></div>
            {n.body && <div className="small" style={{ whiteSpace: 'pre-wrap', marginTop: 4 }}>{n.body}</div>}
            <div className="small muted" style={{ marginTop: 4 }}>{fmtDate(n.created_at)}{n.delivered && n.delivered.email && ` · emailed (${n.delivered.email})`}
              {n.link && <> · <Link to={n.link} onClick={() => !n.read_at && api.post(`/notifications/${n.notification_id}/read`)}>Open</Link></>}
              {!n.read_at && <> · <button type="button" className="link-btn" onClick={() => run(() => api.post(`/notifications/${n.notification_id}/read`)).then(reload)}>Mark as read</button></>}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
