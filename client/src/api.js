// HTTP client for the /api/v1 REST interface. The JWT is kept in sessionStorage for this tab only.
import axios from 'axios';

const api = axios.create({ baseURL: '/api/v1', timeout: 120000 });

export const tokenStore = {
  get: () => sessionStorage.getItem('aiobo_token'),
  set: (t) => (t ? sessionStorage.setItem('aiobo_token', t) : sessionStorage.removeItem('aiobo_token')),
};

api.interceptors.request.use((cfg) => {
  const t = tokenStore.get();
  if (t) cfg.headers.Authorization = `Bearer ${t}`;
  return cfg;
});

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

api.interceptors.response.use(
  (r) => r,
  (err) => {
    if (err.response && err.response.status === 401 && !String(err.config.url).startsWith('/auth/login')) onUnauthorized();
    return Promise.reject(err);
  },
);

export const errorMessage = (err) => {
  if (err && err.response && err.response.data && err.response.data.error) return err.response.data.error.message;
  if (err && err.code === 'ECONNABORTED') return 'The server took too long to answer.';
  if (err && err.message === 'Network Error') return 'Cannot reach the server. Is the app still running?';
  return (err && err.message) || 'Something went wrong.';
};

export const errorDetails = (err) => (err && err.response && err.response.data && err.response.data.error && err.response.data.error.details) || null;

export default api;
