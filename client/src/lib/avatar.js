// Soft two-tone gradients; a user always gets the same one.
const PALETTE = [
  ["#7C6CFF", "#5B4CF0"],
  ["#F59E7A", "#E86F5C"],
  ["#4FC3A1", "#1F9E80"],
  ["#F7B955", "#E8912D"],
  ["#5AB8F2", "#3A86D9"],
  ["#E879B6", "#C9508F"],
  ["#9B8AFB", "#7058E8"],
  ["#64C7C9", "#3A9EA8"],
];

export function avatarColors(seed = "") {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

export function initials(name = "?") {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts.length > 1 ? parts[0][0] + parts.at(-1)[0] : parts[0].slice(0, 2)).toUpperCase();
}
