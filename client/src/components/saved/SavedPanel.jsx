import {
  Bookmark, Copy, CornerUpRight, Download, EllipsisVertical, ExternalLink, FilePlus2, Link2, Lock, Mic, Pin, PinOff, Play, SendHorizontal, NotebookPen, Trash2, Upload, Search, X,
} from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { dragSource, useDragging, useDropTarget } from "../../lib/drag";
import { downloadAttachment } from "../../lib/e2ee";
import { fileExt, formatBytes, formatListTime, hostOf, plural } from "../../lib/format";
import { extractLinks } from "../../lib/text";
import { useAuth } from "../../store/auth";
import { conversationTitle, isStarted, peerOf, sortConversations, useChat } from "../../store/chat";
import { goToSource, isFileItem, itemAttachment, itemText, itemTitle, sortSaved, useSaved } from "../../store/saved";
import { toast } from "../../store/toast";
import { ConversationAvatar } from "../common/Avatar";
import { Confirm } from "../common/Confirm";
import { Menu } from "../common/Popover";
import { SecureImage } from "../common/SecureImage";
import { EXT_TONE } from "../chat/Attachments";
import { SavedItemView } from "./SavedItemView";
import { SendToChat } from "./SendToChat";

const TABS = [
  { id: "all", label: "All", kinds: null, empty: "" },
  { id: "media", label: "Media", kinds: ["image", "video"], empty: "No photos or videos saved yet." },
  { id: "files", label: "Files", kinds: ["file"], empty: "No documents saved yet." },
  { id: "audio", label: "Audio", kinds: ["audio", "voice"], empty: "No audio or voice messages saved yet." },
  { id: "notes", label: "Notes", kinds: ["note", "link"], empty: "No notes or links yet." },
];

function Thumb({ item }) {
  if (item.kind === "image")
    return (
      <span className="saved-thumb">
        <SecureImage a={item.att} alt="" draggable={false} />
      </span>
    );
  if (item.kind === "file") {
    const ext = fileExt(item.att.name);
    return <span className={`saved-thumb file-ext tone-${EXT_TONE[ext] || "violet"}`}>{ext}</span>;
  }
  const Icon = item.locked ? Lock : { video: Play, audio: Mic, voice: Mic, link: Link2 }[item.kind] || NotebookPen;
  return (
    <span className={`saved-thumb is-${item.kind}`}>
      <Icon size={18} />
    </span>
  );
}

const TITLE_LIMIT = 60;

/** About one line of text, cut at a word. */
function clip(text, max = TITLE_LIMIT) {
  const t = (text || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}

/** In the list a note shows its title, or else how it starts. Opening it shows all of it. */
const rowTitle = (item) => clip(itemTitle(item));

/** Second line: where it came from. A note's own text stays inside it. */
function subtitle(item) {
  if (item.locked) return "This item couldn't be decrypted";
  if (item.kind !== "note" && item.body) return clip(item.body, 90);
  if (item.source) return item.source.group ? `${item.source.sender} in ${item.source.chat}` : `From ${item.source.sender}`;
  if (item.kind === "link") return hostOf(item.url);
  return item.att ? formatBytes(item.att.size) : "Note";
}

/** Enter and Space activate, like a button. (A real <button> can't be dragged in Firefox.) */
const pressable = (onPress) => ({
  role: "button",
  tabIndex: 0,
  onClick: onPress,
  onKeyDown: (e) => {
    if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      onPress();
    }
  },
});

function Row({ item, onOpen, onMenu, menuOpen }) {
  const drag = item.locked ? {} : dragSource(() => ({ from: "saved", items: [item] }));
  return (
    <li className={`saved-item ${menuOpen ? "menu-open" : ""}`} {...drag}>
      <div className="saved-row" {...pressable(() => !item.locked && onOpen(item))} aria-label={`Open ${rowTitle(item)}`}>
        <Thumb item={item} />
        <span className="saved-text">
          <span>
            <strong>{item.locked ? "Unavailable" : rowTitle(item)}</strong>
            <time>{formatListTime(item.createdAt)}</time>
          </span>
          <small>{subtitle(item)}</small>
        </span>
      </div>
      <button className="chat-more" aria-label={`More options for ${rowTitle(item)}`} aria-haspopup="menu" aria-expanded={menuOpen} onClick={(e) => onMenu(item, e.currentTarget)}>
        <EllipsisVertical size={17} />
      </button>
    </li>
  );
}

function Cell({ item, onOpen }) {
  return (
    <li {...dragSource(() => ({ from: "saved", items: [item] }))}>
      <div className={`media-cell ${item.kind}`} {...pressable(() => onOpen(item))} aria-label={`Open ${itemTitle(item)}`}>
        {item.kind === "image" ? <SecureImage a={item.att} alt="" decoding="async" draggable={false} /> : <Play size={20} />}
      </div>
    </li>
  );
}

function ChatTarget({ conv, me, onDropped }) {
  const { over, dropProps } = useDropTarget({ from: "saved", onItems: ({ items }) => onDropped(conv._id, items) });
  return (
    <li className={over ? "over" : ""} {...dropProps}>
      <ConversationAvatar conv={conv} peer={peerOf(conv, me)} size={34} />
      <span>{conversationTitle(conv, me)}</span>
    </li>
  );
}

/** While something from Saved is being dragged: recent chats to drop it on. */
function DropOnChat() {
  const navigate = useNavigate();
  const dragging = useDragging((s) => s.from === "saved");
  const me = useAuth((s) => s.user._id);
  const conversations = useChat((s) => s.conversations);
  const recent = useMemo(() => (dragging ? sortConversations(conversations).filter(isStarted).slice(0, 5) : []), [dragging, conversations]);
  if (!recent.length) return null;
  return (
    <div className="drop-chats">
      <p>Drop on a chat, or on the open conversation</p>
      <ul>
        {recent.map((c) => (
          <ChatTarget
            key={c._id}
            conv={c}
            me={me}
            onDropped={(id, items) => {
              useSaved.getState().queueForChat(id, items);
              navigate(`/c/${id}`);
            }}
          />
        ))}
      </ul>
    </div>
  );
}

export function SavedPanel() {
  const navigate = useNavigate();
  const items = useSaved((s) => s.items);
  const status = useSaved((s) => s.status);
  const uploads = useSaved((s) => s.uploads);
  const [tab, setTab] = useState("all");
  const [collection, setCollection] = useState("");
  const [query, setQuery] = useState("");
  const [view, setView] = useState(null); // { item } or { item: null } for a new note
  const [menu, setMenu] = useState(null);
  const [sending, setSending] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const fileInput = useRef(null);
  const q = useDeferredValue(query.trim().toLowerCase());

  const load = () =>
    useSaved
      .getState()
      .load()
      .catch(() => {});
  useEffect(() => void load(), []);

  const collections = useMemo(() => {
    const counts = new Map();
    for (const i of items) if (i.collection) counts.set(i.collection, (counts.get(i.collection) || 0) + 1);
    return [...counts].sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);
  const inCollection = collections.some(([c]) => c === collection) ? collection : "";

  const list = useMemo(() => {
    const kinds = TABS.find((t) => t.id === tab).kinds;
    return sortSaved(items).filter((i) => {
      if (kinds && !kinds.includes(i.kind)) return false;
      if (inCollection && i.collection !== inCollection) return false;
      if (!q) return true;
      return [itemTitle(i), i.body, i.collection, i.url, i.att?.name, i.source?.sender, i.source?.chat].some((v) => v?.toLowerCase().includes(q));
    });
  }, [items, tab, inCollection, q]);

  const { over, dropProps } = useDropTarget({
    from: "chat",
    onItems: ({ attachments, text, source }) => useSaved.getState().saveFromChat({ attachments, text, source }),
    onFiles: (files) => useSaved.getState().addFiles(files, inCollection),
  });

  const dialogs = (
    <>
      {sending && <SendToChat items={sending} onClose={() => setSending(null)} />}
      {deleting && (
        <Confirm
          title={`Delete ${itemTitle(deleting.item)}?`}
          body="It's removed from Saved. Messages you received or sent with it aren't affected."
          confirmLabel="Delete"
          onClose={() => setDeleting(null)}
          onConfirm={async () => {
            try {
              await useSaved.getState().remove(deleting.item._id);
              deleting.onDeleted?.();
              setView(null);
            } catch (err) {
              toast.error("Couldn't delete it", err.message);
              throw err;
            }
          }}
        />
      )}
    </>
  );

  if (view)
    return (
      <>
        <SavedItemView
          key={view.item?._id || "new"}
          item={view.item}
          collections={collections.map(([c]) => c)}
          defaultCollection={inCollection}
          onClose={() => setView(null)}
          onSend={(item) => setSending([item])}
          onDelete={(item, onDeleted) => setDeleting({ item, onDeleted })}
        />
        {dialogs}
      </>
    );

  const open = (item) => setView({ item });
  const row = (i) => <Row key={i._id} item={i} onOpen={open} onMenu={(item, anchor) => setMenu({ item, anchor })} menuOpen={menu?.item._id === i._id} />;
  const pinned = list.filter((i) => i.pinned);
  const rest = list.filter((i) => !i.pinned);
  const m = menu?.item;
  const link = m && (m.kind === "link" ? m.url : m.kind === "note" ? extractLinks(m.body)[0] : null);
  const total = items.reduce((n, i) => n + (i.att?.size || 0), 0);

  return (
    <div className="side saved" {...dropProps}>
      <header className="side-head">
        <h1>
          Saved <span className="head-count">{items.length || ""}</span>
        </h1>
        <div className="side-actions">
          <button className="icon-btn" onClick={() => setView({ item: null })} aria-label="New note" title="New note">
            <NotebookPen size={19} />
          </button>
          <button className="icon-btn" onClick={() => fileInput.current.click()} aria-label="Add files" title="Add files">
            <FilePlus2 size={19} />
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => (useSaved.getState().addFiles(e.target.files, inCollection), (e.target.value = ""))} />
        </div>
      </header>

      <div className="side-tools">
        <label className="search">
          <Search size={17} />
          <span className="sr-only">Search saved items</span>
          <input className="input" placeholder="Search saved items" value={query} onChange={(e) => setQuery(e.target.value)} />
          {query && (
            <button className="icon-btn sm search-clear" onClick={() => setQuery("")} aria-label="Clear search">
              <X size={15} />
            </button>
          )}
        </label>
        <div className="segmented tabs" role="tablist" aria-label="Type">
          {TABS.map((t) => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
        {collections.length > 0 && (
          <ul className="collections" aria-label="Collections">
            {collections.map(([name, n]) => (
              <li key={name}>
                <button aria-pressed={inCollection === name} onClick={() => setCollection(inCollection === name ? "" : name)}>
                  {name} <span>{n}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="side-scroll scroll">
        {uploads.length > 0 && (
          <ul className="saved-uploads" aria-label="Uploading">
            {uploads.map((u) => (
              <li key={u.id}>
                <span>{u.name}</span>
                <progress value={u.progress} max={1} aria-label={`Uploading ${u.name}`} />
              </li>
            ))}
          </ul>
        )}

        {status === "error" ? (
          <div className="empty">
            <p>Your saved items couldn't be loaded.</p>
            <button className="btn btn-soft btn-sm" onClick={load}>
              Try again
            </button>
          </div>
        ) : status !== "ready" ? (
          <div className="saved-loading" aria-busy="true">
            {Array.from({ length: 5 }, (_, i) => (
              <span key={i} className="skeleton" />
            ))}
          </div>
        ) : !items.length ? (
          <div className="calls-empty saved-empty">
            <div className="contour-mark" aria-hidden="true">
              <Bookmark size={26} />
            </div>
            <h3>Keep what matters here</h3>
            <p>Drop files in, write a note, or choose Save on any message. Drag things back out into a chat when you need them.</p>
            <button className="btn btn-soft btn-sm" onClick={() => setView({ item: null })}>
              <NotebookPen size={15} /> Write a note
            </button>
          </div>
        ) : !list.length ? (
          <div className="empty">
            <p>{q ? `Nothing saved matches “${query.trim()}”.` : TABS.find((t) => t.id === tab).empty || "Nothing here yet."}</p>
          </div>
        ) : tab === "media" ? (
          <ul className="media-grid saved-grid">
            {list.map((i) => (i.locked ? null : <Cell key={i._id} item={i} onOpen={open} />))}
          </ul>
        ) : (
          <>
            {pinned.length > 0 && (
              <>
                <h2 className="side-label">
                  <Pin size={13} /> Pinned
                </h2>
                <ul className="chat-rows">{pinned.map(row)}</ul>
                {rest.length > 0 && <h2 className="side-label">Everything else</h2>}
              </>
            )}
            <ul className="chat-rows">{rest.map(row)}</ul>
          </>
        )}
      </div>

      {status === "ready" && items.length > 0 && (
        <p className="saved-total">
          <Lock size={12} /> Only you can read this. {plural(items.length, "item")}
          {total > 0 && `, ${formatBytes(total)}`}
        </p>
      )}

      <DropOnChat />
      {over && (
        <div className="drop-zone" aria-hidden="true">
          <Upload size={26} />
          <strong>Drop to save</strong>
          {inCollection && over === "files" && <span>Goes into {inCollection}</span>}
        </div>
      )}
      {menu && (
        <Menu
          anchor={menu.anchor}
          onClose={() => setMenu(null)}
          items={[
            !m.locked && { icon: SendHorizontal, label: "Send to chat", onClick: () => setSending([m]) },
            link && { icon: ExternalLink, label: "Open link", onClick: () => window.open(link, "_blank", "noopener,noreferrer") },
            !m.locked && !isFileItem(m) && { icon: Copy, label: "Copy", onClick: () => navigator.clipboard?.writeText(itemText(m)).then(() => toast.success("Copied to clipboard")) },
            isFileItem(m) && { icon: Download, label: "Download", onClick: () => downloadAttachment(itemAttachment(m)).catch((e) => toast.error("Download failed", e.message)) },
            m.source && { icon: CornerUpRight, label: m.source.padId ? "Open the notepad" : "Go to message", onClick: () => goToSource(m.source, navigate) },
            { icon: m.pinned ? PinOff : Pin, label: m.pinned ? "Unpin" : "Pin", onClick: () => useSaved.getState().setPinned(m._id, !m.pinned) },
            { divider: true },
            { icon: Trash2, label: "Delete", danger: true, onClick: () => setDeleting({ item: m }) },
          ]}
        />
      )}
      {dialogs}
    </div>
  );
}
