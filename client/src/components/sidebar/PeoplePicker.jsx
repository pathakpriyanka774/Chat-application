import { Check, LoaderCircle, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { sideOfConv, useSide } from "../../lib/access";
import { api } from "../../lib/api";
import { useAuth } from "../../store/auth";
import { useChat } from "../../store/chat";
import { toast } from "../../store/toast";
import { UserAvatar } from "../common/Avatar";
import { Modal } from "../common/Modal";

/**
 * mode "chat"  — pick one person, open the direct chat
 * mode "group" — name + pick members, create group
 * mode "add"   — pick members to add to an existing group
 */
export function PeoplePicker({ mode, conversation, onClose }) {
  const navigate = useNavigate();
  const online = useChat((s) => s.online);
  const [query, setQuery] = useState("");
  const [users, setUsers] = useState(null);
  const [selected, setSelected] = useState([]);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useSide();
  const side = conversation ? sideOfConv(conversation, useAuth.getState().user) : current; // adding to a group: its side
  const exclude = useMemo(() => new Set(conversation?.participants.map((p) => p.user._id) ?? []), [conversation]);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api(`/users${api.qs({ search: query.trim(), limit: 50, side })}`, { signal: ctrl.signal })
        .then(({ users }) => setUsers(users.filter((u) => !exclude.has(u._id))))
        .catch((err) => err.name !== "AbortError" && setUsers([]));
    }, query ? 200 : 0);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query, exclude, side]);

  const toggle = (u) =>
    setSelected((s) => (s.some((x) => x._id === u._id) ? s.filter((x) => x._id !== u._id) : [...s, u]));

  async function pick(u) {
    if (mode !== "chat") return toggle(u);
    setBusy(true);
    try {
      const id = await useChat.getState().openDirect(u._id, side);
      onClose();
      navigate(`/c/${id}`);
    } catch (err) {
      toast.error("Couldn't start the chat", err.message);
      setBusy(false);
    }
  }

  async function submit() {
    setBusy(true);
    try {
      const ids = selected.map((u) => u._id);
      if (mode === "group") {
        const id = await useChat.getState().createGroup({ name: name.trim(), description: description.trim(), memberIds: ids, side });
        onClose();
        navigate(`/c/${id}`);
        toast.success("Group created", name.trim());
      } else {
        await useChat.getState().addMembers(conversation._id, ids);
        toast.success(ids.length === 1 ? "Member added" : `${ids.length} members added`);
        onClose();
      }
    } catch (err) {
      toast.error(mode === "group" ? "Couldn't create the group" : "Couldn't add members", err.message);
      setBusy(false);
    }
  }

  const title = mode === "chat" ? "New chat" : mode === "group" ? "New group" : "Add members";
  const canSubmit = selected.length > 0 && (mode !== "group" || name.trim());

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        mode !== "chat" && (
          <>
            <button className="btn btn-soft" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={!canSubmit || busy} onClick={submit}>
              {busy && <LoaderCircle size={17} className="spinner" />}
              {mode === "group" ? "Create group" : `Add ${selected.length || ""}`.trim()}
            </button>
          </>
        )
      }
    >
      <div className="modal-body picker">
        {mode === "group" && (
          <>
            <label className="field">
              <span>Group name</span>
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Design crew" autoFocus />
            </label>
            <label className="field">
              <span>Description (optional)</span>
              <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} maxLength={300} placeholder="What is this group about?" />
            </label>
          </>
        )}
        {selected.length > 0 && (
          <ul className="chips" aria-label="Selected people">
            {selected.map((u) => (
              <li key={u._id}>
                <UserAvatar user={u} size={22} />
                {u.displayName.split(" ")[0]}
                <button onClick={() => toggle(u)} aria-label={`Remove ${u.displayName}`}>
                  <X size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <label className="search">
          <Search size={17} />
          <span className="sr-only">Search people</span>
          <input className="input" placeholder="Search by name or username" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus={mode !== "group"} />
        </label>
        <ul className="people scroll" aria-busy={!users}>
          {!users && <li className="empty"><LoaderCircle className="spinner" size={20} /></li>}
          {users?.length === 0 && (
            <li className="empty">
              <p>{query ? `Nobody matches “${query}”.` : "Everyone is already here."}</p>
            </li>
          )}
          {users?.map((u) => {
            const on = selected.some((x) => x._id === u._id);
            return (
              <li key={u._id}>
                <button className="person" onClick={() => pick(u)} aria-pressed={mode !== "chat" ? on : undefined} disabled={busy && mode === "chat"}>
                  <UserAvatar user={u} size={40} online={Boolean(online[u._id])} />
                  <span>
                    <strong>{u.displayName}</strong>
                    <small>@{u.username}</small>
                  </span>
                  {mode !== "chat" && <span className={`check ${on ? "on" : ""}`}>{on && <Check size={14} strokeWidth={3} />}</span>}
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}
