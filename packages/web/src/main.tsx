import "@fontsource/barlow/latin-400.css";
import "@fontsource/barlow/latin-500.css";
import "@fontsource/barlow/latin-600.css";
import "@fontsource/barlow-condensed/latin-500.css";
import "@fontsource/barlow-condensed/latin-600.css";
import "@fontsource/barlow-condensed/latin-700.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/play.css";
import "./styles/moments.css";
import "./styles/setup.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App, Splash } from "./App.js";
import { boot } from "./boot.js";
import { GameSession } from "./store/session.js";
import { Setup } from "./ui/Setup.js";

const root = document.getElementById("root");
if (!root) throw new Error("no #root element");

const booted =
  window.location.pathname === "/challenge" ||
  new URLSearchParams(window.location.search).get("challenge") === "1"
    ? { kind: "challenge" as const }
    : boot(window, import.meta.env.DEV);

if (booted.kind === "challenge") {
  const { Challenge } = await import("./tournament/Challenge.js");
  createRoot(root).render(<Challenge />);
} else if (booted.kind === "setup") {
  createRoot(root).render(
    <StrictMode>
      <Setup token={booted.token} />
    </StrictMode>,
  );
} else if (booted.kind === "no-token") {
  createRoot(root).render(
    <StrictMode>
      <Splash title="No seat token">
        <p>
          Start a game with <code>npm start</code> and open the link it prints — it carries your
          seat token. Or watch a <a href="?demo=1">demo game</a>.
        </p>
      </Splash>
    </StrictMode>,
  );
} else {
  const session = new GameSession(booted.client);
  createRoot(root).render(
    <StrictMode>
      <App session={session} {...(booted.kind === "demo" ? { demo: booted.client } : {})} />
    </StrictMode>,
  );
}
