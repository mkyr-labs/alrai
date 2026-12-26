import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./base.css";
import "./shell.css";
import "./chat.css";
import "./settings.css";
import "./memory.css";

createRoot(document.getElementById("root")!).render(<App />);
