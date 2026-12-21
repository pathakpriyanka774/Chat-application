import { Building2, Check, Clock, Copy, LoaderCircle, LogOut, RefreshCw, UserCheck, UserMinus, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { formatRelative } from "../../lib/format";
import { useAuth } from "../../store/auth";
import { toast } from "../../store/toast";
import { UserAvatar } from "../common/Avatar";
import { Confirm } from "../common/Confirm";
import { Modal } from "../common/Modal";
import { JoinForm } from "../org/JoinForm";

/** For the owner: everyone in the organization, with a way to take them out. */
function PeopleDialog({ name, onClose }) {
  const [users, setUsers] = useState(null);
  const [removing, setRemoving] = useState(null);

  useEffect(() => {
    api("/users?limit=100&side=org")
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

/** For the owner: who asked to join, to let in or not. */
function RequestsDialog({ name, onClose }) {
  const count = useAuth((s) => s.user.organization?.requests ?? 0);
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(null);

  // Again whenever the count changes: someone asked, or withdrew.
  useEffect(() => {
    api("/organization/requests")
      .then(({ requests }) => setList(requests))
      .catch((err) => {
        setList([]);
        toast.error("Couldn't load the requests", err.message);
      });
  }, [count]);

  async function answer(r, approve) {
    setBusy(r.user._id);
    try {
      await api(`/organization/requests/${r.user._id}`, { method: approve ? "POST" : "DELETE" });
      setList((l) => l.filter((x) => x.user._id !== r.user._id));
      if (approve) toast.success(`${r.user.displayName} is in ${name}`);
      else toast.info(`${r.user.displayName}'s request was declined`);
    } catch (err) {
      toast.error("That didn't work", err.message);
    }
    setBusy(null);
  }

  return (
    <Modal title={`Requests to join ${name}`} onClose={onClose} width={440}>
      <div className="modal-body picker">
        <ul className="people scroll" aria-busy={!list}>
          {!list && (
            <li className="empty">
              <LoaderCircle className="spinner" size={20} />
            </li>
          )}
          {list?.length === 0 && (
            <li className="empty">
              <p>No one is waiting. People who use your invite code appear here.</p>
            </li>
          )}
          {list?.map((r) => (
            <li key={r.user._id} className="person">
              <UserAvatar user={r.user} size={40} />
              <span>
                <strong>{r.user.displayName}</strong>
                <small>
                  @{r.user.username} · {r.orgOnly ? "new account" : "public account"} · asked {formatRelative(r.since)}
                </small>
              </span>
              <button className="icon-btn" onClick={() => answer(r, false)} disabled={busy === r.user._id} aria-label={`Decline ${r.user.displayName}`} title="Decline">
                <X size={18} />
              </button>
              <button className="icon-btn accept" onClick={() => answer(r, true)} disabled={busy === r.user._id} aria-label={`Let ${r.user.displayName} in`} title="Let in">
                <Check size={18} />
              </button>
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

/**
 * Profile: who can find me. On the public side everyone, unless I'm private. In an organization,
 * its people; a public account in one has both sides.
 */
export function OrganizationSection() {
  const user = useAuth((s) => s.user);
  const [dialog, setDialog] = useState(null); // join | create | people | requests | code | leave | cancel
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
      {!user.orgOnly && (
        <div className="setting-row">
          <span>
            <strong>Private account</strong>
            <small>
              {user.isPrivate ? "Only people you already chat with can find or message you. You can still message others." : "Anyone on ChitChat can find and message you."}
              {org ? ` This is about your public side; in ${org.name}, its people find you.` : ""}
            </small>
          </span>
          <button role="switch" className="switch" aria-checked={Boolean(user.isPrivate)} aria-label="Private account" disabled={busy} onClick={() => setPrivate(!user.isPrivate)} />
        </div>
      )}
      {org ? (
        <>
          <div className="org-card">
            <Building2 size={20} aria-hidden="true" />
            <span>
              <strong>{org.name}</strong>
              <small>
                {user.orgOnly
                  ? "Your account is for this organization: only its people can find and message you."
                  : "Its people find you there. Switch between Public and the organization at the top of your chats."}
              </small>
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
              <button className={`btn btn-sm ${org.requests ? "btn-primary" : "btn-soft"}`} onClick={() => setDialog("requests")}>
                <UserCheck size={15} /> Requests{org.requests ? ` (${org.requests})` : ""}
              </button>
            )}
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
      ) : user.pending ? (
        <>
          <div className="org-card is-pending">
            <Clock size={20} aria-hidden="true" />
            <span>
              <strong>Waiting for {user.pending.name}</strong>
              <small>You asked to join {formatRelative(user.pending.since)}. You're in as soon as its admin approves it.</small>
            </span>
          </div>
          <div className="org-actions">
            <button className="btn btn-ghost btn-sm" onClick={() => setDialog("cancel")}>
              <X size={15} /> Withdraw request
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="setting-row">
            <span>
              <strong>Organization</strong>
              <small>None. Join one to also chat with its people, with one tap between them and your public chats.</small>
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

      {(dialog === "join" || dialog === "create") && <JoinForm kind={dialog} onClose={close} />}
      {dialog === "people" && org && <PeopleDialog name={org.name} onClose={close} />}
      {dialog === "requests" && org && <RequestsDialog name={org.name} onClose={close} />}
      {dialog === "cancel" && user.pending && (
        <Confirm
          title="Withdraw your request?"
          body={`${user.pending.name}'s admin won't see it any more. You can ask again with the code.`}
          confirmLabel="Withdraw"
          onClose={close}
          onConfirm={() =>
            useAuth
              .getState()
              .cancelJoinRequest()
              .catch((err) => {
                toast.error("Couldn't withdraw it", err.message);
                throw err;
              })
          }
        />
      )}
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
          body={`You also leave its groups, and you can't write to its people any more. ${
            user.orgOnly
              ? `Your account becomes a public one: anyone on ChitChat will be able to find you, unless you make it private.`
              : "Your public chats stay as they are."
          }${org.isOwner ? " Someone else in the organization becomes its owner; if there's no one, it's removed." : ""}`}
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
