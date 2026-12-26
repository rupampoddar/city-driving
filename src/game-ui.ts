import { districtName } from "./city/plan";
import type { CarSpec } from "./cars";
import type { District } from "./city/layout";
import type { HiddenCars } from "./hidden-cars";
import { formatTime, medalFor, type RaceDef, type Races } from "./races";
import type { FineEvent } from "./fines";
import { ordinal, type RaceStanding } from "./rivals";
import type { DiscoverySummary } from "./surprises";

/**
 * The player's screen: speed, street sign, map, and whatever a race needs. Every
 * element exists from the start and is only shown, hidden or retexted.
 */

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const MEDAL_NAMES = { gold: "Gold", silver: "Silver", bronze: "Bronze" } as const;

export class GameUi {
  readonly mini = $<HTMLCanvasElement>("minimap");
  readonly full = $<HTMLCanvasElement>("fullmap");

  private readonly speed = $("speed-value");
  private readonly gear = $("gear");
  private readonly street = $("street");
  private readonly district = $("district");
  private readonly prompt = $("prompt");
  private readonly raceBar = $("race-bar");
  private readonly raceTime = $("race-time");
  private readonly racePlace = $("race-place");
  private readonly raceLeft = $("race-left");
  private readonly raceAim = $("race-aim");
  private readonly raceDistance = $("race-distance");
  private readonly raceArrow = $("race-arrow");
  private readonly count = $("count");
  private readonly result = $("result");
  private readonly toastEl = $("toast");
  private readonly mapPanel = $("map-panel");
  private readonly intro = $("intro");
  private readonly statusBar = $("status");
  private readonly condFill = $("cond-fill");
  private readonly condValue = $("cond-value");
  private readonly fineValue = $("fine-value");
  private readonly fineFeed = $("fine-feed");
  private promptId = "";
  private toastTimer = 0;
  private countTimer = 0;

  get mapOpen(): boolean {
    return !this.mapPanel.hidden;
  }

  toggleMap(open = !this.mapOpen): void {
    this.mapPanel.hidden = !open;
  }

  dismissIntro(): void {
    this.intro.classList.add("gone");
  }

  drive(speed: number, gear: number): void {
    text(this.speed, String(Math.round(speed * 3.6)));
    text(this.gear, gear === -1 ? "R" : String(gear));
  }

  place(street: string, district: string): void {
    text(this.street, street);
    text(this.district, district);
  }

  /** `bearing` is the target direction relative to the view, 0 = straight ahead. */
  race(
    races: Races,
    aim: { bearing: number; distance: number } | null,
    cars: HiddenCars,
    dashOffer = false,
    standings: readonly RaceStanding[] = [],
  ): void {
    const { phase, current } = races;
    if (phase === "roam" && !races.nearby && cars.nearby) this.offerCar(cars.nearby, cars);
    else if (phase === "roam" && !races.nearby && !cars.nearby && dashOffer) this.offerDash();
    else this.showPrompt(phase === "roam" ? races.nearby : null, races);

    if (phase === "finished" && standings.length > 0) this.updateStandings(standings);

    const active = current !== null && (phase === "racing" || phase === "countdown");
    this.raceBar.hidden = !active;
    if (!active || !current) return;
    text(this.raceTime, formatTime(races.seconds));
    const me = standings.find((s) => s.isPlayer);
    text(this.racePlace, me ? `${ordinal(me.place)} of ${standings.length}` : "");
    const done = races.collected.filter(Boolean).length;
    text(this.raceLeft, `${done} of ${current.checkpoints.length}`);
    const medal = medalFor(current, races.seconds);
    text(
      this.raceAim,
      medal ? `${MEDAL_NAMES[medal]} until ${formatTime(current.medals[medal === "gold" ? 0 : medal === "silver" ? 1 : 2])}` : "Keep going",
    );
    if (aim) {
      this.raceArrow.style.transform = `rotate(${aim.bearing}rad)`;
      text(this.raceDistance, `${Math.round(aim.distance / 10) * 10} m`);
    }
  }

  clearRace(): void {
    this.hideRace();
    clearTimeout(this.countTimer);
    this.promptId = "";
    this.prompt.hidden = true;
    this.raceBar.hidden = true;
  }

  counting(n: number): void {
    clearTimeout(this.countTimer);
    this.count.hidden = false;
    text(this.count, n > 0 ? String(n) : "Go");
    // Restart the pop animation.
    this.count.classList.remove("pop");
    void this.count.offsetWidth;
    this.count.classList.add("pop");
    if (n === 0) this.countTimer = window.setTimeout(() => (this.count.hidden = true), 700);
  }

  showResult(races: Races, standings: readonly RaceStanding[] = []): void {
    const r = races.result;
    if (!r) return;
    text($("result-name"), r.race.name);
    text($("result-time"), formatTime(r.seconds));
    const medal = $("result-medal");
    medal.dataset.medal = r.medal ?? "none";
    text(medal, r.medal ? `${MEDAL_NAMES[r.medal]} medal` : `Bronze is ${formatTime(r.race.medals[2])}`);
    text(
      $("result-note"),
      r.isBest
        ? r.previousBest === null
          ? "Your first time here. Race again to chase your ghost."
          : `New best, ${(r.previousBest - r.seconds).toFixed(2)} s quicker.`
        : `Your best is ${formatTime(r.previousBest!)}.`,
    );
    this.updateStandings(standings);
    this.result.hidden = false;
  }

  private updateStandings(standings: readonly RaceStanding[]): void {
    const me = standings.find((s) => s.isPlayer);
    text($("result-place"), me ? `${ordinal(me.place)} of ${standings.length}` : "");
    const list = $("result-standings");
    list.replaceChildren(
      ...standings.map((s) => {
        const li = document.createElement("li");
        if (s.isPlayer) li.className = "you";
        const place = document.createElement("span");
        place.textContent = ordinal(s.place);
        const dot = document.createElement("span");
        dot.className = "swatch";
        dot.style.background = s.hex;
        const name = document.createElement("span");
        name.textContent = s.name;
        const time = document.createElement("span");
        time.className = "t";
        time.textContent = s.finished && s.time !== null ? formatTime(s.time) : "Still racing";
        li.append(place, dot, name, time);
        return li;
      }),
    );
  }

  hideRace(): void {
    this.result.hidden = true;
    this.count.hidden = true;
  }

  toast(title: string, detail = ""): void {
    clearTimeout(this.toastTimer);
    text($("toast-title"), title);
    text($("toast-detail"), detail);
    this.toastEl.classList.add("show");
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove("show"), 2600);
  }

  /** Top-right condition bar & session fines pill (hidden when spotless at $0). */
  status(condition: number, sessionFines: number): void {
    const c = Math.max(0, Math.min(100, Math.round(condition)));
    const show = c < 100 || sessionFines > 0;
    this.statusBar.hidden = !show;
    if (!show) return;
    this.condFill.style.width = `${c}%`;
    this.condFill.style.backgroundColor = c > 55 ? "var(--ok)" : c > 30 ? "var(--warn)" : "var(--bad)";
    text(this.condValue, `${c}%`);
    text(this.fineValue, `$${sessionFines}`);
    this.fineValue.classList.toggle("owed", sessionFines > 0);
  }

  /** Compact transient ticket chip below the top-right status pill. */
  fine(event: FineEvent): void {
    const chip = document.createElement("div");
    chip.className = "fine-chip";
    const amt = document.createElement("b");
    amt.textContent = `+$${event.amount}`;
    chip.append(amt, event.label);
    this.fineFeed.prepend(chip);
    while (this.fineFeed.children.length > 3) this.fineFeed.lastElementChild?.remove();
    window.setTimeout(() => chip.remove(), 2900);
  }

  clearFines(): void {
    this.fineFeed.replaceChildren();
  }

  /** Driving record section on the M map panel. */
  record(condition: number, sessionFines: number, lifetimeFines: number, repairs: number): void {
    const items: HTMLLIElement[] = [];
    const add = (label: string, value: string) => {
      const row = document.createElement("li");
      const b = document.createElement("b");
      b.textContent = label;
      row.append(b, value);
      items.push(row);
    };
    add("Car condition", `${Math.max(0, Math.min(100, Math.round(condition)))}%${condition < 100 ? " · visit green Repair bay" : ""}`);
    add("Fines", `${sessionFines > 0 ? `$${sessionFines} now` : "Clean drive"} · $${lifetimeFines} total`);
    add("Repairs", String(repairs));
    $("record").replaceChildren(...items);
  }

  /** The car list beside the map: what you have, and which districts to search. */
  garage(owned: readonly CarSpec[], driving: CarSpec, hints?: readonly { district: District; count: number }[]): void {
    $("owned").replaceChildren(
      ...owned.map((car) => {
        const row = document.createElement("li");
        const name = document.createElement("b");
        name.textContent = car.name;
        row.append(name, car === driving ? "You're in it" : car.blurb);
        return row;
      }),
    );
    if (!hints) return;
    $("hints").replaceChildren(
      ...(hints.length
        ? hints.map(({ district, count }) => {
            const row = document.createElement("li");
            const name = districtName(district);
            const where = name === "Harbour" ? "the Harbour" : name;
            row.textContent = `${count} ${count === 1 ? "car" : "cars"} hidden in ${where}`;
            return row;
          })
        : [Object.assign(document.createElement("li"), { textContent: "You found every hidden car." })]),
    );
  }

  /** Compact discovery counts below the hidden-car hints on the map panel. */
  discoveries(summary: DiscoverySummary): void {
    const items: HTMLLIElement[] = [];
    const add = (label: string, value: string) => {
      const row = document.createElement("li");
      const b = document.createElement("b");
      b.textContent = label;
      row.append(b, value);
      items.push(row);
    };
    add("Speed traps", `${summary.trapsFound} of ${summary.trapsTotal}`);
    add("Named jumps", `${summary.jumpsFound} of ${summary.jumpsTotal}`);
    add("Secrets", `${summary.secretsFound} of ${summary.secretsTotal}`);
    $("discoveries").replaceChildren(...items);
    const hint = $("secret-hint");
    hint.textContent = summary.hint ?? "You found every secret.";
    hint.classList.toggle("done", summary.hint === null);
  }

  private offerDash(): void {
    const id = "dash:offer";
    if (id === this.promptId) return;
    this.promptId = id;
    this.prompt.hidden = false;
    this.dismissIntro();
    this.prompt.classList.remove("car");
    text($("prompt-name"), "Street racer");
    text($("prompt-blurb"), "Quick dash to a beacon across town. Honk to race.");
    text($("prompt-key"), "H");
    text($("prompt-action"), "Honk");
    text($("prompt-best"), "Or ignore it");
  }

  private offerCar(car: CarSpec, cars: HiddenCars): void {
    const id = `car:${car.id}`;
    if (id === this.promptId) return;
    this.promptId = id;
    this.prompt.hidden = false;
    this.dismissIntro();
    this.prompt.classList.add("car");
    text($("prompt-name"), car.name);
    text($("prompt-blurb"), `${car.blurb}.`);
    text($("prompt-key"), "E");
    text($("prompt-action"), "Take it");
    text($("prompt-best"), `Hidden car ${cars.owned.length} of ${cars.total}`);
  }

  private showPrompt(race: RaceDef | null, races: Races): void {
    // The best time shown belongs to one car, so switching cars refreshes it.
    const id = race ? `${race.id}:${races.car.id}` : "";
    if (id === this.promptId) return;
    this.promptId = id;
    this.prompt.hidden = race === null;
    if (!race) return;
    this.dismissIntro();
    this.prompt.classList.remove("car");
    text($("prompt-key"), "E");
    text($("prompt-action"), "Race");
    text($("prompt-name"), race.name);
    text($("prompt-blurb"), race.blurb);
    const best = races.bestFor(race);
    text($("prompt-best"), best === null ? `Gold: ${formatTime(race.medals[0])}` : `Your best: ${formatTime(best)}`);
  }
}

function text(el: HTMLElement, value: string): void {
  if (el.textContent !== value) el.textContent = value;
}
