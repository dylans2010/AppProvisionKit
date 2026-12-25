"use client";

import { useEffect, useState } from "react";
import { ApiClientError, apiRequest } from "@/lib/client/api";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const session = await apiRequest<{ authenticated: boolean }>("/api/auth/session");
        if (!cancelled && session.authenticated) {
          window.location.href = "/dashboard";
          return;
        }
      } catch {
        // Not signed in or server not ready; show the sign-in form.
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await apiRequest("/api/auth/login", { method: "POST", body: { username, password } });
      const params = new URLSearchParams(window.location.search);
      const next = params.get("next");
      const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
      window.location.href = safeNext;
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError("Sign in failed. Try again.");
      }
    } finally {
      setLoading(false);
    }
  };

  if (checking) {
    return (
      <div className="login-page">
        <div className="row" role="status" aria-live="polite">
          <span className="spinner" aria-hidden="true" />
          <span>Checking session…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark" aria-hidden="true">AP</span>
          <div>
            <div className="brand-name">AppProvisionKit</div>
            <div className="brand-sub">Administrator sign in</div>
          </div>
        </div>
        <form onSubmit={onSubmit} className="stack" noValidate>
          {error ? (
            <div className="banner banner-error" role="alert">
              {error}
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="login-username">Username</label>
            <input
              id="login-username"
              type="text"
              autoComplete="username"
              autoFocus
              required
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              disabled={loading}
            />
          </div>
          <div className="field">
            <label htmlFor="login-password">Password</label>
            <input
              id="login-password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={loading}
            />
          </div>
          <button type="submit" className="btn btn-primary" disabled={loading || !username || !password}>
            {loading ? "Signing in…" : "Sign in"}
          </button>
          <p className="field-hint">
            Credentials come from AP_ADMIN_USERNAME and AP_ADMIN_PASSWORD_HASH in the server environment. Credentials are never stored in the browser.
          </p>
        </form>
      </div>
    </div>
  );
}
