import {
  ArrowLeft, Bookmark, Download, EllipsisVertical, Eraser, Eye, Highlighter, ImageUp, Keyboard, LoaderCircle, Maximize2, Mic, Minimize2, PenLine, Pencil, Redo2, TextCursorInput, Trash2, Undo2, Users, X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { canDictate, LANGUAGES, savedLanguage, saveLanguage, useDictation, worksOnDevice } from "../../hooks/useDictation";
import { useMediaQuery, MOBILE } from "../../hooks/useMediaQuery";
import { api } from "../../lib/api";
import { INKS, WIDTHS } from "../../lib/ink";
import { fileName, padPicture } from "../../lib/pad-export";
import { PadSession } from "../../lib/pad-session";
import { useAuth } from "../../store/auth";
import { conversationTitle, useChat } from "../../store/chat";
import { canEdit as mayEdit, isOwner, padTitle, usePads } from "../../store/pads";
import { MAX_BODY, useSaved } from "../../store/saved";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { UserAvatar } from "../common/Avatar";
import { Confirm } from "../common/Confirm";
import { Menu } from "../common/Popover";
import { PadShare } from "./PadShare";
import { PadSheet } from "./PadSheet";

const VOICE_OK = "chitchat-voice-ok";
const SAVING = { saved: "Saved", saving: "Saving…", offline: "Offline. Will save when you're back", full: "This notepad is full" };
const TOOLS = [
  { id: "pen", label: "Pen", icon: PenLine },
  { id: "marker", label: "Highlighter", icon: Highlighter },
  { id: "eraser", label: "Eraser", icon: Eraser },
];

/**
 * Owner's title field; saves itself shortly after typing stops. `typed` always holds what's in
 * the box, so a copy made right after typing gets the new title, not the last one saved.
 */
function Title({ pad, editable, typed }) {
  const [value, setValue] = useState(pad.title);
  const sent = useRef(pad.title);
  const latest = useRef(value);
  latest.current = value;
  if (editable) typed.current = value;
  const save = useRef(() => {
    const title = latest.current.trim();
    if (title === sent.current) return;
    sent.current = title;
    usePads
      .getState()
      .rename(pad._id, title)
      .catch((err) => toast.error("The title wasn't saved", err.message));
  }).current;

  useEffect(() => {
    if (!editable) return;
    const t = setTimeout(save, 900);
    return () => clearTimeout(t);
  }, [value, editable, save]);
  useEffect(() => () => editable && usePads.getState().byId[pad._id] && save(), [editable, pad._id, save]);

  if (!editable) return <h2 className="pad-title">{padTitle(pad)}</h2>;
  return <input className="pad-title" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Untitled notepad" maxLength={80} aria-label="Notepad title" onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />;
}

export function PadEditor({ pad, isNew, onBack }) {
  const me = useAuth((s) => s.user._id);
  const conv = useChat((s) => s.conversations[pad.conversation]);
  const full = useUI((s) => s.padFull);
  const phone = useMediaQuery(MOBILE);
  const owner = isOwner(pad, me);
  const editable = mayEdit(pad, me);
  const typedTitle = useRef(pad.title); // see Title
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [attempt, setAttempt] = useState(0);
  const [session, setSession] = useState(null);
  const [mode, setMode] = useState("type"); // type | draw | speak
  const [pen, setPen] = useState({ tool: "pen", ink: 0, width: WIDTHS[0] });
  const [lang, setLang] = useState(savedLanguage);
  const [menu, setMenu] = useState(null);
  const [share, setShare] = useState(null);
  const [confirm, setConfirm] = useState(null); // delete | voice
  const [working, setWorking] = useState(false);
  const [asked, setAsked] = useState(false);
  const sheet = useRef(null);
  // Stable, because the popovers take focus again whenever their onClose changes.
  const closeMenu = useCallback(() => setMenu(null), []);
  const closeShare = useCallback(() => setShare(null), []);

  const people = useMemo(() => Object.fromEntries([pad.owner, ...conv.participants.map((p) => p.user)].map((u) => [u._id, u])), [conv, pad.owner]);
  const others = useMemo(() => conv.participants.map((p) => p.user).filter((u) => u._id !== me), [conv, me]);

  useEffect(() => {
    const s = new PadSession(usePads.getState().byId[pad._id]);
    const off = s.on((type) => {
      if (type === "state" || type === "presence") refresh();
      if (type === "lost") setAttempt((n) => n + 1); // reopen with what the server has
    });
    setSession(s);
    s.start();
    return () => {
      off();
      s.close();
    };
  }, [pad._id, attempt]);

  // Effects below run before the page's own, so the session always knows who may write.
  if (session) {
    session.canEdit = editable;
    session.mayEdit = (id) => mayEdit(pad, id);
  }
  useEffect(() => usePads.getState().markSeen(pad._id), [pad._id, pad.sharedAt]);
  useEffect(() => {
    if (editable) setAsked(false);
    else setMode("type");
  }, [editable]);

  /* ---------------------------------------------------------- voice */

  const voice = useDictation({
    lang,
    onText: (words) => words && sheet.current?.insert(words),
    onError: (message) => toast.error("Voice typing stopped", message),
  });
  async function listen() {
    if (localStorage.getItem(VOICE_OK) || (await worksOnDevice(lang))) return voice.start();
    setConfirm("voice");
  }
  function changeMode(next) {
    if (next !== "speak") voice.stop();
    setMode(next);
    if (next === "type") requestAnimationFrame(() => sheet.current?.focus());
    if (next === "speak" && mode !== "speak" && canDictate) listen();
  }

  /* --------------------------------------------------------- copies */

  const title = padTitle(pad);
  /** The title as it is now: as typed for the owner, even if it hasn't been saved yet. */
  const titleNow = () => (owner ? typedTitle.current.trim() : pad.title) || "";
  const text = () => session.text.toString().trim();
  const textFile = () => new File([text()], `${fileName(titleNow() || title)}.txt`, { type: "text/plain" });
  const picture = () => padPicture(session, sheet.current, titleNow() || title);
  const run = (label, fn) => async () => {
    if (session.isEmpty) return toast.info("This notepad is empty");
    setWorking(true);
    try {
      await fn();
    } catch (err) {
      toast.error(label, err.message);
    }
    setWorking(false);
  };
  /** Into the message box, so it can be reviewed before sending. */
  const toChat = (item) => {
    useSaved.getState().queueForChat(pad.conversation, [item]);
    if (phone) useUI.getState().closePad();
    else useUI.getState().setPadFull(false);
  };
  const sendPicture = run("Couldn't create the picture", async () => toChat({ file: await picture() }));
  const sendText = run("Couldn't send the text", async () => {
    if (!text()) return toast.info("There's no text on this page", "Send it as a picture instead.");
    toChat(text().length > MAX_BODY ? { file: textFile() } : { kind: "note", title: titleNow(), body: text() });
  });
  const keep = run("Couldn't save a copy", async () => {
    const source = {
      convId: pad.conversation,
      padId: pad._id,
      createdAt: new Date().toISOString(),
      sender: pad.owner.displayName,
      chat: conversationTitle(conv),
      group: conv.type === "group" || undefined,
    };
    const body = text();
    const file = session.ink.size ? await picture() : body.length > MAX_BODY ? textFile() : null;
    await useSaved.getState().saveCopy({ title: titleNow() || (file ? title : ""), body: body.slice(0, MAX_BODY), file, source });
  });
  const download = run("Couldn't create the picture", async () => {
    const file = await picture();
    const link = Object.assign(document.createElement("a"), { href: URL.createObjectURL(file), download: file.name });
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  });

  async function ask() {
    setAsked(true);
    try {
      await api(`/pads/${pad._id}/ask`, { method: "POST" });
      toast.success("Request sent", `${pad.owner.displayName} can let you edit.`);
    } catch (err) {
      setAsked(false);
      toast.error("Couldn't ask", err.message);
    }
  }

  /* ----------------------------------------------------------- view */

  const here = (session?.viewers || []).filter((id) => id !== me && people[id]);
  const writing = session && [...session.presence].find(([, p]) => Date.now() - p.at < 3000)?.[0];
  useEffect(() => {
    if (!writing) return;
    const t = setTimeout(refresh, 3100);
    return () => clearTimeout(t);
  });
  const ready = session?.status === "ready";
  const firstName = (id) => people[id]?.displayName.split(" ")[0];

  return (
    <div className="panel pad">
      <header className="pad-head">
        <button className="icon-btn" onClick={onBack} aria-label="All notepads" title="All notepads">
          <ArrowLeft size={19} />
        </button>
        <Title key={owner ? pad._id : pad.title} pad={pad} editable={owner} typed={typedTitle} />
        {here.length > 0 && (
          <ul className="pad-here" aria-label="Here now">
            {here.slice(0, 3).map((id) => (
              <li key={id} title={`${people[id].displayName} is here`}>
                <UserAvatar user={people[id]} size={26} />
              </li>
            ))}
            {here.length > 3 && <li className="more">+{here.length - 3}</li>}
          </ul>
        )}
        {owner && (
          <button className={`btn btn-sm ${pad.shared ? "btn-soft pad-live" : "btn-primary"}`} onClick={(e) => setShare(share ? null : e.currentTarget)} aria-expanded={Boolean(share)}>
            <Users size={15} /> {pad.shared ? "Sharing" : "Share"}
          </button>
        )}
        <button className="icon-btn" onClick={(e) => setMenu(menu ? null : e.currentTarget)} disabled={!ready || working} aria-label="Notepad options" title="Options">
          {working ? <LoaderCircle size={18} className="spinner" /> : <EllipsisVertical size={18} />}
        </button>
        {!phone && (
          <button className="icon-btn" onClick={() => useUI.getState().setPadFull(!full)} aria-label={full ? "Show the chat" : "Expand"} title={full ? "Show the chat" : "Expand"}>
            {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        )}
        <button className="icon-btn" onClick={() => useUI.getState().closePad()} aria-label="Close notepad" title="Close">
          <X size={19} />
        </button>
      </header>

      {editable ? (
        <div className="pad-tools">
          <div className="segmented" role="tablist" aria-label="How to write">
            {[
              ["type", "Type", Keyboard],
              ["draw", "Draw", Pencil],
              ["speak", "Speak", Mic],
            ].map(([id, label, Icon]) => (
              <button key={id} role="tab" aria-selected={mode === id} onClick={() => changeMode(id)} disabled={!ready}>
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>
          <span className={`pad-status is-${session?.saving}`} role="status">
            {writing ? `${firstName(writing)} is writing` : ready ? SAVING[session.saving] : ""}
          </span>
          <button className="icon-btn" onClick={() => session.undoer.undo()} disabled={!session?.undoer.canUndo()} aria-label="Undo" title="Undo">
            <Undo2 size={18} />
          </button>
          <button className="icon-btn" onClick={() => session.undoer.redo()} disabled={!session?.undoer.canRedo()} aria-label="Redo" title="Redo">
            <Redo2 size={18} />
          </button>
        </div>
      ) : (
        <div className="pad-tools is-view">
          <Eye size={17} />
          <span role="status">{writing ? `${firstName(writing)} is writing` : `${firstName(pad.owner._id) || "The owner"} is showing you this. You can watch it live.`}</span>
          <button className="btn btn-soft btn-sm" onClick={ask} disabled={asked}>
            {asked ? "Asked" : "Ask to edit"}
          </button>
        </div>
      )}

      {session?.status === "error" ? (
        <div className="empty">
          <p>This notepad couldn't be opened.</p>
          <button className="btn btn-soft btn-sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : ready ? (
        <PadSheet key={attempt} ref={sheet} session={session} canEdit={editable} mode={mode} pen={pen} people={people} autoFocus={isNew} />
      ) : (
        <div className="pad-scroll pad-loading" aria-busy="true">
          <LoaderCircle size={22} className="spinner" />
        </div>
      )}

      {editable && mode === "draw" && (
        <div className="pad-dock" role="toolbar" aria-label="Drawing tools">
          {TOOLS.map((t) => (
            <button key={t.id} className="icon-btn" aria-pressed={pen.tool === t.id} onClick={() => setPen((p) => ({ ...p, tool: t.id }))} aria-label={t.label} title={t.label}>
              <t.icon size={18} />
            </button>
          ))}
          {pen.tool !== "eraser" && (
            <>
              <hr />
              {INKS.map((ink, i) => (
                <button key={ink.name} className="pad-swatch" style={{ "--ink-color": ink.css }} aria-pressed={pen.ink === i} aria-label={ink.name} title={ink.name} onClick={() => setPen((p) => ({ ...p, ink: i }))} />
              ))}
              <hr />
              {WIDTHS.map((w, i) => (
                <button key={w} className="pad-width" aria-pressed={pen.width === w} aria-label={["Thin", "Medium", "Thick"][i]} title={["Thin", "Medium", "Thick"][i]} onClick={() => setPen((p) => ({ ...p, width: w }))}>
                  <i style={{ width: 4 + w * 1.6, height: 4 + w * 1.6 }} />
                </button>
              ))}
            </>
          )}
        </div>
      )}

      {editable && mode === "speak" && (
        <div className="pad-dock is-voice">
          {canDictate ? (
            <>
              <button className={`send-btn mic ${voice.listening ? "is-on" : ""}`} onClick={voice.listening ? voice.stop : listen} aria-label={voice.listening ? "Stop listening" : "Start listening"}>
                <Mic size={19} />
              </button>
              <span className="pad-heard" aria-live="polite">
                {voice.interim || (voice.listening ? "Listening. Your words appear at the cursor." : "Tap the mic and talk.")}
              </span>
              <label>
                <span className="sr-only">Spoken language</span>
                <select
                  value={lang}
                  onChange={(e) => {
                    saveLanguage(e.target.value);
                    setLang(e.target.value);
                  }}
                >
                  {LANGUAGES.map(([code, name]) => (
                    <option key={code} value={code}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            <span className="pad-heard">This browser can't turn speech into text. Use Chrome, Edge or Safari.</span>
          )}
        </div>
      )}

      {menu && (
        <Menu
          anchor={menu}
          onClose={closeMenu}
          items={[
            { icon: ImageUp, label: "Send picture to chat", onClick: sendPicture },
            { icon: TextCursorInput, label: "Send text to chat", onClick: sendText },
            { icon: Bookmark, label: "Save a copy to Saved", onClick: keep },
            { icon: Download, label: "Download picture", onClick: download },
            editable && { divider: true },
            editable && {
              icon: Eraser,
              label: "Clear page",
              onClick: () => {
                if (session.isEmpty) return;
                session.clear();
                toast.info("Page cleared", "Use Undo to bring it back.");
              },
            },
            owner && { icon: Trash2, label: "Delete notepad", danger: true, onClick: () => setConfirm("delete") },
          ]}
        />
      )}
      {share && <PadShare anchor={share} pad={pad} others={others} group={conv.type === "group"} onClose={closeShare} />}
      {confirm === "delete" && (
        <Confirm
          title={`Delete ${title}?`}
          body={pad.shared ? "It's removed for everyone in this chat. Copies sent to the chat or kept in Saved stay." : "This can't be undone. Copies in Saved stay."}
          confirmLabel="Delete"
          onClose={() => setConfirm(null)}
          onConfirm={async () => {
            try {
              await usePads.getState().remove(pad._id);
              onBack();
            } catch (err) {
              toast.error("Couldn't delete it", err.message);
              throw err;
            }
          }}
        />
      )}
      {confirm === "voice" && (
        <Confirm
          title="Write by voice?"
          body="Your browser turns speech into text with its maker's online service (Google's in Chrome). What you say while the mic is on is sent there."
          confirmLabel="Turn on the mic"
          danger={false}
          onClose={() => setConfirm(null)}
          onConfirm={() => {
            localStorage.setItem(VOICE_OK, "1");
            voice.start();
          }}
        />
      )}
    </div>
  );
}
