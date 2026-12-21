import "@fontsource-variable/plus-jakarta-sans";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { watchKeyboard } from "./lib/keyboard";
import { unlockAudio } from "./lib/sound";
import "./styles/tokens.css";
import "./styles/base.css";

unlockAudio();
watchKeyboard();

createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);
