/**
 * Backgrounds for moments made of words. A moment stores only the number, so these can be
 * restyled later; each keeps white text readable (at least 4.5:1 at its lightest end).
 */
export const BACKGROUNDS = [
  { name: "Iris", css: "linear-gradient(155deg, #4b3cd8, #7c4dea)" },
  { name: "Night", css: "linear-gradient(155deg, #1c1a33, #3b3668)" },
  { name: "Ember", css: "linear-gradient(155deg, #a8340b, #c24a17)" },
  { name: "Fern", css: "linear-gradient(155deg, #0a6b55, #0f8466)" },
  { name: "Harbour", css: "linear-gradient(155deg, #0b4f7a, #0b6aa3)" },
  { name: "Rose", css: "linear-gradient(155deg, #a3134f, #c81e4a)" },
  { name: "Plum", css: "linear-gradient(155deg, #5b1a91, #8e1fa0)" },
  { name: "Slate", css: "linear-gradient(155deg, #2e3142, #4a4e63)" },
];

export const backgroundOf = (i) => BACKGROUNDS[Number.isInteger(i) && BACKGROUNDS[i] ? i : 0].css;

/** Fewer words, bigger type. */
export function textSize(text = "") {
  const n = text.length;
  if (n <= 40) return "clamp(1.75rem, 6.5vmin, 2.5rem)";
  if (n <= 120) return "clamp(1.375rem, 5vmin, 1.875rem)";
  if (n <= 300) return "clamp(1.125rem, 4vmin, 1.5rem)";
  return "clamp(1rem, 3.4vmin, 1.25rem)";
}

export const MAX_TEXT = 700;
export const MAX_CAPTION = 300;
