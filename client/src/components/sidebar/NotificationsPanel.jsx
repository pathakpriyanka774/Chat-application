import { ArrowLeft, Bell, BellOff, Building2, Check, NotebookPen, ShieldCheck, Trash2, UserMinus, UserPlus, Users, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { hasBothSides } from "../../lib/access";
import { api } from "../../lib/api";
import { formatRelative } from "../../lib/format";
import { useAuth } from "../../store/auth";
import { useChat } from "../../store/chat";
import { useNotifications } from "../../store/notifications";
import { usePads } from "../../store/pads";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { Avatar, UserAvatar } from "../common/Avatar";

/** The small sign on each picture: what kind of thing happened. */
const MARK = {
  "org.request": UserPlus,
  "org.joined": Building2,
  "org.declined": Building2,
  "org.removed": UserMinus,
  "org.owner": ShieldCheck,
  "group.added": Users,
  "group.removed": UserMinus,
  "group.admin": ShieldCheck,
  "group.deleted": Trash2,
  "chat.deleted": Trash2,
  "pad.ask": NotebookPen,
};

/** Something taken away: a quieter mark. */
const QUIET = new Set(["org.declined", "org.removed", "group.removed", "group.deleted", "chat.deleted"]);

/** How an answered request ended. */
const OUTCOME = {
  "org.request": { approved: "You let them in", declined: "You declined", withdrawn: "No longer waiting" },
  "pad.ask": { approved: "They can edit now", withdrawn: "No longer waiting" },
};

function Line({ n }) {
  const who = <b>{n.actor?.displayName || "Someone"}</b>;
  const org = <b>{n.organization?.name || "the organization"}</b>;
  const chat = <b>{n.conversation?.name || "a group"}</b>;
  switch (n.type) {
    case "org.request":
      return <>{who} asked to join {org}</>;
    case "org.joined":
      return <>{org} let you in</>;
    case "org.declined":
      return <>{org} didn't accept your request to join</>;
    case "org.removed":
      return <>{who} removed you from {org}</>;
    case "org.owner":
      return <>You now own {org}. {who} left, so join requests come to you.</>;
    case "group.added":
      return <>{who} added you to {chat}</>;
    case "group.removed":
      return <>{who} removed you from {chat}</>;
    case "group.admin":
      return <>{who} made you an admin of {chat}</>;
    case "group.deleted":
      return <>{who} deleted the group {chat}</>;
    case "chat.deleted":
      return <>{who} deleted your chat with them</>;
    case "pad.ask":
      return n.conversation?.name ? <>{who} wants to edit your notepad in {chat}</> : <>{who} wants to edit your notepad</>;
    default:
      return <>Something changed in your account</>;
  }
}

/** Bell at the top of Chats. A number for what's new; a dot while a request still waits for an answer. */
export function NotificationsButton() {
  const unseen = useNotifications((s) => s.unseen);
  const waiting = useNotifications((s) => s.items.some((n) => n.state === "pending"));
  const label = unseen ? `Notifications, ${unseen} new` : waiting ? "Notifications, a request is waiting" : "Notifications";
  return (
    <button className="icon-btn bell-btn" onClick={() => useUI.getState().setSection("notifications")} aria-label={label} title="Notifications">
      <Bell size={19} />
      {unseen > 0 ? <span className="bell-badge">{unseen > 9 ? "9+" : unseen}</span> : waiting && <span className="bell-dot" />}
    </button>
  );
}

export function NotificationsPanel() {
  const navigate = useNavigate();
  const items = useNotifications((s) => s.items);
  const loaded = useNotifications((s) => s.loaded);
  const error = useNotifications((s) => s.error);
  const unseen = useNotifications((s) => s.unseen);
  const user = useAuth((s) => s.user);
  const conversations = useChat((s) => s.conversations);
  const [busy, setBusy] = useState(null);
  // New when you opened the list (or since): they stay marked while you're here.
  const [fresh, setFresh] = useState(() => new Set(items.filter((n) => !n.seen).map((n) => n._id)));

  const retry = () => useNotifications.getState().load().catch(() => {});
  useEffect(() => {
    if (!loaded) useNotifications.getState().load().catch(() => {}); // the list shows what went wrong
  }, [loaded]);

  useEffect(() => {
    const arrived = items.filter((n) => !n.seen && !fresh.has(n._id));
    if (arrived.length) setFresh((f) => new Set([...f, ...arrived.map((n) => n._id)]));
    // Seen the moment the list is on screen, even if you leave right away.
    if (unseen) useNotifications.getState().markSeen();
  }, [items, unseen, fresh]);

  const back = () => useUI.getState().setSection("chats");

  /** Where tapping a notification takes you, if anywhere. */
  function targetOf(n) {
    const conv = n.conversation && conversations[n.conversation._id];
    const openChat = (then) => () => {
      useUI.getState().setSection("chats");
      then?.();
      navigate(`/c/${conv._id}`);
    };
    if ((n.type === "group.added" || n.type === "group.admin") && conv) return openChat();
    if (n.type === "pad.ask" && conv) return openChat(() => useUI.getState().openPad(n.pad));
    if (n.type === "org.joined" && user?.organization) {
      return () => {
        if (hasBothSides(user)) useUI.getState().setSide("org");
        back();
      };
    }
    if ((n.type === "org.owner" || n.type === "org.request") && user?.organization?.isOwner) return () => useUI.getState().setSection("profile");
    return null;
  }

  async function answer(n, yes) {
    setBusy(n._id);
    const name = n.actor?.displayName || "They";
    try {
      if (n.type === "org.request") {
        await api(`/organization/requests/${n.actor._id}`, { method: yes ? "POST" : "DELETE" });
        useNotifications.getState().update({ _id: n._id, state: yes ? "approved" : "declined" });
        if (yes) toast.success(`${name} is in ${n.organization.name}`);
      } else if (yes) {
        await usePads.getState().allowEdit(n.pad, n.conversation._id, n.actor._id);
        useNotifications.getState().update({ _id: n._id, state: "approved" });
        toast.success(`${name} can edit now`);
      } else {
        await useNotifications.getState().remove(n._id);
      }
    } catch (err) {
      if (err.status === 404) useNotifications.getState().update({ _id: n._id, state: "withdrawn" });
      toast.error(yes ? "Couldn't let them in" : "Couldn't decline", err.message);
    }
    setBusy(null);
  }

  const remove = (n) => useNotifications.getState().remove(n._id).catch((err) => toast.error("Couldn't remove it", err.message));

  const row = (n) => {
    const Mark = MARK[n.type] || Bell;
    const go = targetOf(n);
    const Main = go ? "button" : "div";
    const pending = n.state === "pending";
    const outcome = OUTCOME[n.type]?.[n.state];
    return (
      <li key={n._id} className={`notice ${fresh.has(n._id) ? "is-new" : ""}`}>
        <Main className="notice-main" {...(go && { type: "button", onClick: go })}>
          <span className="notice-pic">
            {n.actor ? <UserAvatar user={n.actor} size={44} /> : <Avatar name={n.organization?.name || n.conversation?.name || "?"} seed={n.organization?._id} size={44} group />}
            <span className={`notice-mark ${QUIET.has(n.type) ? "is-quiet" : n.type === "pad.ask" ? "is-pad" : ""}`} aria-hidden="true">
              <Mark size={11} strokeWidth={2.5} />
            </span>
          </span>
          <span className="notice-text">
            <span className="notice-line">
              <Line n={n} />
            </span>
            <span className="notice-meta">
              <time dateTime={n.at}>{formatRelative(n.at)}</time>
              {outcome && (
                <span className={`notice-outcome is-${n.state}`}>
                  {n.state === "approved" && <Check size={12} strokeWidth={2.6} />}
                  {outcome}
                </span>
              )}
            </span>
          </span>
        </Main>
        {pending ? (
          <div className="notice-actions">
            <button className="btn btn-primary btn-sm" disabled={busy === n._id} onClick={() => answer(n, true)}>
              {n.type === "org.request" ? "Let in" : "Allow"}
            </button>
            <button className="btn btn-soft btn-sm" disabled={busy === n._id} onClick={() => answer(n, false)}>
              {n.type === "org.request" ? "Decline" : "Not now"}
            </button>
          </div>
        ) : (
          <button className="icon-btn sm notice-x" onClick={() => remove(n)} aria-label="Remove notification" title="Remove">
            <X size={15} />
          </button>
        )}
      </li>
    );
  };

  const waiting = items.filter((n) => n.state === "pending");
  const rest = items.filter((n) => n.state !== "pending");

  return (
    <div className="side notices">
      <header className="side-head notices-head">
        <button className="icon-btn" onClick={back} aria-label="Back to chats">
          <ArrowLeft size={20} />
        </button>
        <h1>Notifications</h1>
        {rest.length > 0 && (
          <button className="btn btn-ghost btn-sm notices-clear" onClick={() => useNotifications.getState().clear().catch((err) => toast.error("Couldn't clear", err.message))}>
            Clear
          </button>
        )}
      </header>
      <div className="side-scroll scroll">
        {!loaded && error ? (
          <div className="calls-empty notices-empty" role="alert">
            <div className="contour-mark" aria-hidden="true">
              <BellOff size={26} />
            </div>
            <h3>Couldn't load notifications</h3>
            <p>{error}</p>
            <button className="btn btn-soft btn-sm" onClick={retry}>
              Try again
            </button>
          </div>
        ) : !loaded ? (
          <ul className="notice-list" aria-busy="true">
            {Array.from({ length: 4 }, (_, i) => (
              <li key={i} className="notice">
                <span className="notice-main">
                  <span className="skeleton" style={{ width: 44, height: 44, borderRadius: "50%" }} />
                  <span className="notice-text">
                    <span className="skeleton" style={{ width: "80%", height: 12 }} />
                    <span className="skeleton" style={{ width: "30%", height: 10 }} />
                  </span>
                </span>
              </li>
            ))}
          </ul>
        ) : items.length === 0 ? (
          <div className="calls-empty notices-empty">
            <div className="contour-mark" aria-hidden="true">
              <Bell size={26} />
            </div>
            <h3>You're all caught up</h3>
            <p>Join requests, groups you're added to and other changes to your account show up here.</p>
          </div>
        ) : (
          <>
            {waiting.length > 0 && (
              <>
                <h2 className="side-label">Waiting for you</h2>
                <ul className="notice-list">{waiting.map(row)}</ul>
              </>
            )}
            {rest.length > 0 && (
              <>
                {waiting.length > 0 && <h2 className="side-label">Earlier</h2>}
                <ul className="notice-list">{rest.map(row)}</ul>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
