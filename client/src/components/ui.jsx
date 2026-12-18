// Small shared UI pieces: status chips, stat cards, banners, pagination, modal, toasts, loaders.
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../api';

export const fmtDate = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–');
export const fmtDay = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '–');
export const pct = (x, digits = 1) => `${((Number(x) || 0) * 100).toFixed(digits)}%`;
export const titleCase = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const CHIP = {
  draft: '', running: 'green', paused: 'red', done: 'blue',
  valid: 'green', risky: 'amber', invalid: 'red',
  pending: '', uploaded: 'blue', sent: 'green', replied: 'amber', bounced: 'red', unsubscribed: 'red',
  interested: 'amber', not_interested: 'red', ooo: 'blue', spam: 'red', follow_up_required: 'blue', unknown: '',
  warmup: 'amber', normal: 'green', throttled: 'amber', active: 'green',
  queued: '', done_job: 'green', failed: 'red',
  approved: 'green', closed: '', auto: 'blue',
  connected: 'green', not_connected: '', error: 'red', sandbox: 'blue', live: 'green',
  info: 'blue', warning: 'amber', critical: 'red',
};

export function Chip({ value, label, kind }) {
  if (value === null || value === undefined || value === '') return <span className="muted">–</span>;
  return <span className={`chip ${kind || CHIP[value] || ''}`}>{label || titleCase(value)}</span>;
}

export function Stat({ label, value, hint }) {
  return (
    <div className="stat">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export function Banner({ level = 'info', children, title }) {
  return (
    <div className={`banner ${level}`} role={level === 'critical' || level === 'error' ? 'alert' : 'status'}>
      {title && <strong>{title} </strong>}
      {children}
    </div>
  );
}

export function Loading({ text = 'Loading…' }) {
  return <div className="empty"><span className="spinner" aria-hidden="true" /> <span>{text}</span></div>;
}

export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}

export function Pager({ page, pageSize, total, onPage }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return <div className="pager muted small">{total} record{total === 1 ? '' : 's'}</div>;
  return (
    <div className="pager">
      <span className="muted small">{total} records · page {page} of {pages}</span>
      <button type="button" className="btn secondary small" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <button type="button" className="btn secondary small" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
    </div>
  );
}

export function Modal({ title, children, onClose }) {
  const ref = useRef(null);
  useEffect(() => {
    const prev = document.activeElement;
    if (ref.current) ref.current.focus();
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); if (prev && prev.focus) prev.focus(); };
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={ref}>
        <div className="page-head" style={{ marginBottom: 10 }}>
          <h2 style={{ margin: 0 }}>{title}</h2>
          <button type="button" className="link-btn" onClick={onClose}>Close</button>
        </div>
        {children}
      </div>
    </div>
  );
}

const ToastContext = createContext(() => {});
export function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const push = useCallback((text, kind = 'ok') => {
    const id = Math.random();
    setItems((x) => [...x, { id, text, kind }]);
    setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), kind === 'error' ? 7000 : 3500);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="toast-area" aria-live="polite">
        {items.map((t) => <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>)}
      </div>
    </ToastContext.Provider>
  );
}
export const useToast = () => useContext(ToastContext);

// Runs an async action with a busy flag and shows its error as a toast.
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async (fn, okText) => {
    setBusy(true);
    try {
      const out = await fn();
      if (okText) toast(okText);
      return out;
    } catch (e) {
      toast(errorMessage(e), 'error');
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return [run, busy];
}

// Loads data from the API and reloads on demand.
export function useLoad(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    fn().then((data) => live && setState({ data, error: null, loading: false }))
      .catch((error) => { if (live) setState({ data: null, error: errorMessage(error), loading: false }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { ...state, reload: () => setTick((t) => t + 1) };
}

// Human wording for campaigns.icp_source (llm, builtin, template, manual, with "+edited" when the user changed it)
export function icpSourceLabel(src) {
  if (!src) return '';
  const base = String(src).replace('+edited', '');
  const name = { llm: 'AI model', builtin: 'Built-in rules', template: 'Suggested template', manual: 'Entered by the user' }[base] || base;
  return src.endsWith('+edited') ? `${name}, edited by the user` : name;
}
