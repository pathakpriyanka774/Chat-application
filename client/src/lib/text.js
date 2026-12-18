const URL_RE = /(\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/gi;

/** Split text into strings and link descriptors (rendered by React, so no HTML injection). */
export function linkify(text) {
  return text.split(URL_RE).map((part, i) => (i % 2 ? { href: part } : part));
}

const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|\s)+$/u;

/** 1–3 emoji and nothing else → render large without a bubble. */
export function isEmojiOnly(text) {
  if (!text || text.length > 24 || !EMOJI_ONLY.test(text)) return false;
  const count = [...new Intl.Segmenter().segment(text.replace(/\s/g, ""))].length;
  return count > 0 && count <= 3;
}
