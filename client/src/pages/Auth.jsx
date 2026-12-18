// Login, Forgot / Reset password and first-run administrator setup.
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import api, { errorMessage } from '../api';
import { useAuth } from '../auth';
import { Banner } from '../components/ui';

function Shell({ title, children }) {
  return (
    <div className="auth-page">
      <div className="auth-card">
        <div className="logo"><img src="/favicon.svg" alt="" width="34" height="34" /> AI Outbound Orchestrator</div>
        <div className="card">
          <h1 style={{ marginBottom: 14 }}>{title}</h1>
          {children}
        </div>
        <p className="muted small" style={{ textAlign: 'center' }}>Final Year Project · Department of Information Technology, IUB</p>
      </div>
    </div>
  );
}

export function Login() {
  const { login, user } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const loc = useLocation();
  useEffect(() => { api.get('/setup/status').then((r) => { if (r.data.needsSetup) navigate('/setup'); }).catch(() => {}); }, [navigate]);
  if (user) return <Navigate to={(loc.state && loc.state.from) || '/campaigns'} replace />;
  const submit = async (e) => {
    e.preventDefault();
    setError(''); setBusy(true);
    try { await login(email, password); } catch (err) { setError(errorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <Shell title="Sign in">
      {error && <Banner level="error">{error}</Banner>}
      <form onSubmit={submit} noValidate>
        <label className="field"><span>Email</span><input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label className="field"><span>Password</span><input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        <div className="btn-row" style={{ justifyContent: 'space-between' }}>
          <button className="btn" type="submit" disabled={busy || !email || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
          <Link to="/forgot-password">Forgot password?</Link>
        </div>
      </form>
    </Shell>
  );
}

export function Forgot() {
  const [email, setEmail] = useState('');
  const [done, setDone] = useState('');
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    try { const r = await api.post('/auth/forgot', { email }); setDone(r.data.message); } catch (err) { setError(errorMessage(err)); }
  };
  return (
    <Shell title="Forgot password">
      {done ? <Banner level="ok">{done} In sandbox mode the email is saved in the app's data/outbox folder.</Banner> : (
        <form onSubmit={submit}>
          {error && <Banner level="error">{error}</Banner>}
          <p className="muted">Enter your account email and we will send you a link to choose a new password.</p>
          <label className="field"><span>Email</span><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          <button className="btn" type="submit" disabled={!email}>Send reset link</button>
        </form>
      )}
      <p style={{ marginTop: 14 }}><Link to="/login">Back to sign in</Link></p>
    </Shell>
  );
}

export function Reset() {
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    if (password !== confirm) { setError('The two passwords do not match.'); return; }
    try { await api.post('/auth/reset', { token: params.get('token'), password }); setDone(true); } catch (err) { setError(errorMessage(err)); }
  };
  return (
    <Shell title="Choose a new password">
      {done ? <Banner level="ok">Your password has been changed. <Link to="/login">Sign in</Link></Banner> : (
        <form onSubmit={submit}>
          {error && <Banner level="error">{error}</Banner>}
          <label className="field"><span>New password</span><input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} /><span className="help">At least 8 characters with letters and numbers.</span></label>
          <label className="field"><span>Confirm password</span><input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>
          <button className="btn" type="submit" disabled={!password || !confirm}>Save password</button>
        </form>
      )}
    </Shell>
  );
}

export function Setup() {
  const { adopt, user } = useAuth();
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const navigate = useNavigate();
  useEffect(() => { api.get('/setup/status').then((r) => { if (!r.data.needsSetup) navigate('/login'); }).catch(() => {}); }, [navigate]);
  if (user) return <Navigate to="/campaigns" replace />;
  const submit = async (e) => {
    e.preventDefault();
    try { const r = await api.post('/setup', form); adopt(r.data.token, r.data.user); navigate('/campaigns'); } catch (err) { setError(errorMessage(err)); }
  };
  return (
    <Shell title="Create the administrator account">
      <p className="muted">This is the first start. Create the account that will manage providers, inboxes and users.</p>
      {error && <Banner level="error">{error}</Banner>}
      <form onSubmit={submit}>
        <label className="field"><span>Full name</span><input type="text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
        <label className="field"><span>Email</span><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
        <label className="field"><span>Password</span><input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /><span className="help">At least 8 characters with letters and numbers.</span></label>
        <button className="btn" type="submit">Create account</button>
      </form>
    </Shell>
  );
}
