import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import api, { setUnauthorizedHandler, tokenStore } from './api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);

  const logout = useCallback(() => { tokenStore.set(null); setUser(null); }, []);

  useEffect(() => {
    setUnauthorizedHandler(logout);
    if (!tokenStore.get()) { setReady(true); return; }
    api.get('/auth/me').then((r) => setUser(r.data.user)).catch(() => tokenStore.set(null)).finally(() => setReady(true));
  }, [logout]);

  const login = useCallback(async (email, password) => {
    const r = await api.post('/auth/login', { email, password });
    tokenStore.set(r.data.token);
    setUser(r.data.user);
    return r.data.user;
  }, []);

  const adopt = useCallback((token, u) => { tokenStore.set(token); setUser(u); }, []);

  const value = useMemo(() => ({ user, ready, login, logout, adopt, setUser, isAdmin: user && user.role === 'admin' }), [user, ready, login, logout, adopt]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
