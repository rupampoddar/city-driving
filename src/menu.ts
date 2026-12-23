/**
 * UI for the hot-lap game: start screen, countdown, in-race HUD, results.
 *
 * The render loop drives the HUD text from the LapTimer snapshot. State
 * transitions update the overlay visibility and contents — there is no per-frame
 * DOM churn for the menus themselves.
 */

import type { RaceState } from "./lap";
import { formatLapTime, formatDelta, type LapFrame } from "./lap";

export class GameUi {
  private readonly menu: HTMLElement;
  private readonly title: HTMLElement;
  private readonly bestMenu: HTMLElement;
  private readonly hint: HTMLElement;

  private readonly countdown: HTMLElement;
  private readonly countdownText: HTMLElement;

  private readonly hud: HTMLElement;
  private readonly currentTime: HTMLElement;
  private readonly lastTime: HTMLElement;
  private readonly bestTime: HTMLElement;
  private readonly deltaTime: HTMLElement;

  private readonly results: HTMLElement;
  private readonly resultsTime: HTMLElement;
  private readonly resultsBest: HTMLElement;
  private readonly resultsDelta: HTMLElement;
  private readonly resultsNewBest: HTMLElement;
  private readonly resultsHint: HTMLElement;

  private lastState: RaceState | null = null;
  private lastBest = -1;
  private lastShownLast = -1;

  constructor(parent: HTMLElement) {
    this.menu = makeSection(parent, "menu", "overlay centered");
    this.title = document.createElement("h1");
    this.bestMenu = document.createElement("div");
    this.bestMenu.className = "best";
    this.hint = document.createElement("div");
    this.hint.className = "hint";
    this.hint.textContent = "Press any key to drive";
    this.menu.append(this.title, this.bestMenu, this.hint);

    this.countdown = makeSection(parent, "countdown", "overlay centered");
    this.countdownText = document.createElement("div");
    this.countdownText.className = "countdown-text";
    this.countdown.append(this.countdownText);

    this.hud = makeSection(parent, "hud", "hud-top");
    // Primary row: big current time.
    const primary = document.createElement("div");
    primary.className = "kv";
    this.currentTime = document.createElement("span");
    this.currentTime.className = "kv-value";
    this.currentTime.textContent = "0:00.000";
    this.deltaTime = document.createElement("span");
    this.deltaTime.className = "kv-value delta";
    primary.append(this.currentTime, this.deltaTime);
    // Secondary row: last and best.
    const secondary = document.createElement("div");
    secondary.className = "kv-row";
    this.lastTime = document.createElement("span");
    this.lastTime.className = "secondary";
    this.lastTime.textContent = "";
    this.bestTime = document.createElement("span");
    this.bestTime.className = "secondary";
    this.bestTime.textContent = "";
    secondary.append(this.lastTime, this.bestTime);
    this.hud.append(primary, secondary);

    this.results = makeSection(parent, "results", "overlay centered");
    this.resultsTime = document.createElement("div");
    this.resultsTime.className = "results-time";
    this.resultsBest = document.createElement("div");
    this.resultsBest.className = "results-best";
    this.resultsDelta = document.createElement("div");
    this.resultsDelta.className = "results-delta";
    this.resultsNewBest = document.createElement("div");
    this.resultsNewBest.className = "new-best";
    this.resultsNewBest.textContent = "NEW BEST";
    this.resultsHint = document.createElement("div");
    this.resultsHint.className = "hint";
    this.resultsHint.textContent = "R to retry · Esc for menu";
    this.results.append(this.resultsTime, this.resultsDelta, this.resultsBest, this.resultsNewBest, this.resultsHint);

    this.title.textContent = "HOT LAP";
  }

  /** Update every frame from the render loop. */
  update(frame: LapFrame): void {
    if (frame.state !== this.lastState) this.onStateChange(frame.state);
    switch (frame.state) {
      case "idle":
        this.refreshMenu(frame);
        break;
      case "countdown":
        this.refreshCountdown(frame);
        break;
      case "racing":
        this.refreshHud(frame);
        break;
      case "finished":
        this.refreshResults(frame);
        break;
    }
    this.lastState = frame.state;
  }

  /** Lets the menu show "press any key" but block that input from reaching the
   *  car once the countdown starts. Returns true if any key was consumed. */
  captureAnyKey(): boolean {
    return !this.menu.classList.contains("hidden");
  }

  private onStateChange(state: RaceState): void {
    this.menu.classList.toggle("hidden", state !== "idle");
    this.countdown.classList.toggle("hidden", state !== "countdown");
    this.hud.classList.toggle("hidden", state !== "racing");
    this.results.classList.toggle("hidden", state !== "finished");
  }

  private refreshMenu(frame: LapFrame): void {
    if (frame.bestLapSeconds !== this.lastBest) {
      this.bestMenu.textContent =
        frame.bestLapSeconds > 0 ? `best · ${formatLapTime(frame.bestLapSeconds)}` : "";
      this.lastBest = frame.bestLapSeconds;
    }
  }

  private refreshCountdown(frame: LapFrame): void {
    const n = Math.ceil(frame.countdownLeft);
    if (n > 0) this.countdownText.textContent = String(n);
    else this.countdownText.textContent = "GO";
  }

  private refreshHud(frame: LapFrame): void {
    this.currentTime.textContent = formatLapTime(frame.currentLapSeconds);
    if (frame.bestLapSeconds > 0) {
      this.bestTime.textContent = `best · ${formatLapTime(frame.bestLapSeconds)}`;
      const delta = frame.currentLapSeconds - frame.bestLapSeconds;
      this.deltaTime.textContent = formatDelta(delta);
      this.deltaTime.className =
        "kv-value delta" + (delta < 0 ? " good" : delta > 0 ? " bad" : "");
    } else {
      this.bestTime.textContent = "best · —";
      this.deltaTime.textContent = "";
      this.deltaTime.className = "kv-value delta";
    }
    if (frame.lastLapSeconds > 0 && frame.lastLapSeconds !== this.lastShownLast) {
      this.lastTime.textContent = `last · ${formatLapTime(frame.lastLapSeconds)}`;
      this.lastShownLast = frame.lastLapSeconds;
    }
  }

  private refreshResults(frame: LapFrame): void {
    this.resultsTime.textContent = formatLapTime(frame.lastLapSeconds);
    if (frame.bestLapSeconds > 0) {
      this.resultsBest.textContent = `best · ${formatLapTime(frame.bestLapSeconds)}`;
      const delta = frame.lastLapSeconds - frame.bestLapSeconds;
      this.resultsDelta.textContent = formatDelta(delta);
      this.resultsDelta.className =
        "results-delta" + (delta < 0 ? " good" : delta > 0 ? " bad" : "");
      const isNewBest = frame.bestLapSeconds === frame.lastLapSeconds;
      this.resultsNewBest.classList.toggle("hidden", !isNewBest);
    } else {
      this.resultsBest.textContent = "";
      this.resultsDelta.textContent = "";
      this.resultsNewBest.classList.add("hidden");
    }
  }
}

function makeSection(parent: HTMLElement, id: string, cls: string): HTMLElement {
  const el = document.createElement("div");
  el.id = id;
  el.className = `${cls} hidden`;
  parent.appendChild(el);
  return el;
}