// Persistent top bar and left navigation (SDD 3.1.2).
import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import api from '../api';
import { useAuth } from '../auth';

export default function Layout() {
  const { user, logout, isAdmin } = useAuth();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState({ pendingReplies: 0, unreadNotifications: 0 });
  const [mode, setMode] = useState(null);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => { setOpen(false); }, [location.pathname]);
  useEffect(() => {
    let live = true;
    const load = () => api.get('/overview').then((r) => live && setCounts(r.data)).catch(() => {});
    load();
    const t = setInterval(load, 20000);
    return () => { live = false; clearInterval(t); };
  }, [location.pathname]);
  useEffect(() => {
    api.get('/inboxes').then((r) => setMode(r.data.mode)).catch(() => {});
  }, []);

  const link = (to, text, extra) => (
    <NavLink to={to} end={to === '/campaigns'}>
      <span>{text}</span>{extra ? <span className="badge-dot">{extra}</span> : null}
    </NavLink>
  );

  return (
    <>
      <a href="#main" className="sr-only">Skip to content</a>
      <header className="topbar">
        <button type="button" className="menu-toggle" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(!open)}>☰</button>
        <Link to="/campaigns" className="brand"><img src="/favicon.svg" alt="" />AI Outbound Orchestrator</Link>
        <span className="spacer" />
        {mode && <span className="mode" title="Sending mode">{mode === 'live' ? 'Live sending' : 'Sandbox mode'}</span>}
        <Link to="/notifications" className="icon" aria-label={`Notifications, ${counts.unreadNotifications} unread`}>
          Alerts {counts.unreadNotifications ? <span className="badge-dot">{counts.unreadNotifications}</span> : null}
        </Link>
        <Link to="/profile" className="icon who">{user.name}</Link>
        <button type="button" onClick={() => { logout(); navigate('/login'); }}>Sign out</button>
      </header>
      <div className="shell">
        <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation">
          <nav>
            {link('/campaigns/new', 'New Campaign')}
            {link('/campaigns', 'Campaigns')}
            {link('/leads', 'Leads')}
            {link('/inboxes', 'Inboxes')}
            {link('/replies', 'Replies', counts.pendingReplies)}
            {isAdmin && <div className="section">Administration</div>}
            {isAdmin && link('/providers', 'Providers')}
            {isAdmin && link('/users', 'Users')}
            {link('/settings', 'Settings')}
          </nav>
        </aside>
        <main className="content" id="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </>
  );
}
