"use client";

import { useState } from "react";
import { CopyBlock } from "@/components/CopyBlock";
import { useConsole } from "@/components/Providers";
import { Badge, ErrorNotice } from "@/components/ui";
import { messageOf, sysUrl } from "@/lib/client/console";

/** Self-service password rotation and optional TOTP multifactor authentication. */
export function AccountSecurity() {
  const { request, notify, session } = useConsole();
  const [mfaEnabled, setMfaEnabled] = useState(Boolean(session?.mfaEnabled));
  const [passwordForm, setPasswordForm] = useState({ current: "", next: "", confirm: "" });
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [mfaPassword, setMfaPassword] = useState("");
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauthUri: string } | null>(null);
  const [mfaCode, setMfaCode] = useState("");
  const [disableForm, setDisableForm] = useState({ password: "", code: "" });
  const [mfaError, setMfaError] = useState<string | null>(null);
  const [mfaBusy, setMfaBusy] = useState(false);

  const rotatePassword = async () => {
    setPasswordError(null);
    if (passwordForm.next.length < 12) {
      setPasswordError("New passwords must be at least 12 characters long.");
      return;
    }
    if (passwordForm.next !== passwordForm.confirm) {
      setPasswordError("The new password and confirmation do not match.");
      return;
    }
    setPasswordBusy(true);
    try {
      const data = await request<{ rotated: boolean; note: string }>(sysUrl("administrators/me/password"), { method: "POST", body: { currentPassword: passwordForm.current, newPassword: passwordForm.next } });
      setPasswordForm({ current: "", next: "", confirm: "" });
      notify(data.note || "Password changed.", "success");
    } catch (err) {
      setPasswordError(messageOf(err, "Could not change the password."));
    } finally {
      setPasswordBusy(false);
    }
  };

  const beginMfa = async () => {
    setMfaError(null);
    if (!mfaPassword) {
      setMfaError("Enter your current password to start MFA setup.");
      return;
    }
    setMfaBusy(true);
    try {
      const data = await request<{ secret: string; otpauthUri: string }>(sysUrl("administrators/me/mfa/begin"), { method: "POST", body: { password: mfaPassword } });
      setMfaSetup(data);
      setMfaPassword("");
      setMfaCode("");
    } catch (err) {
      setMfaError(messageOf(err, "Could not start MFA setup."));
    } finally {
      setMfaBusy(false);
    }
  };

  const confirmMfa = async () => {
    setMfaError(null);
    setMfaBusy(true);
    try {
      await request(sysUrl("administrators/me/mfa/confirm"), { method: "POST", body: { code: mfaCode } });
      setMfaEnabled(true);
      setMfaSetup(null);
      setMfaCode("");
      notify("Multifactor authentication enabled for your account. Future sign-ins require a 6-digit authenticator code.", "success");
    } catch (err) {
      setMfaError(messageOf(err, "Could not confirm the authenticator code."));
    } finally {
      setMfaBusy(false);
    }
  };

  const disableMfa = async () => {
    setMfaError(null);
    setMfaBusy(true);
    try {
      await request(sysUrl("administrators/me/mfa/disable"), { method: "POST", body: { password: disableForm.password, code: disableForm.code } });
      setMfaEnabled(false);
      setDisableForm({ password: "", code: "" });
      notify("Multifactor authentication disabled.", "success");
    } catch (err) {
      setMfaError(messageOf(err, "Could not disable multifactor authentication."));
    } finally {
      setMfaBusy(false);
    }
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-header">
          <h2 className="card-title">Account security</h2>
          <div className="row">
            <Badge tone="neutral">Role: {session?.role ?? "viewer"}</Badge>
            <Badge tone={mfaEnabled ? "success" : "warning"}>{mfaEnabled ? "MFA enabled" : "MFA not enabled"}</Badge>
          </div>
        </div>
        <div className="card-body stack">
          <div className="banner banner-info">
            Administrators with the owner role can add further administrator accounts with roles owner, admin, operator and viewer through the API (<span className="mono">POST /api/v1/admin/system/administrators</span>). Multifactor authentication uses standard TOTP (RFC 6238, 30-second period, SHA-1, 6 digits) compatible with common authenticator apps. A security policy can require MFA for owner and admin sign-in. Biometrics are not used for administrator sign-in.
          </div>

          <div className="stack" style={{ gap: 8 }}>
            <h3 className="card-title">Change password</h3>
            {passwordError ? <ErrorNotice message={passwordError} /> : null}
            <div className="form-grid">
              <div className="field"><label htmlFor="acc-current">Current password</label><input id="acc-current" type="password" autoComplete="current-password" value={passwordForm.current} onChange={(event) => setPasswordForm({ ...passwordForm, current: event.target.value })} disabled={passwordBusy} /></div>
              <div className="field"><label htmlFor="acc-next">New password (at least 12 characters)</label><input id="acc-next" type="password" autoComplete="new-password" value={passwordForm.next} onChange={(event) => setPasswordForm({ ...passwordForm, next: event.target.value })} disabled={passwordBusy} /></div>
              <div className="field"><label htmlFor="acc-confirm">Confirm new password</label><input id="acc-confirm" type="password" autoComplete="new-password" value={passwordForm.confirm} onChange={(event) => setPasswordForm({ ...passwordForm, confirm: event.target.value })} disabled={passwordBusy} /></div>
            </div>
            <div className="row">
              <button type="button" className="btn" onClick={() => void rotatePassword()} disabled={passwordBusy || !passwordForm.current || !passwordForm.next}>{passwordBusy ? "Saving…" : "Change password"}</button>
              <span className="field-hint">Passwords are stored only as scrypt hashes. Other sessions stay valid until they expire; revoke them under Administrative Sessions.</span>
            </div>
          </div>

          <div className="stack" style={{ gap: 8 }}>
            <h3 className="card-title">Multifactor authentication (TOTP)</h3>
            {mfaError ? <ErrorNotice message={mfaError} /> : null}
            {mfaEnabled ? (
              <>
                <div className="form-grid">
                  <div className="field"><label htmlFor="mfa-disable-password">Current password</label><input id="mfa-disable-password" type="password" autoComplete="current-password" value={disableForm.password} onChange={(event) => setDisableForm({ ...disableForm, password: event.target.value })} disabled={mfaBusy} /></div>
                  <div className="field"><label htmlFor="mfa-disable-code">Authenticator code</label><input id="mfa-disable-code" type="text" inputMode="numeric" maxLength={6} value={disableForm.code} onChange={(event) => setDisableForm({ ...disableForm, code: event.target.value.replace(/[^0-9]/g, "") })} disabled={mfaBusy} /></div>
                </div>
                <div className="row">
                  <button type="button" className="btn btn-danger-ghost" onClick={() => void disableMfa()} disabled={mfaBusy || !disableForm.password || disableForm.code.length !== 6}>{mfaBusy ? "Working…" : "Disable MFA"}</button>
                </div>
              </>
            ) : mfaSetup ? (
              <>
                <div className="banner banner-warning">Add this secret to your authenticator app now. The setup secret is shown only in this panel and is stored encrypted after confirmation.</div>
                <CopyBlock value={mfaSetup.secret} label="Copy secret" secret warning="Scan or enter this secret in your authenticator app. Do not share it.">
                  <span className="field-label">Authenticator URI (otpauth://)</span>
                </CopyBlock>
                <CopyBlock value={mfaSetup.otpauthUri} label="Copy otpauth URI" />
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="mfa-confirm-code">6-digit code from your authenticator app</label>
                    <input id="mfa-confirm-code" type="text" inputMode="numeric" maxLength={6} value={mfaCode} onChange={(event) => setMfaCode(event.target.value.replace(/[^0-9]/g, ""))} disabled={mfaBusy} placeholder="123456" />
                  </div>
                </div>
                <div className="row">
                  <button type="button" className="btn btn-primary" onClick={() => void confirmMfa()} disabled={mfaBusy || mfaCode.length !== 6}>{mfaBusy ? "Confirming…" : "Confirm and enable MFA"}</button>
                  <button type="button" className="btn" onClick={() => { setMfaSetup(null); setMfaCode(""); }} disabled={mfaBusy}>Cancel</button>
                </div>
              </>
            ) : (
              <>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="mfa-begin-password">Current password</label>
                    <input id="mfa-begin-password" type="password" autoComplete="current-password" value={mfaPassword} onChange={(event) => setMfaPassword(event.target.value)} disabled={mfaBusy} />
                    <span className="field-hint">Required to start setup. A TOTP secret and otpauth URI are generated by the server and shown once.</span>
                  </div>
                </div>
                <div className="row">
                  <button type="button" className="btn" onClick={() => void beginMfa()} disabled={mfaBusy || !mfaPassword}>{mfaBusy ? "Working…" : "Set up multifactor authentication"}</button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
