import { ArrowLeft, Camera, LoaderCircle, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { uploadFile } from "../../lib/api";
import { useAuth } from "../../store/auth";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { UserAvatar } from "../common/Avatar";
import { OrganizationSection } from "./OrganizationSection";

export function ProfilePanel() {
  const user = useAuth((s) => s.user);
  const updateProfile = useAuth((s) => s.updateProfile);
  const [values, setValues] = useState({ displayName: user.displayName, bio: user.bio || "" });
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);
  const dirty = values.displayName.trim() !== user.displayName || values.bio.trim() !== (user.bio || "");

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
      await updateProfile({ displayName: values.displayName.trim(), bio: values.bio.trim() });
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
            <input className="input" value={values.displayName} maxLength={40} onChange={(e) => setValues((v) => ({ ...v, displayName: e.target.value }))} />
          </label>
          <label className="field">
            <span>
              About <small className="counter">{values.bio.length}/160</small>
            </span>
            <textarea className="input" rows={3} maxLength={160} value={values.bio} placeholder="A line about you" onChange={(e) => setValues((v) => ({ ...v, bio: e.target.value }))} />
          </label>
          <label className="field">
            <span>Email</span>
            <input className="input" value={user.email} readOnly disabled />
          </label>
          <button className="btn btn-primary btn-block" disabled={!dirty || busy || !values.displayName.trim()}>
            {busy && <LoaderCircle size={17} className="spinner" />} Save changes
          </button>
        </form>
        <OrganizationSection />
      </div>
    </div>
  );
}
