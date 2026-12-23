import { ArrowLeft, Camera, LoaderCircle, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { uploadFile } from "../../lib/api";
import { useAuth } from "../../store/auth";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { UserAvatar } from "../common/Avatar";
import { OrganizationSection } from "./OrganizationSection";
import { audienceText } from "./PrivacySection";

/** "Visible to: Nobody. Change" under a contact field: the choice itself is in Settings, Privacy. */
function Audience({ user, field }) {
  return (
    <small className="field-hint">
      Who can see it: {audienceText(user.privacy, field)}.{" "}
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          useUI.getState().setSection("settings");
          requestAnimationFrame(() => document.getElementById("privacy")?.scrollIntoView({ block: "start" }));
        }}
      >
        Change
      </button>
    </small>
  );
}

export function ProfilePanel() {
  const user = useAuth((s) => s.user);
  const updateProfile = useAuth((s) => s.updateProfile);
  const initial = () => ({ displayName: user.displayName, bio: user.bio || "", phone: user.phone || "", email: user.email });
  const [values, setValues] = useState(initial);
  const set = (k) => (e) => setValues((v) => ({ ...v, [k]: e.target.value }));
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);
  const tidyPhone = (v) => v.replace(/[\s().-]/g, "");
  const dirty =
    values.displayName.trim() !== user.displayName ||
    values.bio.trim() !== (user.bio || "") ||
    tidyPhone(values.phone) !== (user.phone || "") ||
    values.email.trim().toLowerCase() !== user.email;

  async function onPhoto(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return toast.error("Choose a JPG, PNG, GIF or WebP image");
    setUploading(true);
    try {
      const a = await uploadFile(file);
      await updateProfile({ avatar: a.url });
      toast.success("Profile photo updated");
    } catch (err) {
      toast.error("Photo not updated", err.message);
    }
    setUploading(false);
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const saved = await updateProfile({ displayName: values.displayName.trim(), bio: values.bio.trim(), phone: values.phone, email: values.email.trim() });
      setValues({ displayName: saved.displayName, bio: saved.bio || "", phone: saved.phone || "", email: saved.email });
      toast.success("Profile saved");
    } catch (err) {
      toast.error("Profile not saved", err.message);
    }
    setBusy(false);
  }

  return (
    <div className="side">
      <header className="side-head profile-head">
        {/* On phones the profile opens from Settings, the ⋮ menu in Chats or a notification */}
        <button className="icon-btn profile-back" onClick={() => useUI.getState().leaveProfile()} aria-label="Back">
          <ArrowLeft size={20} />
        </button>
        <h1>Profile</h1>
      </header>
      <div className="side-scroll scroll profile">
        <div className="profile-hero topo">
          <div className="profile-photo">
            <UserAvatar user={user} size={104} />
            <button type="button" className="photo-btn" onClick={() => fileRef.current.click()} aria-label="Change profile photo" disabled={uploading}>
              {uploading ? <LoaderCircle size={18} className="spinner" /> : <Camera size={18} />}
            </button>
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={onPhoto} />
          </div>
          <h2>{user.displayName}</h2>
          <p>@{user.username}</p>
          {user.avatar && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => updateProfile({ avatar: "" }).catch((err) => toast.error("Photo not removed", err.message))}>
              <Trash2 size={15} /> Remove photo
            </button>
          )}
        </div>
        <form className="stack" onSubmit={save}>
          <label className="field">
            <span>Name</span>
            <input className="input" value={values.displayName} maxLength={40} onChange={set("displayName")} />
          </label>
          <label className="field">
            <span>
              About <small className="counter">{values.bio.length}/160</small>
            </span>
            <textarea className="input" rows={3} maxLength={160} value={values.bio} placeholder="A line about you" onChange={set("bio")} />
          </label>
          <div className="field">
            <label htmlFor="profile-phone">Phone number</label>
            <input
              id="profile-phone"
              className="input"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              maxLength={24}
              placeholder="+91 98765 43210"
              value={values.phone}
              onChange={set("phone")}
            />
            <Audience user={user} field="phone" />
          </div>
          <div className="field">
            <label htmlFor="profile-email">Email</label>
            <input id="profile-email" className="input" type="email" autoComplete="email" maxLength={100} required value={values.email} onChange={set("email")} />
            <small className="field-hint">You also sign in with it.</small>
            <Audience user={user} field="email" />
          </div>
          <button className="btn btn-primary btn-block" disabled={!dirty || busy || !values.displayName.trim()}>
            {busy && <LoaderCircle size={17} className="spinner" />} Save changes
          </button>
        </form>
        <OrganizationSection />
      </div>
    </div>
  );
}
