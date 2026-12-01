import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "../lib/api";

const STORAGE_KEY = "openmi_v2_jwt";

export function useAuth() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(STORAGE_KEY));
  const [checking, setChecking] = useState<boolean>(Boolean(token));

  const logout = useCallback(() => {
    localStorage.removeItem(STORAGE_KEY);
    setToken(null);
    setChecking(false);
  }, []);

  useEffect(() => {
    if (!token) {
      setChecking(false);
      return;
    }
    let cancelled = false;
    api
      .verify(token)
      .then(() => {
        if (!cancelled) setChecking(false);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          logout();
        } else {
          setChecking(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, logout]);

  const login = useCallback(async (password: string) => {
    const res = await api.login(password);
    localStorage.setItem(STORAGE_KEY, res.token);
    setToken(res.token);
  }, []);

  return { token, checking, login, logout };
}
