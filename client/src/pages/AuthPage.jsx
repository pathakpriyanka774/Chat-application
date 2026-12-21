import { CheckCheck, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { useAuth } from "../store/auth";
import { toast } from "../store/toast";
import { useUI } from "../store/ui";
import "../styles/auth.css";

const USERNAME = /^[a-zA-Z0-9_.]{3,20}$/;

function validate(mode, v) {
  const e = {};
  if (mode === "login") {
    if (!v.identifier.trim()) e.identifier = "Enter your username or email";
    if (!v.password) e.password = "Enter your password";
    return e;
  }
  if (!v.displayName.trim()) e.displayName = "Enter the name people will see";
  if (!USERNAME.test(v.username)) e.username = "3–20 letters, numbers, dots or underscores";
  if (!/^\S+@\S+\.\S+$/.test(v.email)) e.email = "Enter a valid email address";
  if (v.password.length < 8) e.password = "Use at least 8 characters";
  else if (v.password.length > 128) e.password = "Use at most 128 characters";
  if (v.side === "join" && !v.organizationCode.trim()) e.organizationCode = "Enter the invite code you were given";
  if (v.side === "create" && v.organizationName.trim().length < 2) e.organizationName = "Enter the organization's name";
  return e;
}

function Story() {
  return (
    <aside className="auth-story topo" aria-hidden="true">
      <div className="auth-brand">
        <img src="/logo.svg" alt="" width="36" height="36" />
        <span>ChitChat</span>
      </div>
      <div className="auth-copy">
        <h2>Every conversation, right where you left it.</h2>
        <p>Messages, voice notes and files that land the moment they're sent.</p>
      </div>
      <div className="auth-demo">
        <div className="demo-msg in">
          <span className="demo-name">Maya</span>
          Design review moved to 11:30
          <span className="demo-react">👍 2</span>
        </div>
        <div className="demo-msg out">
          Perfect, see you there
          <span className="demo-meta">
            09:41 <CheckCheck size={14} />
          </span>
        </div>
        <div className="demo-msg in typing">
          <i />
          <i />
          <i />
        </div>
      </div>
    </aside>
  );
}

/** Sign-up: which people this account is for. */
const SIDES = [
  ["none", "None", "Anyone on ChitChat can find and message you. You can make your account private in your profile."],
  ["join", "Join", "This account will be for the organization only. Its admin approves you first; until then you can't see or message anyone."],
  ["create", "Create", "This account will be for the organization only. You get an invite code, and you approve everyone who asks to join."],
];

export default function AuthPage({ mode }) {
  const isLogin = mode === "login";
  const login = useAuth((s) => s.login);
  const register = useAuth((s) => s.register);
  const [values, setValues] = useState({ identifier: "", password: "", displayName: "", username: "", email: "", organizationCode: "", organizationName: "" });
  const [side, setSide] = useState("none");
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState(false);
  const [show, setShow] = useState(false);

  const set = (k) => (e) => {
    setValues((v) => ({ ...v, [k]: e.target.value }));
    if (errors[k]) setErrors((x) => ({ ...x, [k]: undefined }));
    setFormError("");
  };

  async function submit(e) {
    e.preventDefault();
    const found = validate(mode, { ...values, side });
    setErrors(found);
    setFormError("");
    if (Object.keys(found).length) return;
    setBusy(true);
    try {
      if (isLogin) await login(values.identifier.trim(), values.password);
      else {
        const { displayName, username, email, password } = values;
        const organization = {
          none: {},
          join: { organizationCode: values.organizationCode.trim() },
          create: { organizationName: values.organizationName.trim() },
        }[side];
        await register({ displayName: displayName.trim(), username: username.trim(), email: email.trim(), password, ...organization });
        if (side === "create") {
          // Chats open first; the invite code is a tap away.
          toast.message({
            title: `${values.organizationName.trim()} is ready`,
            body: "Tap to see the invite code for your people.",
            duration: 10_000,
            onClick: () => useUI.getState().setSection("profile"),
          });
        }
      }
    } catch (err) {
      const field = err.details?.[0]?.path;
      if (field && field in values) setErrors({ [field]: err.message });
      else setFormError(err.message);
      setBusy(false);
    }
  }

  const field = (key, label, props = {}) => (
    <label className="field">
      <span>{label}</span>
      <input
        className="input"
        value={values[key]}
        onChange={set(key)}
        aria-invalid={Boolean(errors[key])}
        aria-describedby={errors[key] ? `${key}-error` : undefined}
        {...props}
      />
      {errors[key] && (
        <em className="field-error" id={`${key}-error`}>
          {errors[key]}
        </em>
      )}
    </label>
  );

  return (
    <main className="auth topo">
      <div className="auth-card">
        <Story />
        <form className="auth-form" onSubmit={submit} noValidate>
          <div className="auth-brand mobile-only">
            <img src="/logo.svg" alt="" width="32" height="32" />
            <span>ChitChat</span>
          </div>
          <header>
            <h1>{isLogin ? "Welcome back" : "Create your account"}</h1>
            <p>{isLogin ? "Log in to pick up your conversations." : "It takes less than a minute."}</p>
          </header>

          {isLogin ? (
            field("identifier", "Username or email", { autoComplete: "username", autoFocus: true })
          ) : (
            <>
              {field("displayName", "Your name", { autoComplete: "name", autoFocus: true, maxLength: 40 })}
              {field("username", "Username", { autoComplete: "username", maxLength: 20 })}
              {field("email", "Email", { type: "email", autoComplete: "email" })}
            </>
          )}

          <label className="field">
            <span>Password</span>
            <div className="password">
              <input
                className="input"
                type={show ? "text" : "password"}
                value={values.password}
                onChange={set("password")}
                autoComplete={isLogin ? "current-password" : "new-password"}
                aria-invalid={Boolean(errors.password)}
              />
              <button type="button" className="icon-btn sm" onClick={() => setShow((s) => !s)} aria-label={show ? "Hide password" : "Show password"}>
                {show ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
            {errors.password && <em className="field-error">{errors.password}</em>}
            {!isLogin && !errors.password && (
              <small className="field-hint">
                Keep it somewhere safe. If you forget it, your messages can't be recovered.
              </small>
            )}
          </label>

          {!isLogin && (
            <fieldset className="auth-side">
              <legend>Organization</legend>
              <div className="segmented" role="radiogroup" aria-label="Organization">
                {SIDES.map(([id, label]) => (
                  <button key={id} type="button" role="radio" aria-checked={side === id} aria-selected={side === id} onClick={() => setSide(id)}>
                    {label}
                  </button>
                ))}
              </div>
              {side === "join" && field("organizationCode", "Invite code", { autoComplete: "off", maxLength: 40, placeholder: "ABCDE-12345", autoFocus: true })}
              {side === "create" && field("organizationName", "Organization name", { autoComplete: "organization", maxLength: 60, autoFocus: true })}
              <small className="field-hint">{SIDES.find(([id]) => id === side)[2]}</small>
            </fieldset>
          )}

          {formError && (
            <p className="auth-error" role="alert">
              {formError}
            </p>
          )}

          <button className="btn btn-primary btn-block auth-submit" disabled={busy}>
            {busy && <LoaderCircle size={18} className="spinner" />}
            {busy ? (isLogin ? "Logging in…" : "Creating your account…") : isLogin ? "Log in" : "Create account"}
          </button>

          <p className="auth-switch">
            {isLogin ? "New to ChitChat? " : "Already have an account? "}
            <Link to={isLogin ? "/register" : "/login"}>{isLogin ? "Create an account" : "Log in"}</Link>
          </p>
        </form>
      </div>
    </main>
  );
}
