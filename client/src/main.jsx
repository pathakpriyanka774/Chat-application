import "@fontsource-variable/plus-jakarta-sans";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { watchKeyboard } from "./lib/keyboard";
import { ANDROID } from "./lib/platform";
import { unlockAudio } from "./lib/sound";
import "./styles/tokens.css";
import "./styles/base.css";

unlockAudio();
watchKeyboard();
if (ANDROID) document.documentElement.classList.add("app-android"); // base.css: the page itself never moves

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);
