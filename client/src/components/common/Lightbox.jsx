import { ChevronLeft, ChevronRight, Download, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { downloadAttachment } from "../../lib/e2ee";
import { useUI } from "../../store/ui";
import { SaveButton } from "../saved/SaveButton";
import { SecureImage } from "./SecureImage";

export function Lightbox() {
  const box = useUI((s) => s.lightbox);
  const close = useUI((s) => s.closeLightbox);
  const ref = useRef(null);
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (!box) return;
    setIndex(box.index);
    ref.current?.showModal();
  }, [box]);

  if (!box) return null;
  const items = box.items;
  const item = items[index] ?? items[0];
  const go = (d) => setIndex((i) => (i + d + items.length) % items.length);

  return (
    <dialog
      ref={ref}
      className="lightbox"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => e.target === e.currentTarget && close()}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") go(1);
        if (e.key === "ArrowLeft") go(-1);
      }}
      aria-label="Image viewer"
    >
      <div className="lightbox-bar">
        <span>{item.name}</span>
        {item.source && <SaveButton attachment={item} source={item.source} className="icon-btn" size={19} />}
        <button className="icon-btn" onClick={() => downloadAttachment(item).catch(() => {})} aria-label="Download">
          <Download size={19} />
        </button>
        <button className="icon-btn" onClick={close} aria-label="Close">
          <X size={20} />
        </button>
      </div>
      <SecureImage key={item.url} a={item} alt={item.name || ""} />
      {items.length > 1 && (
        <>
          <button className="icon-btn lightbox-nav prev" onClick={() => go(-1)} aria-label="Previous image">
            <ChevronLeft size={22} />
          </button>
          <button className="icon-btn lightbox-nav next" onClick={() => go(1)} aria-label="Next image">
            <ChevronRight size={22} />
          </button>
        </>
      )}
    </dialog>
  );
}
