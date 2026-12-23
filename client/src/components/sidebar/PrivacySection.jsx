import { Check, ChevronRight, LoaderCircle, Lock, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../../lib/api";
import { useAuth } from "../../store/auth";
import { peerOf, useChat } from "../../store/chat";
import { toast } from "../../store/toast";
import { UserAvatar } from "../common/Avatar";
import { Modal } from "../common/Modal";

const MODES = [
  ["everyone", "Everyone"],
  ["selected", "Selected"],
  ["nobody", "Nobody"],
];

export const FIELDS = {
  phone: { label: "Phone number", empty: "Add one in your profile first" },
  email: { label: "Email", empty: "" },
};

/** "Nobody", "Everyone", "3 people" — who sees one detail. */
export function audienceText(privacy, field) {
  const mode = privacy?.[field] || "nobody";
  if (mode !== "selected") return mode === "everyone" ? "Everyone" : "Nobody";
  const n = privacy[`${field}Allow`]?.length || 0;
  return n === 1 ? "1 person" : `${n} people`;
}

/** People I could choose: everyone I have a one-to-one chat with, then search results. */
function useCandidates(query, chosenIds) {
  const me = useAuth((s) => s.user._id);
  const conversations = useChat((s) => s.conversations);
  const fromChats = useMemo(() => {
    const seen = new Map();
    for (const c of Object.values(conversations)) {
      if (c.type !== "direct") continue;
      const p = peerOf(c, me);
      if (p?._id && !seen.has(p._id)) seen.set(p._id, p);
    }
    return [...seen.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
  }, [conversations, me]);
  const [found, setFound] = useState([]);
  const [extra, setExtra] = useState([]); // chosen earlier, no chat any more: looked up by id

  useEffect(() => {
    const known = new Set(fromChats.map((u) => u._id));
    const missing = chosenIds.filter((id) => !known.has(id));
    if (!missing.length) return;
    Promise.all(missing.map((id) => api(`/users/${id}`).then((r) => r.user, () => ({ _id: id, displayName: "Someone you can't reach now", username: "" })))).then(setExtra);
    // Only once: what was chosen when the list opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) return setFound([]);
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api(`/users${api.qs({ search: q, limit: 30 })}`, { signal: ctrl.signal })
        .then(({ users }) => setFound(users))
        .catch(() => {});
    }, 200);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query]);

  return useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = new Map();
    for (const u of [...extra, ...fromChats, ...found]) if (!all.has(u._id)) all.set(u._id, u);
    const list = [...all.values()];
    return q ? list.filter((u) => u.displayName.toLowerCase().includes(q) || u.username?.toLowerCase().includes(q)) : list;
  }, [extra, fromChats, found, query]);
}

function ChoosePeople({ field, initial, onClose, onSave }) {
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(() => new Set(initial));
  const [busy, setBusy] = useState(false);
  const people = useCandidates(query, initial);
  const toggle = (id) =>
    setChosen((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const chips = people.filter((u) => chosen.has(u._id));

  return (
    <Modal
      title={`Who can see your ${field === "phone" ? "phone number" : "email"}`}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button className="btn btn-soft" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn btn-primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave([...chosen]);
                onClose();
              } catch (err) {
                toast.error("Not saved", err.message);
                setBusy(false);
              }
            }}
          >
            {busy && <LoaderCircle size={15} className="spinner" />} Save
          </button>
        </>
      }
    >
      <div className="modal-body picker">
        {chips.length > 0 && (
          <ul className="chips" aria-label="Chosen people">
            {chips.map((u) => (
              <li key={u._id}>
                <UserAvatar user={u} size={22} />
                {u.displayName.split(" ")[0]}
                <button onClick={() => toggle(u._id)} aria-label={`Remove ${u.displayName}`}>
                  <X size={13} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <label className="search">
          <Search size={17} />
          <span className="sr-only">Search people</span>
          <input className="input" placeholder="Search by name or username" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
        <ul className="people scroll">
          {people.length === 0 && (
            <li className="empty">
              <p>{query ? `Nobody matches “${query}”.` : "People you chat with one-to-one show here. Search to find others."}</p>
            </li>
          )}
          {people.map((u) => {
            const on = chosen.has(u._id);
            return (
              <li key={u._id}>
                <button className="person" onClick={() => toggle(u._id)} aria-pressed={on}>
                  <UserAvatar user={u} size={40} />
                  <span>
                    <strong>{u.displayName}</strong>
                    {u.username && <small>@{u.username}</small>}
                  </span>
                  <span className={`check ${on ? "on" : ""}`}>{on && <Check size={14} strokeWidth={3} />}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </Modal>
  );
}

function FieldPrivacy({ field }) {
  const user = useAuth((s) => s.user);
  const privacy = user.privacy || {};
  const mode = privacy[field] || "nobody";
  const allow = privacy[`${field}Allow`] || [];
  const [choosing, setChoosing] = useState(false);
  const save = (patch) => useAuth.getState().updateProfile({ privacy: patch });
  const pick = (next) => {
    if (next === mode) return;
    // "Selected" with nobody chosen yet: choose first.
    if (next === "selected" && !allow.length) return setChoosing(true);
    save({ [field]: next }).catch((err) => toast.error("Not saved", err.message));
  };
  const value = field === "phone" ? user.phone : user.email;

  return (
    <div className="privacy-field">
      <div className="privacy-head">
        <strong>{FIELDS[field].label}</strong>
        <small>{value || FIELDS[field].empty}</small>
      </div>
      <div className="segmented" role="radiogroup" aria-label={`Who can see your ${FIELDS[field].label.toLowerCase()}`}>
        {MODES.map(([id, label]) => (
          <button key={id} role="radio" aria-checked={mode === id} aria-selected={mode === id} onClick={() => pick(id)}>
            {label}
          </button>
        ))}
      </div>
      {mode === "selected" && (
        <button className="privacy-people" onClick={() => setChoosing(true)}>
          <span>{allow.length === 1 ? "1 person can see it" : `${allow.length} people can see it`}</span>
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      )}
      {choosing && (
        <ChoosePeople
          field={field}
          initial={allow}
          onClose={() => setChoosing(false)}
          onSave={(ids) => save({ [`${field}Allow`]: ids, [field]: ids.length ? "selected" : "nobody" })}
        />
      )}
    </div>
  );
}

/** Settings, Privacy: who sees my phone number and email. */
export function PrivacySection() {
  return (
    <section id="privacy">
      <h2 className="side-label">
        <Lock size={13} /> Privacy
      </h2>
      <p className="panel-hint">Who can see your phone number and email on your profile. Everyone means anyone who can open your profile.</p>
      <FieldPrivacy field="phone" />
      <FieldPrivacy field="email" />
    </section>
  );
}
