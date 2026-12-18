/** Thin fetch wrapper. The session lives in an httpOnly cookie, so there is no token handling here. */
export class ApiError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

/**
 * Address of the API when it lives on another domain, baked in at build time from
 * VITE_API_TARGET. Empty = same origin: in dev (Vite proxies to it), behind a rewrite
 * (Vercel), or when the server serves this build itself.
 */
export const API_BASE = import.meta.env.PROD ? (import.meta.env.VITE_API_TARGET || "").trim().replace(/\/+$/, "") : "";

/** Uploaded files are stored as "/uploads/…" paths; they live on the API's domain. */
export const assetUrl = (url) => (url?.startsWith("/uploads/") ? API_BASE + url : url);

let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn) => (onUnauthorized = fn);

export async function api(path, { method = "GET", body, signal } = {}) {
  let res;
  try {
    res = await fetch(`${API_BASE}/api${path}`, {
      method,
      credentials: "include",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    throw new ApiError(0, "Can't reach the server. Check your connection and try again.");
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith("/auth/")) onUnauthorized();
    throw new ApiError(res.status, data?.message || `Request failed (${res.status})`, data?.details);
  }
  return data;
}

const qs = (params) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== ""));
  return s.size ? `?${s}` : "";
};
api.qs = qs;

/** Upload one file with progress. Resolves to the attachment descriptor from the server. */
export function uploadFile(file, { onProgress, signal, fields = {}, filename } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_BASE}/api/uploads`);
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response.attachment);
      else reject(new ApiError(xhr.status, xhr.response?.message || "Upload failed"));
    };
    xhr.onerror = () => reject(new ApiError(0, "Upload failed. Check your connection."));
    xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort());
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    if (filename) form.append("file", file, filename);
    else form.append("file", file);
    xhr.send(form);
  });
}
