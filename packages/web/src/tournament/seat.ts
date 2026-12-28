import type { Choice } from "@container/engine";
import type { ExhibitionTurn } from "../local/local-client.js";
import type { Entry } from "./roster.js";

const sources = import.meta.glob<string>("./entries/*.txt", { query: "?raw", import: "default" });

export class TournamentSeat {
  private readonly worker = new Worker(new URL("./guest.ts", import.meta.url), { type: "module" });
  private pending: { accept: (data: Reply) => void; fail: () => void } | undefined;
  private stopped = false;
  readonly name: string;
  constructor(private readonly entry: Entry) {
    this.name = entry.label;
    this.worker.onmessage = (e) => this.pending?.accept(e.data);
    this.worker.onerror = () => this.close();
  }
  async start() {
    const source = await sources[`./entries/${this.entry.sha}.txt`]?.();
    if (!source) throw Error("Missing submission");
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
    const sha = Array.from(new Uint8Array(bytes), (n) => n.toString(16).padStart(2, "0")).join("");
    if (sha !== this.entry.sha) throw Error("Submission changed");
    if (!(await this.send(source, 30000)).ready) throw Error("Initialization failed");
  }
  async decide(turn: ExhibitionTurn) {
    const reply = await this.send(JSON.stringify(turn), 3500);
    if (!reply.answer) throw Error("Decision failed");
    return reply.answer;
  }
  private send(input: string, limit: number) {
    if (this.stopped || this.pending) throw Error("Seat unavailable");
    return new Promise<Reply>((resolve, reject) => {
      const timeout = setTimeout(() => this.close(), limit);
      const settle = (reply?: Reply) => {
        clearTimeout(timeout);
        this.pending = undefined;
        if (!reply || reply.failed) reject(Error("Guest failed"));
        else resolve(reply);
      };
      this.pending = { accept: settle, fail: () => settle() };
      this.worker.postMessage(input);
    });
  }
  close() {
    this.stopped = true;
    this.worker.terminate();
    this.pending?.fail();
  }
}
interface Reply {
  ready?: boolean;
  answer?: Choice;
  failed?: boolean;
}
