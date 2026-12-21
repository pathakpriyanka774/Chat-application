import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { useAuth } from "../../store/auth";
import { toast } from "../../store/toast";
import { Modal } from "../common/Modal";

const FORMS = {
  join: {
    title: "Join an organization",
    label: "Invite code",
    placeholder: "ABCDE-12345",
    button: "Ask to join",
    send: "joinOrganization",
    hint: "The organization gives you its code.",
    about: (user) =>
      user.orgOnly
        ? "Your request goes to the organization's admin. Once they approve it, you're in."
        : "Your request goes to the organization's admin. Once they approve it, you switch between your public chats and the organization with one tap. Your public chats stay as they are.",
  },
  create: {
    title: "Create an organization",
    label: "Organization name",
    placeholder: "e.g. Acme Labs",
    button: "Create",
    send: "createOrganization",
    hint: "You'll get an invite code to share with your people.",
    about: (user) =>
      user.orgOnly
        ? "You'll be its admin: you approve everyone who asks to join."
        : "You'll be its admin: you approve everyone who asks to join. You switch between your public chats and the organization with one tap.",
  },
};

/** Ask to join an organization with its code, or create one. */
export function JoinForm({ kind, onClose }) {
  const form = FORMS[kind];
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await useAuth.getState()[form.send](value.trim());
      const { organization, pending } = useAuth.getState().user;
      if (kind === "create") toast.success(`${organization.name} is ready`, "Share its invite code. You approve everyone who asks to join.");
      else toast.success(`Request sent to ${pending.name}`, "You're in as soon as its admin approves it.");
      onClose();
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <Modal title={form.title} onClose={onClose} width={420}>
      <form className="modal-body stack" onSubmit={submit}>
        <label className="field">
          <span>{form.label}</span>
          <input
            className="input"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError("");
            }}
            placeholder={form.placeholder}
            maxLength={60}
            autoFocus
            autoComplete="off"
            aria-invalid={Boolean(error)}
          />
          {error ? <em className="field-error">{error}</em> : <small className="field-hint">{form.hint}</small>}
        </label>
        <p className="panel-hint">{form.about(useAuth.getState().user)}</p>
        <button className="btn btn-primary btn-block" disabled={busy || value.trim().length < 2}>
          {busy && <LoaderCircle size={17} className="spinner" />} {form.button}
        </button>
      </form>
    </Modal>
  );
}
