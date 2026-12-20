import { Building2, Copy, LoaderCircle, LogOut, RefreshCw, UserMinus, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useAuth } from "../../store/auth";
import { toast } from "../../store/toast";
import { UserAvatar } from "../common/Avatar";
import { Confirm } from "../common/Confirm";
import { Modal } from "../common/Modal";

const FORMS = {
  join: { title: "Join an organization", label: "Invite code", placeholder: "ABCDE-12345", button: "Join", send: "joinOrganization", hint: "The person who set up the organization has the code." },
  create: { title: "Create an organization", label: "Organization name", placeholder: "e.g. Acme Labs", button: "Create", send: "createOrganization", hint: "You'll get an invite code to share with your people." },
};

function EnterForm({ kind, onClose }) {
  const form = FORMS[kind];
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await useAuth.getState()[form.send](value.trim());
      toast.success(`You're now in ${useAuth.getState().user.organization.name}`);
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
        <p className="panel-hint">From then on you can only find and message people in the organization, and only they can find you. Your other chats stay readable, but you can't write in them.</p>
        <button className="btn btn-primary btn-block" disabled={busy || value.trim().length < 2}>
          {busy && <LoaderCircle size={17} className="spinner" />} {form.button}
        </button>
      </form>
    </Modal>
  );
}

/** For the owner: everyone in the organization, with a way to take them out. */
function PeopleDialog({ name, onClose }) {
  const [users, setUsers] = useState(null);
  const [removing, setRemoving] = useState(null);

  useEffect(() => {
    api("/users?limit=100")
      .then(({ users }) => setUsers(users))
      .catch((err) => {
        setUsers([]);
        toast.error("Couldn't load the list", err.message);
      });
  }, []);

  if (removing) {
    return (
      <Confirm
        title={`Remove ${removing.displayName}?`}
        body={`They lose access to ${name}'s people and groups. They still know the invite code, so create a new one afterwards to keep them out.`}
        confirmLabel="Remove"
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          try {
            await api(`/organization/people/${removing._id}`, { method: "DELETE" });
          } catch (err) {
            toast.error("Couldn't remove them", err.message);
            throw err;
          }
          setUsers((list) => list.filter((u) => u._id !== removing._id));
          toast.success(`${removing.displayName} was removed`);
        }}
      />
    );
  }
  return (
    <Modal title={`People in ${name}`} onClose={onClose} width={420}>
      <div className="modal-body picker">
        <ul className="people scroll" aria-busy={!users}>
          {!users && (
            <li className="empty">
              <LoaderCircle className="spinner" size={20} />
            </li>
          )}
          {users?.length === 0 && (
            <li className="empty">
              <p>Only you so far. Share the invite code with your people.</p>
            </li>
          )}
          {users?.map((u) => (
            <li key={u._id} className="person">
              <UserAvatar user={u} size={40} />
              <span>
                <strong>{u.displayName}</strong>
                <small>@{u.username}</small>
              </span>
              <button className="icon-btn danger" onClick={() => setRemoving(u)} aria-label={`Remove ${u.displayName}`} title="Remove">
                <UserMinus size={17} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

/** Profile: who can find me. In an organization, only its people; otherwise everyone, unless I'm private. */
export function OrganizationSection() {
  const user = useAuth((s) => s.user);
  const [dialog, setDialog] = useState(null); // join | create | people | code | leave
  const [busy, setBusy] = useState(false);
  const org = user.organization;
  const close = () => setDialog(null);

  async function setPrivate(isPrivate) {
    setBusy(true);
    try {
      await useAuth.getState().updateProfile({ isPrivate });
    } catch (err) {
      toast.error("That wasn't saved", err.message);
    }
    setBusy(false);
  }

  return (
    <section className="org-section">
      <h2 className="side-label">Who can find you</h2>
      {org ? (
        <>
          <div className="org-card">
            <Building2 size={20} aria-hidden="true" />
            <span>
              <strong>{org.name}</strong>
              <small>Only people in this organization can find and message you.</small>
            </span>
          </div>
          {org.isOwner && (
            <div className="org-code">
              <small>Invite code</small>
              <strong>{org.code}</strong>
              <button
                className="icon-btn sm"
                onClick={() =>
                  navigator.clipboard.writeText(org.code).then(
                    () => toast.success("Invite code copied"),
                    () => toast.error("Couldn't copy the code")
                  )
                }
                aria-label="Copy invite code"
                title="Copy"
              >
                <Copy size={16} />
              </button>
              <button className="icon-btn sm" onClick={() => setDialog("code")} aria-label="Create a new invite code" title="New code">
                <RefreshCw size={16} />
              </button>
            </div>
          )}
          <div className="org-actions">
            {org.isOwner && (
              <button className="btn btn-soft btn-sm" onClick={() => setDialog("people")}>
                <Users size={15} /> People
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={() => setDialog("leave")}>
              <LogOut size={15} /> Leave
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="setting-row">
            <span>
              <strong>Private account</strong>
              <small>{user.isPrivate ? "Only people you already chat with can find or message you. You can still message others." : "Anyone on ChitChat can find and message you."}</small>
            </span>
            <button role="switch" className="switch" aria-checked={Boolean(user.isPrivate)} aria-label="Private account" disabled={busy} onClick={() => setPrivate(!user.isPrivate)} />
          </div>
          <div className="setting-row">
            <span>
              <strong>Organization</strong>
              <small>None. In one, only its people can find and message you.</small>
            </span>
          </div>
          <div className="org-actions">
            <button className="btn btn-soft btn-sm" onClick={() => setDialog("join")}>
              Join with a code
            </button>
            <button className="btn btn-soft btn-sm" onClick={() => setDialog("create")}>
              Create one
            </button>
          </div>
        </>
      )}

      {FORMS[dialog] && <EnterForm kind={dialog} onClose={close} />}
      {dialog === "people" && org && <PeopleDialog name={org.name} onClose={close} />}
      {dialog === "code" && (
        <Confirm
          title="Create a new invite code?"
          body="The current code stops working. People who already joined stay."
          confirmLabel="Create new code"
          danger={false}
          onClose={close}
          onConfirm={() =>
            useAuth
              .getState()
              .renewInviteCode()
              .catch((err) => {
                toast.error("Couldn't create a new code", err.message);
                throw err;
              })
          }
        />
      )}
      {dialog === "leave" && org && (
        <Confirm
          title={`Leave ${org.name}?`}
          body={`You also leave its groups, and you can't write to its people any more. ${user.isPrivate ? "Your account stays private." : "Anyone on ChitChat will be able to find you, unless you make your account private."}${org.isOwner ? " Someone else in the organization becomes its owner; if there's no one, it's removed." : ""}`}
          confirmLabel="Leave"
          onClose={close}
          onConfirm={() =>
            useAuth
              .getState()
              .leaveOrganization()
              .catch((err) => {
                toast.error("Couldn't leave", err.message);
                throw err;
              })
          }
        />
      )}
    </section>
  );
}
