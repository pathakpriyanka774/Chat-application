import { Keyboard, LoaderCircle, Mic, Paperclip, Pencil, Reply, SendHorizontal, Smile, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { uploadEncrypted } from "../../lib/e2ee";
import { fileExt, formatBytes, formatDuration } from "../../lib/format";
import { analyseAudio, imageSize, isImageFile, isVideoFile, videoSize } from "../../lib/media";
import { messagePreview } from "../../lib/preview";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { ANDROID } from "../../lib/platform";
import { emit } from "../../lib/socket";
import { useVoiceRecorder } from "../../hooks/useVoiceRecorder";
import { useAuth } from "../../store/auth";
import { useChat } from "../../store/chat";
import { isFileItem, itemAttachment, itemText, useSaved } from "../../store/saved";
import { toast } from "../../store/toast";
import { useUI } from "../../store/ui";
import { EmojiPicker } from "../common/EmojiPicker";
import { SecureImage } from "../common/SecureImage";

const MAX_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 10;
const MAX_TEXT = 5000;
const MAX_VOICE_SECONDS = 300;
const TYPING_IDLE = 2500;

let seq = 0;

export function Composer({ ref, convId, threadRoot = null, composerKey, placeholder = "Write a message…" }) {
  const me = useAuth((s) => s.user._id);
  const enterToSend = useUI((s) => s.enterToSend);
  const state = useChat((s) => s.composer[composerKey]);
  const replyTo = state?.replyTo;
  const editing = state?.editing;
  const [text, setText] = useState("");
  const [files, setFiles] = useState([]);
  // Emojis open below the message box. On touch screens they take the on-screen keyboard's place,
  // as in other chat apps; with a mouse and keyboard, typing carries on while they're open.
  const [emojiDock, setEmojiDock] = useState(false);
  const touch = useMediaQuery("(pointer: coarse)") || ANDROID;
  const dock = useRef(null);
  const [sendingVoice, setSendingVoice] = useState(false);
  const input = useRef(null);
  const fileInput = useRef(null);
  const typing = useRef({ on: false, timer: null });
  const recorder = useVoiceRecorder();

  // Auto-grow the textarea up to ~6 lines.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 168)}px`;
  }, [text]);

  useEffect(() => {
    if (editing) {
      setText(editing.text);
      requestAnimationFrame(() => {
        input.current?.focus();
        input.current?.setSelectionRange(editing.text.length, editing.text.length);
      });
    }
  }, [editing]);

  useEffect(() => {
    if (state?.replyTo) input.current?.focus(); // each time Reply is chosen, also for the same message
  }, [state]);

  const stopTyping = useCallback(() => {
    clearTimeout(typing.current.timer);
    if (typing.current.on) emit("typing", { conversationId: convId, typing: false, threadRoot });
    typing.current.on = false;
  }, [convId, threadRoot]);

  useEffect(() => stopTyping, [stopTyping]);

  function onChange(e) {
    setText(e.target.value);
    if (editing) return;
    if (!typing.current.on && e.target.value) {
      emit("typing", { conversationId: convId, typing: true, threadRoot });
      typing.current.on = true;
    }
    clearTimeout(typing.current.timer);
    typing.current.timer = setTimeout(stopTyping, TYPING_IDLE);
  }

  const filesRef = useRef(files);
  filesRef.current = files;

  const addFiles = useCallback((list) => {
    const incoming = [...list];
    if (!incoming.length) return;
    const room = MAX_FILES - filesRef.current.length;
    if (incoming.length > room) toast.error(`You can attach up to ${MAX_FILES} files per message`);
    const accepted = incoming.slice(0, Math.max(0, room)).filter((f) => {
      if (f.size > MAX_BYTES) toast.error(`${f.name} is too large`, `Files can be up to ${formatBytes(MAX_BYTES)}.`);
      return f.size <= MAX_BYTES;
    });
    const entries = accepted.map((file) => ({
      id: ++seq,
      file,
      name: file.name,
      size: file.size,
      image: isImageFile(file),
      preview: isImageFile(file) ? URL.createObjectURL(file) : null,
      progress: 0,
      status: "uploading",
      ctrl: new AbortController(),
    }));
    filesRef.current = [...filesRef.current, ...entries];
    setFiles((current) => [...current, ...entries]);
    entries.forEach(upload);
    input.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Items sent here from Saved (files are already uploaded, notes and links become text)
  // or from a notepad (a new file, or text).
  const waiting = useSaved((s) => (threadRoot ? null : s.outbox[convId]));
  useEffect(() => {
    if (!waiting) return;
    const items = useSaved.getState().takeOutbox(convId);
    if (!items.length) return;
    if (useChat.getState().composer[composerKey]?.editing) {
      setText("");
      useChat.getState().clearComposer(composerKey);
    }
    const made = items.filter((i) => i.file).map((i) => i.file);
    if (made.length) addFiles(made);
    const room = MAX_FILES - filesRef.current.length;
    const saved = items.filter(isFileItem);
    if (saved.length > room) toast.error(`You can attach up to ${MAX_FILES} files per message`);
    const entries = saved.slice(0, Math.max(0, room)).map((i) => {
      const a = itemAttachment(i);
      return { id: ++seq, name: a.name, size: a.size, image: a.kind === "image", saved: true, preview: null, progress: 1, status: "done", attachment: a, ctrl: new AbortController() };
    });
    if (entries.length) setFiles((current) => [...current, ...entries]);
    const texts = items.filter((i) => !isFileItem(i) && !i.file).map(itemText);
    if (texts.length) setText((t) => [t, ...texts].filter(Boolean).join("\n").slice(0, MAX_TEXT));
    input.current?.focus();
  }, [waiting, convId, composerKey, addFiles]);

  async function upload(entry) {
    const update = (patch) => setFiles((fs) => fs.map((f) => (f.id === entry.id ? { ...f, ...patch } : f)));
    try {
      const [attachment, dims] = await Promise.all([
        uploadEncrypted(entry.file, { onProgress: (p) => update({ progress: p }), signal: entry.ctrl.signal }),
        entry.image ? imageSize(entry.file) : isVideoFile(entry.file) ? videoSize(entry.file) : {},
      ]);
      update({ status: "done", attachment: { ...attachment, ...dims } });
    } catch (err) {
      if (err.name === "AbortError") return;
      update({ status: "error" });
      toast.error(`${entry.name} didn't upload`, err.message);
    }
  }

  function removeFile(id) {
    setFiles((fs) => {
      const f = fs.find((x) => x.id === id);
      f?.ctrl.abort();
      if (f?.preview) URL.revokeObjectURL(f.preview);
      return fs.filter((x) => x.id !== id);
    });
  }

  useImperativeHandle(ref, () => ({ addFiles, focus: () => input.current?.focus() }), [addFiles]);

  const uploading = files.some((f) => f.status === "uploading");
  const ready = files.filter((f) => f.status === "done");
  const canSend = !uploading && (text.trim() || ready.length) && !(editing && !text.trim());

  async function send() {
    if (!canSend) return;
    const body = text.trim();
    stopTyping();
    const chat = useChat.getState();
    if (editing) {
      setText("");
      chat.clearComposer(composerKey);
      if (body !== editing.text) chat.editMessage(editing, body).catch((e) => toast.error("Edit not saved", e.message));
      return;
    }
    const attachments = ready.map((f) => f.attachment);
    files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
    setText("");
    setFiles([]);
    chat.clearComposer(composerKey);
    chat.sendMessage(convId, { text: body, attachments, replyTo, threadRoot }).catch(() => {});
  }

  function onKeyDown(e) {
    if (e.key === "Escape" && emojiDock) {
      e.preventDefault();
      setEmojiDock(false);
    } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && enterToSend) {
      e.preventDefault();
      send();
    } else if (e.key === "Escape" && (replyTo || editing)) {
      e.preventDefault();
      if (editing) setText("");
      useChat.getState().clearComposer(composerKey);
    } else if (e.key === "ArrowUp" && !text && !files.length) {
      // Edit my last message, like most desktop chat apps.
      const items = threadRoot ? useChat.getState().threads[threadRoot]?.items : useChat.getState().messages[convId]?.items;
      const mine = items?.findLast((m) => m.sender?._id === me && m.kind === "user" && !m.deleted && m.text && !m.pending);
      if (mine) {
        e.preventDefault();
        useChat.getState().setEditing(composerKey, mine);
      }
    }
  }

  async function startRecording() {
    try {
      await recorder.start();
      stopTyping();
    } catch {
      toast.error("Microphone unavailable", "Allow microphone access in your browser to record voice messages.");
    }
  }

  const sendVoice = useCallback(async () => {
    setSendingVoice(true);
    try {
      const rec = await recorder.stop();
      if (!rec || rec.elapsed < 0.6) return toast.info("Hold on a little longer to record a voice message");
      const ext = rec.mime.includes("mp4") ? "m4a" : rec.mime.includes("ogg") ? "ogg" : "webm";
      const file = new File([rec.blob], `voice-message.${ext}`, { type: rec.mime });
      const [{ duration, waveform }, attachment] = await Promise.all([analyseAudio(rec.blob), uploadEncrypted(file, { kind: "voice" })]);
      await useChat.getState().sendMessage(convId, {
        attachments: [{ ...attachment, kind: "voice", duration: duration || rec.elapsed, waveform }],
        replyTo,
        threadRoot,
      });
      useChat.getState().clearComposer(composerKey);
    } catch (err) {
      toast.error("Voice message not sent", err.message);
    } finally {
      setSendingVoice(false);
    }
  }, [recorder, convId, replyTo, threadRoot, composerKey]);

  useEffect(() => {
    if (recorder.state === "recording" && recorder.elapsed >= MAX_VOICE_SECONDS) sendVoice();
  }, [recorder.state, recorder.elapsed, sendVoice]);

  const recording = recorder.state === "recording" || sendingVoice;

  /** An emoji where the cursor is. On touch screens the keyboard stays down. */
  function insertEmoji(emoji) {
    const el = input.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    setText((t) => (t.slice(0, start) + emoji + t.slice(end)).slice(0, MAX_TEXT));
    requestAnimationFrame(() => {
      if (!touch) el?.focus();
      el?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  }

  function toggleEmoji() {
    if (emojiDock) {
      setEmojiDock(false);
      input.current?.focus(); // back to typing (on touch screens: the keyboard comes back)
    } else {
      if (touch) input.current?.blur(); // the keyboard goes, the panel takes its place
      else input.current?.focus();
      setEmojiDock(true);
    }
  }

  // Back closes the panel (Chat-android's Back button sends "close").
  useEffect(() => {
    const el = dock.current;
    if (!emojiDock || !el) return;
    const close = () => setEmojiDock(false);
    el.addEventListener("close", close);
    return () => el.removeEventListener("close", close);
  }, [emojiDock]);

  return (
    <div className={`composer${emojiDock ? " has-emoji-dock" : ""}`}>
      {(replyTo || editing) && (
        <div className="composer-context">
          {editing ? <Pencil size={16} /> : <Reply size={16} />}
          <span>
            <strong>{editing ? "Editing message" : `Replying to ${replyTo.sender?._id === me ? "yourself" : replyTo.sender?.displayName}`}</strong>
            <span>{messagePreview(editing || replyTo, me)}</span>
          </span>
          <button
            className="icon-btn sm"
            aria-label={editing ? "Cancel editing" : "Cancel reply"}
            onClick={() => {
              if (editing) setText("");
              useChat.getState().clearComposer(composerKey);
            }}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {files.length > 0 && (
        <ul className="tray" aria-label="Attachments">
          {files.map((f) => (
            <li key={f.id} className={`tray-item ${f.status}`}>
              {f.image ? f.saved ? <SecureImage a={f.attachment} alt="" /> : <img src={f.preview} alt="" /> : <span className="file-ext tone-violet">{fileExt(f.name)}</span>}
              {!f.image && (
                <span className="tray-info">
                  <strong>{f.name}</strong>
                  <small>{f.status === "error" ? "Upload failed" : formatBytes(f.size)}</small>
                </span>
              )}
              {f.status === "uploading" && <span className="tray-progress" style={{ "--p": f.progress }} />}
              <button className="tray-remove" onClick={() => removeFile(f.id)} aria-label={`Remove ${f.name}`}>
                <X size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className={`composer-bar ${recording ? "is-recording" : ""}`}>
        {recording ? (
          <>
            <button className="icon-btn" onClick={recorder.cancel} disabled={sendingVoice} aria-label="Discard recording">
              <Trash2 size={19} />
            </button>
            <span className="rec-dot" aria-hidden="true" />
            <span className="rec-time" aria-live="off">
              {formatDuration(recorder.elapsed)}
            </span>
            <div className="rec-wave" aria-hidden="true">
              {recorder.levels.map((l, i) => (
                <i key={i} style={{ height: `${l * 100}%` }} />
              ))}
            </div>
            <button className="send-btn" onClick={sendVoice} disabled={sendingVoice} aria-label="Send voice message">
              {sendingVoice ? <LoaderCircle size={19} className="spinner" /> : <SendHorizontal size={19} />}
            </button>
          </>
        ) : (
          <>
            <button className="icon-btn" onClick={() => fileInput.current.click()} aria-label="Attach files" title="Attach files" disabled={Boolean(editing)}>
              <Paperclip size={19} />
            </button>
            <input ref={fileInput} type="file" multiple hidden onChange={(e) => (addFiles(e.target.files), (e.target.value = ""))} />
            <label className="sr-only" htmlFor={`composer-${composerKey}`}>
              Message
            </label>
            <textarea
              id={`composer-${composerKey}`}
              ref={input}
              className="composer-input"
              rows={1}
              value={text}
              placeholder={editing ? "Edit your message" : placeholder}
              onChange={onChange}
              onKeyDown={onKeyDown}
              onFocus={() => touch && setEmojiDock(false)} // typing again: the keyboard takes its place back
              onPaste={(e) => {
                const pasted = [...e.clipboardData.files];
                if (pasted.length) {
                  e.preventDefault();
                  addFiles(pasted);
                }
              }}
              maxLength={MAX_TEXT}
            />
            <button
              className="icon-btn"
              onClick={toggleEmoji}
              aria-label={emojiDock ? (touch ? "Show keyboard" : "Close emojis") : "Insert emoji"}
              aria-expanded={emojiDock}
              title={emojiDock ? (touch ? "Keyboard" : "Close emojis") : "Emoji"}
            >
              {emojiDock ? touch ? <Keyboard size={19} /> : <X size={19} /> : <Smile size={19} />}
            </button>
            {/* Sending leaves the focus in the text box, so a phone's keyboard stays open. */}
            {canSend || editing || !recorder.supported ? (
              <button className="send-btn" onMouseDown={(e) => e.preventDefault()} onClick={send} disabled={!canSend} aria-label={editing ? "Save edit" : "Send message"}>
                {uploading ? <LoaderCircle size={19} className="spinner" /> : <SendHorizontal size={19} />}
              </button>
            ) : (
              <button className="send-btn mic" onClick={startRecording} aria-label="Record a voice message" title="Record a voice message">
                <Mic size={19} />
              </button>
            )}
          </>
        )}
      </div>

      {emojiDock && !recording && (
        <div
          ref={dock}
          className="emoji-dock"
          role="dialog"
          aria-label="Emoji"
          onKeyDown={(e) => e.key === "Escape" && (e.preventDefault(), setEmojiDock(false), input.current?.focus())}
        >
          <EmojiPicker onPick={insertEmoji} docked search={!touch} />
        </div>
      )}
    </div>
  );
}

