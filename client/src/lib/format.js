const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const weekdayLong = new Intl.DateTimeFormat(undefined, { weekday: "long" });
const shortDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const longDate = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "long", year: "numeric" });

const DAY = 86_400_000;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const daysAgo = (d) => Math.round((startOfDay(new Date()) - startOfDay(d)) / DAY);

export const formatTime = (v) => time.format(new Date(v));

/** Chat list: 09:20 · Yesterday · Mon · 12 Mar */
export function formatListTime(v) {
  const d = new Date(v);
  const n = daysAgo(d);
  if (n === 0) return time.format(d);
  if (n === 1) return "Yesterday";
  if (n < 7) return weekday.format(d);
  return shortDate.format(d);
}

/** Message list day dividers */
export function formatDay(v) {
  const d = new Date(v);
  const n = daysAgo(d);
  if (n === 0) return "Today";
  if (n === 1) return "Yesterday";
  if (n < 7) return weekdayLong.format(d);
  return longDate.format(d);
}

export const sameDay = (a, b) => startOfDay(new Date(a)) === startOfDay(new Date(b));

export function formatRelative(v) {
  const diff = Date.now() - new Date(v).getTime();
  const m = Math.round(diff / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = new Date(v);
  return daysAgo(d) === 1 ? `yesterday at ${time.format(d)}` : `${shortDate.format(d)} at ${time.format(d)}`;
}

export const formatLastSeen = (v) => (v ? `last seen ${formatRelative(v)}` : "offline");

export function formatBytes(n = 0) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(1)} GB`;
}

export function formatDuration(sec = 0) {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const fileExt = (name = "") => (name.includes(".") ? name.split(".").pop().slice(0, 4).toUpperCase() : "FILE");

export const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
