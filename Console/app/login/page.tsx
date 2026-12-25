"use client";

import { useEffect, useState } from "react";
import { ApiClientError, apiRequest } from "@/lib/client/api";

export default function LoginPage() {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [mfaRequired, setMfaRequired] = useState(false);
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
      const body: Record<string, string> = { username, password };
      if (totp.trim()) body.totp = totp.trim();
      await apiRequest("/api/auth/login", { method: "POST", body });
      const params = new URLSearchParams(window.location.search);
      const next = params.get("next");
      const safeNext = next && next.startsWith("/") && !next.startsWith("//") ? next : null;
      let destination = safeNext ?? "/dashboard";
      if (!safeNext) {
        // First sign-in opens the setup checklist until it is completed or skipped.
        try {
          const view = await apiRequest<{ completed: boolean }>("/api/v1/admin/system/setup/onboarding");
          let dismissed = false;
          try {
            dismissed = window.sessionStorage.getItem("apk.onboardingDismissed") === "1";
          } catch {
            dismissed = false;
          }
          if (view && view.completed === false && !dismissed) destination = "/onboarding";
        } catch {
          // Setup status is optional; continue to the dashboard.
        }
      }
      window.location.href = destination;
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        if (err.code === "mfa_required") setMfaRequired(true);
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
          {mfaRequired ? (
            <div className="field">
              <label htmlFor="login-totp">Authenticator code</label>
              <input
                id="login-totp"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                autoFocus
                placeholder="6-digit code"
                value={totp}
                onChange={(event) => setTotp(event.target.value.replace(/[^0-9]/g, ""))}
                disabled={loading}
              />
              <span className="field-hint">Enter the code from your authenticator app. Multifactor authentication is enabled for this account.</span>
            </div>
          ) : null}
          <button type="submit" className="btn btn-primary" disabled={loading || !username || !password || (mfaRequired && totp.length !== 6)}>
            {loading ? "Signing in…" : "Sign in"}
          </button>
          <p className="field-hint">
            Credentials come from AP_ADMIN_USERNAME and AP_ADMIN_PASSWORD_HASH in the server environment, or from stored administrator accounts. Credentials are never stored in the browser.
          </p>
        </form>
      </div>
    </div>
  );
}
