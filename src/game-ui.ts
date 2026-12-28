import { districtName } from "./city/plan";
import type { CarSpec } from "./cars";
import type { District } from "./city/layout";
import type { HiddenCars } from "./hidden-cars";
import { formatTime, medalFor, type RaceDef, type Races } from "./races";
import type { PoliceStatus } from "./police";
import type { TaxiStatus } from "./taxi";
import type { MoneyEvent } from "./wallet";
import type { GameMode } from "./rules";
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
  private readonly speedArc = document.getElementById("speed-arc") as unknown as SVGPathElement;
  private readonly rpmArc = document.getElementById("rpm-arc") as unknown as SVGPathElement;
  private readonly speedNeedle = document.getElementById("speed-needle") as unknown as SVGGElement;
  private readonly street = $("street");
  private readonly district = $("district");
  private readonly headingBadge = $("heading-badge");
  private readonly clockDot = $("clock-dot");
  private readonly clockTime = $("clock-time");
  private readonly clockPhase = $("clock-phase");
  private readonly clockDate = $("clock-date");
  private readonly speedArcLen: number;
  private readonly rpmArcLen: number;
  private lastKmh = -1;
  private lastRpmBucket = -1;
  private lastHeading = "";
  private lastClockKey = "";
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
  private readonly modeBadge = $("mode-badge");
  private readonly condSep = $("cond-sep");
  private readonly condBox = $("cond-box");
  private readonly condFill = $("cond-fill");
  private readonly condValue = $("cond-value");
  private readonly cashValue = $("cash-value");
  private readonly moneyFeed = $("money-feed");
  private readonly policeBar = $("police-bar");
  private readonly policeLabel = $("police-label");
  private readonly policeMeter = $("police-meter");
  private readonly policeFill = $("police-fill");
  private readonly policeHint = $("police-hint");
  private readonly taxiBar = $("taxi-bar");
  private readonly taxiTag = $("taxi-tag");
  private readonly taxiArrow = $("taxi-arrow");
  private readonly taxiDest = $("taxi-dest");
  private readonly taxiSub = $("taxi-sub");
  private readonly taxiDist = $("taxi-dist");
  private readonly taxiFare = $("taxi-fare");
  onToggleMode?: () => void;
  onToggleTaxi?: () => void;
  onTogglePolice?: () => void;
  onToggleNight?: () => void;
  onToggleCycle?: () => void;
  onToggleRain?: () => void;
  onToggleGfx?: () => void;
  onToggleSound?: () => void;
  onToggleSteer?: () => void;
  onSelectCar?: (car: CarSpec) => void;
  private promptId = "";
  private toastTimer = 0;
  private countTimer = 0;

  constructor() {
    this.speedArcLen = initSpeedometerDial();
    this.rpmArcLen = initRpmDial();
  }

  get mapOpen(): boolean {
    return !this.mapPanel.hidden;
  }

  toggleMap(open = !this.mapOpen): void {
    this.mapPanel.hidden = !open;
  }

  dismissIntro(): void {
    this.intro.classList.add("gone");
  }

  drive(speed: number, gear: number, rpm = 900): void {
    const kmh = Math.max(0, speed * 3.6);
    const rounded = Math.round(kmh);
    text(this.speed, String(rounded));
    text(this.gear, gear === -1 ? "R" : String(gear));

    const kmhQuant = Math.round(kmh * 2);
    if (kmhQuant !== this.lastKmh) {
      this.lastKmh = kmhQuant;
      const frac = Math.min(1, kmh / 220);
      this.speedArc.style.strokeDashoffset = String(this.speedArcLen * (1 - frac));
      this.speedArc.style.stroke = kmh > 160 ? "#ff5c6c" : kmh > 105 ? "#ffb020" : "#2ee6d2";
      const deg = -120 + frac * 240;
      this.speedNeedle.setAttribute("transform", `rotate(${deg.toFixed(1)} 90 90)`);
    }

    const rpmBucket = Math.round(Math.min(1, Math.max(0, rpm / 8000)) * 60);
    if (rpmBucket !== this.lastRpmBucket) {
      this.lastRpmBucket = rpmBucket;
      const frac = rpmBucket / 60;
      this.rpmArc.style.strokeDashoffset = String(this.rpmArcLen * (1 - frac));
      this.rpmArc.style.stroke = frac > 0.84 ? "#ff4f5a" : "#ffb020";
    }
  }

  heading(yaw: number): void {
    const deg = (((yaw * 180) / Math.PI) % 360 + 360) % 360;
    const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;
    const label = dirs[Math.round(deg / 45) % 8];
    if (label !== this.lastHeading) {
      this.lastHeading = label;
      text(this.headingBadge, label);
    }
  }

  clock(time: string, phase: string, date: string, rain: boolean): void {
    const key = `${time}|${phase}|${date}|${rain ? 1 : 0}`;
    if (key === this.lastClockKey) return;
    this.lastClockKey = key;
    text(this.clockTime, time);
    text(this.clockPhase, rain ? `${phase} · Rain` : phase);
    text(this.clockDate, date);
    const dotColor = rain
      ? "#6cb8ff"
      : phase === "Night" || phase === "Dusk"
        ? "#8ba8ff"
        : phase === "Sunset" || phase === "Dawn"
          ? "#ff965a"
          : "#ffd166";
    this.clockDot.style.background = dotColor;
    this.clockDot.style.boxShadow = `0 0 10px ${dotColor}`;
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

  /** Top-right mode badge, condition bar (hidden in Chill) & live cash balance pill. */
  status(condition: number, cash: number, mode: GameMode = "chill"): void {
    const chill = mode === "chill";
    text(this.modeBadge, chill ? "Chill" : "City Rules");
    this.modeBadge.classList.toggle("rules", !chill);
    this.condBox.hidden = chill;
    this.condSep.hidden = chill;
    const c = Math.max(0, Math.min(100, Math.round(condition)));
    this.condFill.style.width = `${c}%`;
    this.condFill.style.backgroundColor = c > 55 ? "var(--ok)" : c > 30 ? "var(--warn)" : "var(--bad)";
    text(this.condValue, `${c}%`);
    text(this.cashValue, `$${Math.max(0, Math.round(cash))}`);
    this.cashValue.classList.toggle("low", cash < 100);
  }

  /** Compact transient cash / fine chip below the top-right status pill. */
  money(event: MoneyEvent): void {
    const chip = document.createElement("div");
    chip.className = event.kind === "earn" ? "money-chip earn" : "money-chip";
    const amt = document.createElement("b");
    amt.textContent = event.delta >= 0 ? `+$${event.delta}` : `-$${Math.abs(event.delta)}`;
    chip.append(amt, event.label);
    this.moneyFeed.prepend(chip);
    while (this.moneyFeed.children.length > 3) this.moneyFeed.lastElementChild?.remove();
    window.setTimeout(() => chip.remove(), 2900);
  }

  clearFeed(): void {
    this.moneyFeed.replaceChildren();
  }

  /** Compact top-center chase pill (hidden when idle or police off). */
  police(status: PoliceStatus): void {
    const active = status.enabled && status.phase !== "idle";
    this.policeBar.hidden = !active;
    if (!active) return;
    this.dismissIntro();
    const busting = status.bustProgress > 0.05;
    const escaping = !busting && status.phase === "cooldown";
    this.policeBar.classList.toggle("bust", busting);
    this.policeBar.classList.toggle("escape", escaping);
    if (busting) {
      text(this.policeLabel, "Pulled over…");
      this.policeMeter.hidden = false;
      this.policeFill.style.width = `${Math.round(status.bustProgress * 100)}%`;
      text(this.policeHint, "Hit the gas!");
    } else if (escaping) {
      text(this.policeLabel, "Escaping…");
      this.policeMeter.hidden = false;
      this.policeFill.style.width = `${Math.round(status.escapeProgress * 100)}%`;
      text(this.policeHint, "Stay out of sight");
    } else {
      text(this.policeLabel, "Police chase");
      this.policeMeter.hidden = true;
      text(this.policeHint, "Alleys, tunnels or jumps · L off");
    }
  }

  /** Compact top-center taxi job bar (hidden when off duty or in a race/chase). */
  taxi(status: TaxiStatus | null): void {
    const active = status !== null;
    this.taxiBar.hidden = !active;
    if (!active) return;
    this.dismissIntro();
    const driving = status.phase === "driving";
    this.taxiBar.classList.toggle("driving", driving);
    const touch = document.body.classList.contains("touch-mode");
    text(this.taxiTag, driving ? "DROP-OFF" : "TAXI PICKUP");
    text(this.taxiDest, status.targetName);
    text(
      this.taxiSub,
      driving
        ? `${status.targetDistrict} · Slow down in green ring`
        : `${status.targetDistrict} · ${touch ? "Pull up or tap Horn" : "Pull up or honk H"}`,
    );
    text(this.taxiDist, `${Math.max(10, Math.round(status.distance / 10) * 10)} m`);
    text(
      this.taxiFare,
      driving
        ? `Fare $${status.estimatedFare} · Tip +$${status.tip}`
        : touch
          ? `Rides: ${status.completedRides}`
          : `Rides: ${status.completedRides} · J off`,
    );
    this.taxiArrow.style.transform = `rotate(${status.bearing}rad)`;
  }

  /** Driving record section on the M map panel. */
  record(
    condition: number,
    cash: number,
    sessionEarned: number,
    sessionFines: number,
    lifetimeFines: number,
    repairs: number,
    mode: GameMode,
    policeEnabled: boolean,
    timeLabel: string,
    cycleRunning: boolean,
    rain: boolean,
    taxiOnDuty: boolean,
    taxiRides: number,
    gfxLabel: string,
    soundMuted: boolean,
    touchSteerMode: string | null,
  ): void {
    const items: HTMLLIElement[] = [];
    const add = (label: string, value: string) => {
      const row = document.createElement("li");
      const b = document.createElement("b");
      b.textContent = label;
      row.append(b, value);
      items.push(row);
    };
    const addToggle = (label: string, textVal: string, active: boolean, onClick: () => void) => {
      const row = document.createElement("li");
      const b = document.createElement("b");
      b.textContent = label;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `toggle-btn${active ? " on" : ""}`;
      btn.textContent = textVal;
      btn.addEventListener("click", onClick);
      row.append(b, btn);
      items.push(row);
    };
    const chill = mode === "chill";
    addToggle(
      "Mode",
      chill ? "Chill · No fines/police/damage" : "City Rules · Full rules",
      chill,
      () => this.onToggleMode?.(),
    );
    add("Cash", `$${Math.round(cash)}${sessionEarned > 0 ? ` · +$${sessionEarned} earned` : ""}`);
    addToggle(
      "Taxi driver",
      taxiOnDuty ? `On duty · ${taxiRides} rides` : `Off duty · ${taxiRides} rides`,
      taxiOnDuty,
      () => this.onToggleTaxi?.(),
    );
    if (!chill) {
      add("Car condition", `${Math.max(0, Math.min(100, Math.round(condition)))}%${condition < 100 ? " · visit green Repair bay" : ""}`);
      add("Fines", `${sessionFines > 0 ? `$${sessionFines} now` : "Clean drive"} · $${lifetimeFines} total`);
      add("Repairs", String(repairs));
      addToggle("Police", policeEnabled ? "On (L)" : "Off (L)", policeEnabled, () => this.onTogglePolice?.());
    }
    addToggle("Time & sky", `${timeLabel}`, !cycleRunning, () => this.onToggleNight?.());
    const skyRow = items[items.length - 1];
    const cycleBtn = document.createElement("button");
    cycleBtn.type = "button";
    cycleBtn.className = `toggle-btn${cycleRunning ? " on" : ""}`;
    cycleBtn.textContent = cycleRunning ? "Auto" : "Paused";
    cycleBtn.addEventListener("click", () => this.onToggleCycle?.());
    const rainBtn = document.createElement("button");
    rainBtn.type = "button";
    rainBtn.className = `toggle-btn${rain ? " on" : ""}`;
    rainBtn.textContent = rain ? "Rain" : "Dry";
    rainBtn.addEventListener("click", () => this.onToggleRain?.());
    const wrap = document.createElement("span");
    wrap.className = "btn-row";
    wrap.append(skyRow.lastElementChild!, cycleBtn, rainBtn);
    skyRow.append(wrap);

    // Settings row: Graphics, Sound, and Touch Steering mode (when on mobile)
    addToggle("Settings", `Gfx: ${gfxLabel}`, false, () => this.onToggleGfx?.());
    const setRow = items[items.length - 1];
    const sndBtn = document.createElement("button");
    sndBtn.type = "button";
    sndBtn.className = `toggle-btn${!soundMuted ? " on" : ""}`;
    sndBtn.textContent = soundMuted ? "Sound off" : "Sound on";
    sndBtn.addEventListener("click", () => this.onToggleSound?.());
    const setWrap = document.createElement("span");
    setWrap.className = "btn-row";
    setWrap.append(setRow.lastElementChild!, sndBtn);
    if (touchSteerMode) {
      const steerBtn = document.createElement("button");
      steerBtn.type = "button";
      steerBtn.className = "toggle-btn on";
      steerBtn.textContent = touchSteerMode === "slider" ? "Steer: Slider" : "Steer: Buttons";
      steerBtn.addEventListener("click", () => this.onToggleSteer?.());
      setWrap.append(steerBtn);
    }
    setRow.append(setWrap);

    $("record").replaceChildren(...items);
  }

  /** The car list beside the map: what you have, and which districts to search. */
  garage(owned: readonly CarSpec[], driving: CarSpec, hints?: readonly { district: District; count: number }[]): void {
    $("owned").replaceChildren(
      ...owned.map((car) => {
        const row = document.createElement("li");
        row.className = `car-pick${car === driving ? " active" : ""}`;
        const name = document.createElement("b");
        name.textContent = car.name;
        row.append(name, car === driving ? "You're in it" : car.blurb);
        if (car !== driving) {
          row.addEventListener("click", () => this.onSelectCar?.(car));
        }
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

const SVG_NS = "http://www.w3.org/2000/svg";

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const rad = (d: number) => ((d - 90) * Math.PI) / 180;
  const x0 = cx + r * Math.cos(rad(startDeg));
  const y0 = cy + r * Math.sin(rad(startDeg));
  const x1 = cx + r * Math.cos(rad(endDeg));
  const y1 = cy + r * Math.sin(rad(endDeg));
  const large = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function initSpeedometerDial(): number {
  const d = describeArc(90, 90, 68, -120, 120);
  const track = document.getElementById("speed-track") as unknown as SVGPathElement;
  const arc = document.getElementById("speed-arc") as unknown as SVGPathElement;
  track.setAttribute("d", d);
  arc.setAttribute("d", d);
  const len = (240 / 360) * 2 * Math.PI * 68;
  arc.style.strokeDasharray = String(len);
  arc.style.strokeDashoffset = String(len);

  const ticks = document.getElementById("speedo-ticks")!;
  const frag = document.createDocumentFragment();
  for (let kmh = 0; kmh <= 220; kmh += 10) {
    const major = kmh % 20 === 0;
    const deg = -120 + (kmh / 220) * 240;
    const rad = ((deg - 90) * Math.PI) / 180;
    const rOuter = 61;
    const rInner = major ? 53 : 56.5;
    const line = document.createElementNS(SVG_NS, "line");
    line.setAttribute("x1", (90 + rInner * Math.cos(rad)).toFixed(1));
    line.setAttribute("y1", (90 + rInner * Math.sin(rad)).toFixed(1));
    line.setAttribute("x2", (90 + rOuter * Math.cos(rad)).toFixed(1));
    line.setAttribute("y2", (90 + rOuter * Math.sin(rad)).toFixed(1));
    line.setAttribute("stroke", kmh >= 180 ? "rgba(255,92,108,0.85)" : major ? "rgba(235,243,250,0.72)" : "rgba(235,243,250,0.28)");
    line.setAttribute("stroke-width", major ? "2" : "1.2");
    line.setAttribute("stroke-linecap", "round");
    frag.append(line);

    if (kmh % 40 === 0) {
      const rTxt = 43.5;
      const lbl = document.createElementNS(SVG_NS, "text");
      lbl.setAttribute("x", (90 + rTxt * Math.cos(rad)).toFixed(1));
      lbl.setAttribute("y", (90 + rTxt * Math.sin(rad) + 3.2).toFixed(1));
      lbl.setAttribute("text-anchor", "middle");
      lbl.setAttribute("fill", kmh >= 160 ? "#ff8b94" : "#9db0bf");
      lbl.setAttribute("font-size", "9.5");
      lbl.setAttribute("font-weight", "700");
      lbl.textContent = String(kmh);
      frag.append(lbl);
    }
  }
  ticks.replaceChildren(frag);
  return len;
}

function initRpmDial(): number {
  const d = describeArc(90, 90, 79, -120, 120);
  const track = document.getElementById("rpm-track") as unknown as SVGPathElement;
  const arc = document.getElementById("rpm-arc") as unknown as SVGPathElement;
  track.setAttribute("d", d);
  arc.setAttribute("d", d);
  const len = (240 / 360) * 2 * Math.PI * 79;
  arc.style.strokeDasharray = String(len);
  arc.style.strokeDashoffset = String(len);
  return len;
}
