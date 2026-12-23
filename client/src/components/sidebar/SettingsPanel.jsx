import { ArrowLeft, Bell, ChevronRight, KeyRound, LoaderCircle, LogOut, Monitor, Moon, Palette, Phone, Sun, Keyboard } from "lucide-react";
import { useEffect, useState } from "react";
import { callDevice } from "../../lib/call-device";
import { useAuth } from "../../store/auth";
import { playSound } from "../../lib/sound";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { UserAvatar } from "../common/Avatar";
import { PrivacySection } from "./PrivacySection";

/** Phones that need permission to show a call over the lock screen (Android 14 and later). */
function LockScreenCalls() {
  const [allowed, setAllowed] = useState(true);
  useEffect(() => {
    if (!callDevice.lockScreen) return;
    const check = () => callDevice.lockScreen.allowed().then(setAllowed, () => {});
    check();
    // Back from Android's settings page: look again.
    document.addEventListener("visibilitychange", check);
    return () => document.removeEventListener("visibilitychange", check);
  }, []);
  if (!callDevice.lockScreen) return null;
  return (
    <section>
      <h2 className="side-label">
        <Phone size={13} /> Calls
      </h2>
      <div className="setting-row">
        <span>
          <strong>Ring over the lock screen</strong>
          <small>{allowed ? "On: calls show full screen, even when the phone is locked" : "Off: calls only show as a notification while the phone is locked"}</small>
        </span>
        {!allowed && (
          <button className="btn btn-soft btn-sm" onClick={() => callDevice.lockScreen.open()}>
            Allow
          </button>
        )}
      </div>
    </section>
  );
}

function Toggle({ label, hint, checked, onChange }) {
  return (
    <div className="setting-row">
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      <button role="switch" aria-checked={checked} aria-label={label} className="switch" onClick={() => onChange(!checked)} />
    </div>
  );
}

function PasswordForm() {
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState({ currentPassword: "", newPassword: "" });
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button className="btn btn-soft btn-block" onClick={() => setOpen(true)}>
        <KeyRound size={17} /> Change password
      </button>
    );
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await useAuth.getState().changePassword(values.currentPassword, values.newPassword);
          toast.success("Password changed");
          setOpen(false);
          setValues({ currentPassword: "", newPassword: "" });
        } catch (err) {
          toast.error("Password not changed", err.message);
        }
        setBusy(false);
      }}
    >
      <p className="panel-hint">All your messages stay available after the change.</p>
      <label className="field">
        <span>Current password</span>
        <input className="input" type="password" autoComplete="current-password" value={values.currentPassword} onChange={(e) => setValues((v) => ({ ...v, currentPassword: e.target.value }))} />
      </label>
      <label className="field">
        <span>New password</span>
        <input className="input" type="password" autoComplete="new-password" minLength={8} value={values.newPassword} onChange={(e) => setValues((v) => ({ ...v, newPassword: e.target.value }))} />
      </label>
      <div className="row-end">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>
          Cancel
        </button>
        <button className="btn btn-primary btn-sm" disabled={busy || values.newPassword.length < 8 || !values.currentPassword}>
          {busy && <LoaderCircle size={15} className="spinner" />} Change password
        </button>
      </div>
    </form>
  );
}

export function SettingsPanel() {
  const { theme, setTheme, notify, setNotify, enterToSend, setEnterToSend } = useUI();
  const logout = useAuth((s) => s.logout);
  const user = useAuth((s) => s.user);

  async function toggleDesktop(on) {
    if (!on) return setNotify({ desktop: false });
    if (!("Notification" in window)) return toast.error("This browser doesn't support desktop notifications");
    const permission = await Notification.requestPermission();
    if (permission === "granted") setNotify({ desktop: true });
    else toast.error("Notifications are blocked", "Allow them in your browser's site settings, then try again.");
  }

  return (
    <div className="side">
      <header className="side-head profile-head">
        {/* On phones Settings opens from the ⋮ menu in Chats */}
        <button className="icon-btn profile-back" onClick={() => useUI.getState().setSection("chats")} aria-label="Back to chats">
          <ArrowLeft size={20} />
        </button>
        <h1>Settings</h1>
      </header>
      <div className="side-scroll scroll settings">
        <button className="settings-me" onClick={() => useUI.getState().setSection("profile")}>
          <UserAvatar user={user} size={52} />
          <span className="settings-me-text">
            <strong>{user.displayName}</strong>
            <small>
              {user.organization?.requests
                ? `${user.organization.requests === 1 ? "1 person wants" : `${user.organization.requests} people want`} to join ${user.organization.name}`
                : user.pending
                  ? `Waiting for ${user.pending.name} to let you in`
                  : "Edit your name, photo, about, phone and email"}
            </small>
          </span>
          <ChevronRight size={19} aria-hidden="true" />
        </button>
        <section>
          <h2 className="side-label">
            <Palette size={13} /> Appearance
          </h2>
          <div className="segmented" role="radiogroup" aria-label="Theme">
            {[
              ["light", "Light", Sun],
              ["dark", "Dark", Moon],
              ["system", "System", Monitor],
            ].map(([id, label, Icon]) => (
              <button key={id} role="radio" aria-selected={theme === id} aria-checked={theme === id} onClick={() => setTheme(id)}>
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>
        </section>
        <section>
          <h2 className="side-label">
            <Bell size={13} /> Notifications
          </h2>
          <Toggle label="In-app banners" hint="Show a small card when a message arrives in another chat" checked={notify.toasts} onChange={(v) => setNotify({ toasts: v })} />
          <Toggle
            label="Sound"
            hint="Play a chime when a message arrives"
            checked={notify.sound}
            onChange={(v) => {
              setNotify({ sound: v });
              if (v) playSound("incoming");
            }}
          />
          {notify.sound && (
            <Toggle
              label="Sound in the open chat"
              hint="A quieter tick for messages in the chat you're reading"
              checked={notify.chatSound !== false}
              onChange={(v) => {
                setNotify({ chatSound: v });
                if (v) playSound("inChat");
              }}
            />
          )}
          <Toggle label="Desktop notifications" hint="Notify me when ChitChat is in the background" checked={notify.desktop} onChange={toggleDesktop} />
        </section>
        <LockScreenCalls />
        <PrivacySection />
        <section>
          <h2 className="side-label">
            <Keyboard size={13} /> Typing
          </h2>
          <Toggle label="Press Enter to send" hint="Use Shift + Enter for a new line" checked={enterToSend} onChange={setEnterToSend} />
        </section>
        <section>
          <h2 className="side-label">
            <KeyRound size={13} /> Account
          </h2>
          <PasswordForm />
          <button className="btn btn-danger btn-block" onClick={logout}>
            <LogOut size={17} /> Log out
          </button>
        </section>
      </div>
    </div>
  );
}
