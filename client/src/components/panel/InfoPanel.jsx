import {
  Bell,
  BellOff,
  Camera,
  Ellipsis,
  Eraser,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Link2,
  LoaderCircle,
  Lock,
  LogOut,
  Mic,
  Pencil,
  Phone,
  Pin,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserMinus,
  UserPlus,
  Video,
  X,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { api, uploadFile } from "../../lib/api";
import { fileUrl, openMessages, safetyNumber } from "../../lib/e2ee";
import { dragSource } from "../../lib/drag";
import { formatLastSeen, formatListTime, hostOf, plural } from "../../lib/format";
import { messagePreview } from "../../lib/preview";
import { useMediaQuery, WIDE } from "../../hooks/useMediaQuery";
import { useAuth } from "../../store/auth";
import { conversationTitle, peerOf, useChat } from "../../store/chat";
import { sourceOf, useSaved } from "../../store/saved";
import { toast } from "../../store/toast";
import { trustOf, useTrust } from "../../store/trust";
import { useUI } from "../../store/ui";
import { Avatar, ConversationAvatar, UserAvatar } from "../common/Avatar";
import { SecureImage } from "../common/SecureImage";
import { Confirm } from "../common/Confirm";
import { DeleteChatDialog } from "../common/DeleteChatDialog";
import { Menu } from "../common/Popover";
import { FileCard, VoicePlayer } from "../chat/Attachments";
import { SaveButton } from "../saved/SaveButton";
import { PeoplePicker } from "../sidebar/PeoplePicker";

const callsSoon = () => toast.info("Calls are coming soon", "For now, send a voice message with the mic button.");

function Highlight({ text, query }) {
  const i = text.toLowerCase().indexOf(query.toLowerCase());
  if (i < 0) return text;
  const start = Math.max(0, i - 30);
  return (
    <>
      {start > 0 && "…"}
      {text.slice(start, i)}
      <mark>{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  );
}

function SearchSection({ conv, query, setQuery, autoFocus, afterJump }) {
  const [results, setResults] = useState(null);
  const [progress, setProgress] = useState(null);
  const q = useDeferredValue(query.trim());
  const inputRef = useRef(null);

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    if (q.length < 2) return setResults(null);
    const ctrl = new AbortController();
    // Messages are end-to-end encrypted, so search runs here, on decrypted history.
    const t = setTimeout(() => {
      setProgress({ scanned: 0, searching: true });
      useChat
        .getState()
        .searchMessages(conv._id, q, { signal: ctrl.signal, onProgress: (p) => setProgress({ ...p, searching: true }) })
        .then(({ items, scanned, complete }) => {
          setResults(items);
          setProgress({ scanned, complete, searching: false });
        })
        .catch((e) => e.name !== "AbortError" && (setResults([]), setProgress(null)));
    }, 220);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, conv._id]);

  async function open(m) {
    const { thread } = await useChat.getState().jumpToMessage(conv._id, m);
    if (thread) useUI.getState().openThread(thread);
    else afterJump();
  }

  return (
    <section className="panel-section">
      <label className="search">
        <Search size={17} />
        <span className="sr-only">Search in conversation</span>
        <input ref={inputRef} className="input" placeholder="Search in conversation" value={query} onChange={(e) => setQuery(e.target.value)} />
        {query && (
          <button className="icon-btn sm search-clear" onClick={() => setQuery("")} aria-label="Clear search">
            <X size={15} />
          </button>
        )}
      </label>
      {!results && progress?.searching && (
        <p className="panel-hint">
          <Lock size={13} /> Searching on this device… {progress.scanned} messages checked
        </p>
      )}
      {results && (
        <div className="search-results">
          <p className="panel-hint">
            {results.length ? plural(results.length, "result") : `No messages contain “${q}”`}
            {progress && !progress.complete && !progress.searching && ` in the latest ${progress.scanned} messages`}
          </p>
          <ul>
            {results.map((m) => (
              <li key={m._id}>
                <button className="search-hit" onClick={() => open(m)}>
                  <UserAvatar user={m.sender} size={32} />
                  <span>
                    <span className="hit-top">
                      <strong>{m.sender?.displayName}</strong>
                      <time>{formatListTime(m.createdAt)}</time>
                    </span>
                    <span className="hit-text">
                      <Highlight text={m.text} query={q} />
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

const TABS = [
  { id: "image", label: "Media", icon: ImageIcon, count: (c) => c.image + c.video },
  { id: "file", label: "Files", icon: FileText, count: (c) => c.file },
  { id: "link", label: "Links", icon: Link2, count: (c) => c.link },
  { id: "audio", label: "Voice", icon: Mic, count: (c) => c.voice + c.audio },
];

function SharedSection({ conv }) {
  const [tab, setTab] = useState("image");
  const [counts, setCounts] = useState(null);
  const [data, setData] = useState({});
  const lastId = conv.lastMessage?._id;
  const open = useUI((s) => s.openLightbox);

  async function load(kind, more = false) {
    const prev = data[kind];
    const before = more ? prev?.items.at(-1)?.createdAt : undefined;
    setData((d) => ({ ...d, [kind]: { ...(more ? prev : { items: [] }), loading: true } }));
    try {
      const r = await api(`/conversations/${conv._id}/media${api.qs({ kind, before, limit: kind === "image" ? 24 : 15 })}`);
      r.items = await openMessages(r.items);
      setData((d) => ({ ...d, [kind]: { items: more ? [...prev.items, ...r.items] : r.items, hasMore: r.hasMore, loading: false } }));
    } catch {
      setData((d) => ({ ...d, [kind]: { ...d[kind], loading: false } }));
    }
  }

  useEffect(() => {
    api(`/conversations/${conv._id}/media/summary`)
      .then(({ counts }) => setCounts(counts))
      .catch(() => {});
    load(tab);
    // Refresh when new messages arrive or the chat is cleared.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conv._id, lastId, conv.clearedAt]);

  // Knowing what's already saved lets the bookmarks show it.
  useEffect(() => void useSaved.getState().load().catch(() => {}), []);
  const drag = (attachments, source, text) => dragSource(() => ({ from: "chat", attachments, source, text }));

  useEffect(() => {
    if (!data[tab]) load(tab);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const state = data[tab];
  const images = useMemo(
    () => (data.image?.items || []).flatMap((m) => m.attachments.filter((a) => a.kind === "image" || a.kind === "video").map((a) => ({ ...a, source: sourceOf(m, conv._id) }))),
    [data.image, conv._id]
  );

  let body;
  if (!state || (state.loading && !state.items.length)) {
    body = (
      <div className="media-grid">
        {Array.from({ length: 6 }, (_, i) => (
          <span key={i} className="skeleton media-cell" />
        ))}
      </div>
    );
  } else if (!state.items.length) {
    body = <p className="panel-hint">Nothing shared here yet.</p>;
  } else if (tab === "image") {
    const pictures = images.filter((a) => a.kind === "image");
    body = (
      <div className="media-grid">
        {images.map((a) =>
          <div key={a.url} className="savable" {...drag([a], a.source)}>
            {a.kind === "image" ? (
            <button
              className="media-cell"
              onClick={() => open(pictures, pictures.indexOf(a))}
              aria-label={`Open ${a.name || "image"}`}
            >
              <SecureImage a={a} alt="" decoding="async" draggable={false} />
            </button>
          ) : (
            <button
              className="media-cell video"
              onClick={() => fileUrl(a).then((u) => window.open(u, "_blank", "noopener"))}
              aria-label="Open video"
            >
              <Video size={20} />
            </button>
            )}
            <SaveButton attachment={a} source={a.source} />
          </div>
        )}
      </div>
    );
  } else if (tab === "file") {
    body = (
      <ul className="shared-list">
        {state.items.flatMap((m) =>
          m.attachments
            .filter((a) => a.kind === "file")
            .map((a) => (
              <li key={a.url} className="savable" {...drag([a], sourceOf(m, conv._id))}>
                <FileCard a={a} compact />
                <SaveButton attachment={a} source={sourceOf(m, conv._id)} />
              </li>
            ))
        )}
      </ul>
    );
  } else if (tab === "link") {
    body = (
      <ul className="shared-list">
        {state.items.flatMap((m) =>
          m.links.map((url) => (
            <li key={m._id + url} className="savable" {...drag([], sourceOf(m, conv._id), url)}>
              <a className="link-row" draggable={false} href={url} target="_blank" rel="noopener noreferrer nofollow">
                <span className="link-icon">
                  <Link2 size={17} />
                </span>
                <span>
                  <strong>{hostOf(url)}</strong>
                  <small>{url}</small>
                </span>
                <ExternalLink size={15} className="link-out" />
              </a>
              <SaveButton link={url} source={sourceOf(m, conv._id)} />
            </li>
          ))
        )}
      </ul>
    );
  } else {
    body = (
      <ul className="shared-list">
        {state.items.flatMap((m) =>
          m.attachments
            .filter((a) => a.kind === "voice" || a.kind === "audio")
            .map((a) => (
              <li key={a.url} className="voice-row savable" {...drag([a], sourceOf(m, conv._id))}>
                <small>
                  {m.sender?.displayName}, {formatListTime(m.createdAt)}
                </small>
                <VoicePlayer a={a} />
                <SaveButton attachment={a} source={sourceOf(m, conv._id)} />
              </li>
            ))
        )}
      </ul>
    );
  }

  return (
    <section className="panel-section">
      <h3 className="panel-label">Shared in this chat</h3>
      <div className="segmented tabs" role="tablist" aria-label="Shared content">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
            {t.label}
            {counts && <span className="count">{t.count(counts)}</span>}
          </button>
        ))}
      </div>
      {body}
      {state?.hasMore && (
        <button className="btn btn-soft btn-sm btn-block" onClick={() => load(tab, true)} disabled={state.loading}>
          {state.loading && <LoaderCircle size={15} className="spinner" />} Show more
        </button>
      )}
    </section>
  );
}

function PinnedSection({ conv }) {
  const pins = useChat((s) => s.pins[conv._id]);
  const me = useAuth((s) => s.user._id);
  if (!pins?.length) return null;
  return (
    <section className="panel-section">
      <h3 className="panel-label">
        <Pin size={13} /> {plural(pins.length, "pinned message")}
      </h3>
      <ul className="pinned-list">
        {pins.map((m) => (
          <li key={m._id}>
            <button onClick={() => useChat.getState().jumpToMessage(conv._id, m)}>
              <strong>{m.sender?.displayName}</strong>
              <span>{messagePreview({ ...m, sender: { _id: "x" } }, me)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SafetyNumber({ peer }) {
  const [code, setCode] = useState(null);
  useEffect(() => {
    let live = true;
    safetyNumber(peer).then((c) => live && setCode(c));
    return () => {
      live = false;
    };
  }, [peer]);
  if (!code) return null;
  const groups = code.match(/.{5}/g);
  return (
    <div className="safety-number" aria-label={`Safety number ${groups.join(" ")}`}>
      {groups.map((g, i) => (
        <span key={i}>{g}</span>
      ))}
    </div>
  );
}

/**
 * How this chat is protected, and the tools to check it: the safety number (compare it in
 * person or on a call; if it matches, nobody in between can read your messages) and a
 * warning if a contact's key has changed since you first talked.
 */
function EncryptionSection({ conv, peer, me }) {
  const records = useTrust((s) => s.records);
  const isGroup = conv.type === "group";
  const others = conv.participants.map((p) => p.user).filter((u) => u._id !== me);
  const changed = others.filter((u) => trustOf(records, u) === "changed");
  const state = peer ? trustOf(records, peer) : null;
  const missingKeys = others.filter((u) => !u.publicKeys);

  return (
    <section className="panel-section">
      <h3 className="panel-label">Encryption</h3>
      <p className="e2ee-note">
        <Lock size={15} />
        <span>
          Messages, photos, files and voice notes are end-to-end encrypted.{" "}
          {isGroup ? `Only the ${conv.participants.length} members can read them.` : `Only you and ${peer?.displayName} can read them.`} Not even
          ChitChat's server can.
        </span>
      </p>
      {missingKeys.length > 0 && (
        <p className="panel-hint">
          {missingKeys.map((u) => u.displayName).join(", ")} {missingKeys.length > 1 ? "haven't" : "hasn't"} set up encryption yet and will see new
          messages once they sign in again.
        </p>
      )}
      {changed.map((u) => (
        <div key={u._id} className="e2ee-warning" role="alert">
          <ShieldAlert size={17} />
          <span>
            <strong>{u.displayName}'s security code changed.</strong> This can mean someone is intercepting messages. Compare the safety number
            with them before trusting it.
          </span>
          <button className="btn btn-ghost btn-sm" onClick={() => useTrust.getState().accept(u._id)}>
            Accept
          </button>
        </div>
      ))}
      {peer?.publicKeys && state !== "changed" && (
        <>
          <p className="panel-hint">Compare this number with {peer.displayName} in person or on a call. If it matches on both phones, your chat is secure.</p>
          <SafetyNumber peer={peer} />
          <div className="setting-row">
            <span>
              <strong>{state === "verified" ? "Verified" : "Mark as verified"}</strong>
              <small>{state === "verified" ? "You compared safety numbers" : "After the numbers match"}</small>
            </span>
            <button
              role="switch"
              className="switch"
              aria-checked={state === "verified"}
              aria-label="Mark as verified"
              onClick={() => useTrust.getState().setVerified(peer, state !== "verified")}
            />
          </div>
        </>
      )}
    </section>
  );
}

function Members({ conv, me, isAdmin }) {
  const navigate = useNavigate();
  const online = useChat((s) => s.online);
  const lastSeen = useChat((s) => s.lastSeen);
  const [menu, setMenu] = useState(null);
  const [picker, setPicker] = useState(false);
  const [removing, setRemoving] = useState(null);
  const members = useMemo(
    () =>
      [...conv.participants].sort(
        (a, b) =>
          Number(b.user._id === me) - Number(a.user._id === me) ||
          Number(b.role === "admin") - Number(a.role === "admin") ||
          Number(Boolean(online[b.user._id])) - Number(Boolean(online[a.user._id])) ||
          a.user.displayName.localeCompare(b.user.displayName)
      ),
    [conv.participants, me, online]
  );

  const act = (fn, ok) => fn().then(() => ok && toast.success(ok)).catch((e) => toast.error("That didn't work", e.message));

  return (
    <section className="panel-section">
      <div className="panel-label-row">
        <h3 className="panel-label">{plural(members.length, "member")}</h3>
        {isAdmin && (
          <button className="btn btn-ghost btn-sm" onClick={() => setPicker(true)}>
            <UserPlus size={15} /> Add
          </button>
        )}
      </div>
      <ul className="members">
        {members.map((p) => {
          const self = p.user._id === me;
          return (
            <li key={p.user._id}>
              <button
                className="member"
                disabled={self}
                onClick={async () => navigate(`/c/${await useChat.getState().openDirect(p.user._id)}`)}
                title={self ? undefined : `Message ${p.user.displayName}`}
              >
                <UserAvatar user={p.user} size={38} online={!self && Boolean(online[p.user._id])} />
                <span>
                  <strong>{self ? "You" : p.user.displayName}</strong>
                  <small>{self || online[p.user._id] ? "Online" : formatLastSeen(lastSeen[p.user._id] || p.user.lastSeen)}</small>
                </span>
                {p.role === "admin" && <span className="tag">Admin</span>}
              </button>
              {isAdmin && !self && (
                <button
                  className="icon-btn sm"
                  aria-label={`Manage ${p.user.displayName}`}
                  onClick={(e) => setMenu({ anchor: e.currentTarget, p })}
                >
                  <Ellipsis size={17} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {menu && (
        <Menu
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          items={[
            menu.p.role === "admin"
              ? { icon: ShieldOff, label: "Remove as admin", onClick: () => act(() => useChat.getState().setMemberRole(conv._id, menu.p.user._id, "member")) }
              : { icon: ShieldCheck, label: "Make admin", onClick: () => act(() => useChat.getState().setMemberRole(conv._id, menu.p.user._id, "admin"), `${menu.p.user.displayName} is now an admin`) },
            { divider: true },
            { icon: UserMinus, label: "Remove from group", danger: true, onClick: () => setRemoving(menu.p.user) },
          ]}
        />
      )}
      {removing && (
        <Confirm
          title={`Remove ${removing.displayName}?`}
          body="They'll stop receiving messages from this group. You can add them back later."
          confirmLabel="Remove"
          onClose={() => setRemoving(null)}
          onConfirm={() => act(() => useChat.getState().removeMember(conv._id, removing._id), `${removing.displayName} was removed`)}
        />
      )}
      {picker && <PeoplePicker mode="add" conversation={conv} onClose={() => setPicker(false)} />}
    </section>
  );
}

function GroupEditor({ conv, onDone }) {
  const [name, setName] = useState(conv.name);
  const [description, setDescription] = useState(conv.description);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="group-edit"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          await useChat.getState().updateGroup(conv._id, { name: name.trim(), description: description.trim() });
          toast.success("Group updated");
          onDone();
        } catch (err) {
          toast.error("Group not updated", err.message);
          setBusy(false);
        }
      }}
    >
      <label className="field">
        <span>Group name</span>
        <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} autoFocus />
      </label>
      <label className="field">
        <span>Description</span>
        <textarea className="input" rows={3} maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <div className="row-end">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDone}>
          Cancel
        </button>
        <button className="btn btn-primary btn-sm" disabled={busy || !name.trim()}>
          Save
        </button>
      </div>
    </form>
  );
}

export function InfoPanel({ conversationId }) {
  const navigate = useNavigate();
  const wide = useMediaQuery(WIDE);
  const me = useAuth((s) => s.user._id);
  const conv = useChat((s) => s.conversations[conversationId]);
  const online = useChat((s) => s.online);
  const lastSeen = useChat((s) => s.lastSeen);
  const panel = useUI((s) => s.panel);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [uploading, setUploading] = useState(false);
  const photo = useRef(null);
  if (!conv) return null;

  const isGroup = conv.type === "group";
  const peer = peerOf(conv, me);
  const isAdmin = isGroup && conv.participants.find((p) => p.user._id === me)?.role === "admin";
  const searching = query.trim().length >= 2;
  const status = isGroup
    ? plural(conv.participants.length, "member")
    : online[peer?._id]
      ? "Online"
      : formatLastSeen(lastSeen[peer?._id] || peer?.lastSeen);

  async function changePhoto(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploading(true);
    try {
      const a = await uploadFile(file);
      if (a.kind !== "image") throw new Error("Choose an image file");
      await useChat.getState().updateGroup(conv._id, { avatar: a.url });
    } catch (err) {
      toast.error("Photo not updated", err.message);
    }
    setUploading(false);
  }

  const prefs = (patch, label) =>
    useChat
      .getState()
      .updatePrefs(conv._id, patch)
      .then(() => toast.success(label))
      .catch((e) => toast.error("Setting not saved", e.message));

  return (
    <div className="panel">
      <header className="panel-head">
        <h2>{isGroup ? "Group info" : "Contact info"}</h2>
        <button className="icon-btn" onClick={() => useUI.getState().closePanel()} aria-label="Close details">
          <X size={19} />
        </button>
      </header>
      <div className="panel-scroll scroll">
        <section className="panel-hero">
          <div className="profile-photo">
            {isGroup ? <Avatar name={conv.name} src={conv.avatar} seed={conv._id} size={88} group /> : <ConversationAvatar conv={conv} peer={peer} size={88} online={Boolean(online[peer?._id])} />}
            {isAdmin && (
              <>
                <button className="photo-btn" onClick={() => photo.current.click()} aria-label="Change group photo" disabled={uploading}>
                  {uploading ? <LoaderCircle size={16} className="spinner" /> : <Camera size={16} />}
                </button>
                <input ref={photo} type="file" accept="image/png,image/jpeg,image/gif,image/webp" hidden onChange={changePhoto} />
              </>
            )}
          </div>
          {editing ? (
            <GroupEditor conv={conv} onDone={() => setEditing(false)} />
          ) : (
            <>
              <h2>
                {conversationTitle(conv, me)}
                {isAdmin && (
                  <button className="icon-btn sm" onClick={() => setEditing(true)} aria-label="Edit group details">
                    <Pencil size={15} />
                  </button>
                )}
              </h2>
              <p className="hero-sub">{isGroup ? status : `@${peer?.username}`}</p>
              {!isGroup && <p className={`hero-status ${online[peer?._id] ? "is-online" : ""}`}>{status}</p>}
              {(isGroup ? conv.description : peer?.bio) && <p className="hero-bio">{isGroup ? conv.description : peer.bio}</p>}
            </>
          )}
          <div className="quick-actions">
            <button onClick={callsSoon}>
              <Phone size={18} />
              Audio
            </button>
            <button onClick={callsSoon}>
              <Video size={18} />
              Video
            </button>
            <button onClick={() => useUI.getState().openPanel("search")} aria-pressed={panel === "search"}>
              <Search size={18} />
              Search
            </button>
            <button onClick={() => prefs({ muted: !conv.muted }, conv.muted ? "Notifications on" : "Notifications muted")} aria-pressed={conv.muted}>
              {conv.muted ? <BellOff size={18} /> : <Bell size={18} />}
              {conv.muted ? "Muted" : "Mute"}
            </button>
          </div>
        </section>

        <SearchSection
          conv={conv}
          query={query}
          setQuery={setQuery}
          autoFocus={panel === "search"}
          afterJump={() => !wide && useUI.getState().closePanel()}
        />

        {!searching && (
          <>
            <PinnedSection conv={conv} />
            <SharedSection conv={conv} />
            {isGroup && <Members conv={conv} me={me} isAdmin={isAdmin} />}
            <EncryptionSection conv={conv} peer={isGroup ? null : peer} me={me} />
            <section className="panel-section">
              <h3 className="panel-label">Preferences</h3>
              <div className="setting-row">
                <span>
                  <strong>Pin to top</strong>
                  <small>Keep this chat above the others</small>
                </span>
                <button role="switch" className="switch" aria-checked={conv.pinned} aria-label="Pin to top" onClick={() => prefs({ pinned: !conv.pinned }, conv.pinned ? "Chat unpinned" : "Chat pinned")} />
              </div>
              <div className="setting-row">
                <span>
                  <strong>Mute notifications</strong>
                  <small>No banners or sounds from this chat</small>
                </span>
                <button role="switch" className="switch" aria-checked={conv.muted} aria-label="Mute notifications" onClick={() => prefs({ muted: !conv.muted }, conv.muted ? "Notifications on" : "Notifications muted")} />
              </div>
            </section>
            <section className="panel-section danger-zone">
              <button className="btn btn-ghost btn-block" onClick={() => setConfirm("clear")}>
                <Eraser size={17} /> Clear chat history
              </button>
              {isGroup && (
                <button className="btn btn-danger btn-block" onClick={() => setConfirm("leave")}>
                  <LogOut size={17} /> Leave group
                </button>
              )}
              {(!isGroup || isAdmin) && (
                <button className="btn btn-danger btn-block" onClick={() => setConfirm("delete")}>
                  <Trash2 size={17} /> {isGroup ? "Delete group" : "Delete chat"}
                </button>
              )}
            </section>
          </>
        )}
      </div>

      {confirm === "delete" && <DeleteChatDialog conv={conv} onClose={() => setConfirm(null)} />}
      {confirm === "clear" && (
        <Confirm
          title="Clear chat history?"
          body="Messages will be removed from your view only. Others in this chat keep their copy."
          confirmLabel="Clear history"
          onClose={() => setConfirm(null)}
          onConfirm={() =>
            useChat
              .getState()
              .clearHistory(conv._id)
              .then(() => toast.success("Chat history cleared"))
              .catch((e) => toast.error("History not cleared", e.message))
          }
        />
      )}
      {confirm === "leave" && (
        <Confirm
          title={`Leave ${conv.name}?`}
          body="You'll stop receiving messages from this group. An admin can add you back."
          confirmLabel="Leave group"
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            try {
              await useChat.getState().removeMember(conv._id, me);
              navigate("/");
              toast.success(`You left ${conv.name}`);
            } catch (e) {
              toast.error("Couldn't leave the group", e.message);
              throw e;
            }
          }}
        />
      )}
    </div>
  );
}
