// Apply the saved theme before first paint to avoid a flash (external file so the CSP can stay strict).
try {
  var t = (JSON.parse(localStorage.getItem("chitchat-ui") || "{}").state || {}).theme || "system";
  if (t === "system") t = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  document.documentElement.dataset.theme = t;
} catch (e) {}
