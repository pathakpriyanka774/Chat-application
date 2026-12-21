import { ArrowLeft, Copy, CornerUpRight, Download, ExternalLink, Link2, Pin, PinOff, SendHorizontal, Trash2 } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useFileUrl } from "../../hooks/useFileUrl";
import { downloadAttachment } from "../../lib/e2ee";
import { formatBytes, formatRelative, hostOf } from "../../lib/format";
import { usePads } from "../../store/pads";
import { goToSource, isFileItem, itemAttachment, itemText, itemTitle, MAX_BODY, useSaved } from "../../store/saved";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { VoicePlayer } from "../chat/Attachments";
import { SecureImage } from "../common/SecureImage";

const KIND = { image: "Photo", video: "Video", audio: "Audio", voice: "Voice message", file: "File", note: "Note", link: "Link" };
const SAVE_DELAY = 900;

function Video({ a }) {
  const { url, error } = useFileUrl(a);
  if (error) return <p className="panel-hint">This video couldn't be loaded.</p>;
  return url ? <video className="saved-video" src={url} controls preload="metadata" /> : <span className="saved-video skeleton" />;
}

function Preview({ item }) {
  const a = item.att;
  if (item.kind === "image")
    return (
      <button className="saved-photo" onClick={() => useUI.getState().openLightbox([itemAttachment(item)])} aria-label="View full size">
        <SecureImage a={a} alt={itemTitle(item)} />
      </button>
    );
  if (item.kind === "video") return <Video a={a} />;
  if (item.kind === "audio" || item.kind === "voice")
    return (
      <div className="voice-row">
        <VoicePlayer a={a} />
      </div>
    );
  if (item.kind === "link")
    return (
      <a className="link-row saved-link" href={item.url} target="_blank" rel="noopener noreferrer nofollow">
        <span className="link-icon">
          <Link2 size={17} />
        </span>
        <span>
          <strong>{hostOf(item.url)}</strong>
          <small>{item.url}</small>
        </span>
        <ExternalLink size={15} className="link-out" />
      </a>
    );
  return null;
}

/**
 * One saved item: look at it, rename it, write down why it matters, file it in a collection.
 * Edits save themselves shortly after typing stops, and when leaving. A new note is created
 * on its first save, so opening one by accident leaves nothing behind.
 */
export function SavedItemView({ item, collections, defaultCollection = "", onClose, onSend, onDelete }) {
  const navigate = useNavigate();
  const note = !item || item.kind === "note";
  const [draft, setDraft] = useState({ title: item?.title || "", body: item?.body || "", collection: item?.collection ?? defaultCollection });
  // The box grows with the text, so an opened note shows all of it.
  const bodyRef = useRef(null);
  useLayoutEffect(() => {
    const box = bodyRef.current;
    if (!box) return;
    const scroller = box.closest(".side-scroll");
    const top = scroller?.scrollTop; // measuring shrinks the page for a moment: don't let it jump
    box.style.height = "auto";
    box.style.height = `${box.scrollHeight + box.offsetHeight - box.clientHeight}px`;
    if (scroller) scroller.scrollTop = top;
  }, [draft.body]);
  // A notepad copy saved without a title takes the notepad's name, if it still has one.
  const fromPad = !item?.title && item?.source?.padId ? item.source : null;
  useEffect(() => {
    if (!fromPad) return;
    let stale = false;
    (async () => {
      if (!usePads.getState().byId[fromPad.padId]) await usePads.getState().load(fromPad.convId).catch(() => {});
      const name = usePads.getState().byId[fromPad.padId]?.title?.trim();
      if (!stale && name) setDraft((d) => (d.title ? d : { ...d, title: name }));
    })();
    return () => {
      stale = true;
    };
  }, [fromPad?.padId, fromPad?.convId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [collection, setCollection] = useState(draft.collection);
  const [state, setState] = useState("idle"); // idle | saving | saved | error
  const [id, setId] = useState(item?._id || null);
  const live = useSaved((s) => s.items.find((i) => i._id === id));
  const current = live || item;
  const refs = useRef({ id, draft, stored: draft, queue: Promise.resolve(), mounted: true });
  refs.current.draft = draft;
  refs.current.collection = collection;

  const commit = useCallback(() => {
    const r = refs.current;
    r.queue = r.queue.then(async () => {
      const d = r.draft;
      const same = ["title", "body", "collection"].every((k) => d[k] === r.stored[k]);
      if (r.deleted || same || (!r.id && !d.title.trim() && !d.body.trim())) return;
      if (r.mounted) setState("saving");
      try {
        if (r.id) await useSaved.getState().update(r.id, d);
        else {
          r.id = (await useSaved.getState().createNote(d))._id;
          if (r.mounted) setId(r.id);
        }
        r.stored = d;
        if (r.mounted) setState("saved");
      } catch (err) {
        if (r.mounted) setState("error");
        toast.error("Your changes weren't saved", err.message);
      }
    });
    return r.queue;
  }, []);

  useEffect(() => {
    const t = setTimeout(commit, SAVE_DELAY);
    return () => clearTimeout(t);
  }, [draft, commit]);

  useEffect(() => {
    const r = refs.current;
    r.mounted = true;
    return () => {
      r.mounted = false;
      r.draft = { ...r.draft, collection: r.collection.trim() }; // typed but not confirmed yet
      commit();
    };
  }, [commit]);

  const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  const fileCollection = () => {
    const value = collection.trim();
    setCollection(value);
    setDraft((d) => (d.collection === value ? d : { ...d, collection: value }));
  };
  const withSaved = (fn) => async () => {
    await commit();
    const saved = useSaved.getState().items.find((i) => i._id === refs.current.id);
    if (saved) fn(saved);
  };

  return (
    <div className="side saved-view">
      <header className="side-head">
        <button className="icon-btn" onClick={onClose} aria-label="Back to Saved">
          <ArrowLeft size={20} />
        </button>
        <h1>{item ? KIND[item.kind] : "New note"}</h1>
        <span className="saved-state" role="status">
          {state === "saving" ? "Saving…" : state === "saved" ? "Saved" : state === "error" ? "Not saved" : ""}
        </span>
      </header>

      <div className="side-scroll scroll saved-fields">
        {item && <Preview item={current} />}
        <label className="field">
          <span>{note ? "Title" : "Name"}</span>
          <input className="input" value={draft.title} onChange={set("title")} maxLength={200} placeholder={note ? "Optional" : itemTitle(current)} />
        </label>
        <label className="field">
          <span>{note ? "Note" : "Your note"}</span>
          <textarea
            ref={bodyRef}
            className="input"
            rows={note ? 6 : 3}
            value={draft.body}
            onChange={set("body")}
            maxLength={MAX_BODY}
            placeholder={note ? "Write anything you want to remember" : "Why you kept this"}
            autoFocus={!item}
          />
        </label>
        <label className="field">
          <span>Collection</span>
          <input
            className="input"
            list="saved-collections"
            value={collection}
            onChange={(e) => setCollection(e.target.value)}
            onBlur={fileCollection}
            onKeyDown={(e) => e.key === "Enter" && fileCollection()}
            maxLength={40}
            placeholder="None. Type a name to start one"
          />
          <datalist id="saved-collections">
            {collections.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </label>

        {current?.source && (
          <button className="saved-source" onClick={() => goToSource(current.source, navigate)}>
            <CornerUpRight size={17} />
            <span>
              <strong>{current.source.padId ? "Open the notepad" : "Go to the original message"}</strong>
              <small>
                {current.source.sender}
                {current.source.group ? ` in ${current.source.chat}` : ""}, {formatRelative(current.source.createdAt)}
              </small>
            </span>
          </button>
        )}
        {current && (
          <p className="panel-hint">
            Saved {formatRelative(current.createdAt)}
            {current.att ? `. ${formatBytes(current.att.size)}` : ""}
          </p>
        )}
      </div>

      <footer className="saved-foot">
        <button className="btn btn-primary" onClick={withSaved(onSend)} disabled={!current && !draft.title.trim() && !draft.body.trim()}>
          <SendHorizontal size={17} /> Send to chat
        </button>
        {current && (
          <>
            {isFileItem(current) ? (
              <button className="icon-btn" onClick={() => downloadAttachment(itemAttachment(current)).catch((e) => toast.error("Download failed", e.message))} aria-label="Download" title="Download">
                <Download size={18} />
              </button>
            ) : (
              <button
                className="icon-btn"
                onClick={withSaved((i) => navigator.clipboard?.writeText(itemText(i)).then(() => toast.success("Copied to clipboard")))}
                aria-label="Copy"
                title="Copy"
              >
                <Copy size={18} />
              </button>
            )}
            <button className="icon-btn" onClick={() => useSaved.getState().setPinned(current._id, !current.pinned)} aria-label={current.pinned ? "Unpin" : "Pin"} title={current.pinned ? "Unpin" : "Pin"}>
              {current.pinned ? <PinOff size={18} /> : <Pin size={18} />}
            </button>
            <button
              className="icon-btn danger"
              onClick={() => onDelete(current, () => (refs.current.deleted = true))}
              aria-label="Delete"
              title="Delete"
            >
              <Trash2 size={18} />
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
