import { Eye, EyeOff, LoaderCircle, Lock } from "lucide-react";
import { useState } from "react";
import { useAuth } from "../store/auth";
import "../styles/auth.css";

/**
 * Signed in, but this browser doesn't hold the private keys (first visit on this device,
 * or site data was cleared). The password opens the key vault locally.
 */
export default function UnlockPage() {
  const user = useAuth((s) => s.user);
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    if (!password) return setError("Enter your password");
    setBusy(true);
    setError("");
    try {
      await useAuth.getState().unlock(password);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main className="auth topo">
      <div className="auth-card unlock-card">
        <form className="auth-form" onSubmit={submit} noValidate>
          <div className="auth-brand">
            <img src="/logo.svg" alt="" width="32" height="32" />
            <span>ChitChat</span>
          </div>
          <header>
            <h1>Unlock your messages</h1>
            <p>
              Signed in as <strong>{user?.displayName}</strong>. Your messages are end-to-end encrypted, so this device needs your password to read
              them.
            </p>
          </header>
          <label className="field">
            <span>Password</span>
            <div className="password">
              <input
                className="input"
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError("");
                }}
                autoComplete="current-password"
                autoFocus
                aria-invalid={Boolean(error)}
              />
              <button type="button" className="icon-btn sm" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}>
                {show ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </label>
          {error && (
            <p className="auth-error" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn-primary btn-block auth-submit" disabled={busy}>
            {busy ? <LoaderCircle size={18} className="spinner" /> : <Lock size={17} />}
            {busy ? "Unlocking…" : "Unlock"}
          </button>
          <p className="auth-switch">
            Not you?{" "}
            <button type="button" className="link-btn" onClick={() => useAuth.getState().logout()}>
              Log out
            </button>
          </p>
        </form>
      </div>
    </main>
  );
}
