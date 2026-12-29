import { districtName } from "./city/plan";
import { SHOWROOM_CARS, type CarSpec } from "./cars";
import type { District } from "./city/layout";
import type { HiddenCars } from "./hidden-cars";
import { formatTime, medalFor, medalsFor, type RaceDef, type Races } from "./races";
import type { PoliceStatus } from "./police";
import type { TaxiStatus } from "./taxi";
import type { CourierStatus } from "./courier";
import type { StuntHudState } from "./stunts";
import type { RivalDifficulty } from "./rivals";
import type { MoneyEvent } from "./wallet";
import type { GameMode } from "./rules";
import { ordinal, type RaceStanding } from "./rivals";
import type { DiscoverySummary } from "./surprises";
import { GARAGE_PRICE, type DealershipSpot } from "./showroom";
import {
  MAX_UPGRADE_STAGE,
  PAINT_OPTIONS,
  UPGRADE_META,
  type CarUpgrades,
  type UpgradeKind,
} from "./upgrades";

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
  private readonly speedArc = document.getElementById("speed-arc") as unknown as SVGPathElement;
  private dialMaxKmh = 200;
  private readonly street = $("street");
  private readonly district = $("district");
  private readonly headingBadge = $("heading-badge");
  private readonly clockDot = $("clock-dot");
  private readonly clockTime = $("clock-time");
  private readonly clockPhase = $("clock-phase");
  private readonly clockDate = $("clock-date");
  private lastKmh = -1;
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
  private readonly modeDot = $("mode-dot");
  private readonly modeName = $("mode-name");
  private readonly condSep = $("cond-sep");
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
  private readonly shopModal = $("shop-modal");
  private readonly shopTitle = $("shop-title");
  private readonly shopSub = $("shop-sub");
  private readonly shopCash = $("shop-cash");
  private readonly shopBanner = $("shop-banner");
  private readonly shopCustom = $("shop-custom");
  private readonly shopGrid = $("shop-grid");
  private readonly testDriveBar = $("test-drive-bar");
  private readonly testDriveCar = $("test-drive-car");
  private readonly testDriveTime = $("test-drive-time");
  private readonly stuntPill = $("stunt-pill");
  private readonly stuntLabel = $("stunt-label");
  private readonly stuntMult = $("stunt-mult");
  private readonly stuntPay = $("stunt-pay");
  private readonly stuntFill = $("stunt-fill");
  private readonly raceSplitEl = $("race-split");
  onToggleMode?: () => void;
  onToggleTaxi?: () => void;
  onToggleCourier?: () => void;
  onCycleDifficulty?: () => void;
  onOpenPhoto?: () => void;
  onTogglePolice?: () => void;
  onToggleNight?: () => void;
  onToggleCycle?: () => void;
  onToggleRain?: () => void;
  onToggleGfx?: () => void;
  onToggleSound?: () => void;
  onToggleSteer?: () => void;
  onSelectCar?: (car: CarSpec) => void;
  onBuyGarage?: () => void;
  onBuyCar?: (car: CarSpec) => void;
  onTestDrive?: (car: CarSpec) => void;
  onEndTestDrive?: () => void;
  onPaintCar?: (hex: number | null, price: number) => void;
  onUpgradeCar?: (kind: UpgradeKind) => void;
  onCloseShop?: () => void;
  private promptId = "";
  private toastTimer = 0;
  private countTimer = 0;
  private splitTimer = 0;

  constructor() {
    $("shop-close").addEventListener("click", () => this.onCloseShop?.());
    $("test-drive-end").addEventListener("click", () => this.onEndTestDrive?.());
    this.shopModal.addEventListener("click", (e) => {
      if (e.target === this.shopModal) this.onCloseShop?.();
    });
  }

  get mapOpen(): boolean {
    return !this.mapPanel.hidden;
  }

  get shopOpen(): boolean {
    return !this.shopModal.hidden;
  }

  closeShop(): void {
    this.shopModal.hidden = true;
  }

  setCarDialMax(kmh: number): void {
    this.dialMaxKmh = Math.max(180, kmh);
    this.lastKmh = -1;
  }

  toggleMap(open = !this.mapOpen): void {
    this.mapPanel.hidden = !open;
  }

  dismissIntro(): void {
    this.intro.classList.add("gone");
  }

  drive(speed: number): void {
    const kmh = Math.round(speed * 3.6);
    if (kmh === this.lastKmh) return;
    this.lastKmh = kmh;
    text(this.speed, String(kmh));
    const full = Math.min(100, (kmh / this.dialMaxKmh) * 100);
    this.speedArc.style.strokeDasharray = `${full.toFixed(1)} 200`;
    // Rounded ends would leave a dot behind when standing still.
    this.speedArc.style.opacity = full < 0.5 ? "0" : "1";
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
    dealershipNearby: DealershipSpot | null = null,
    garageOwned = false,
    cash = 0,
  ): void {
    const { phase, current } = races;
    if (phase === "roam" && !races.nearby && cars.nearby) this.offerCar(cars.nearby, cars);
    else if (phase === "roam" && !races.nearby && !cars.nearby && dealershipNearby) {
      this.offerDealership(dealershipNearby, garageOwned, cash);
    } else if (phase === "roam" && !races.nearby && !cars.nearby && dashOffer) this.offerDash();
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
    const medals = medalsFor(current, races.car);
    const medal = medalFor(current, races.seconds, races.car);
    text(
      this.raceAim,
      medal ? `${MEDAL_NAMES[medal]} until ${formatTime(medals[medal === "gold" ? 0 : medal === "silver" ? 1 : 2])}` : "Keep going",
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
    const m = medalsFor(r.race, races.car);
    text(medal, r.medal ? `${MEDAL_NAMES[r.medal]} medal` : `Bronze is ${formatTime(m[2])}`);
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
    this.raceSplitEl.hidden = true;
  }

  raceSplit(deltaSeconds: number): void {
    clearTimeout(this.splitTimer);
    const ahead = deltaSeconds <= 0;
    const sign = ahead ? "-" : "+";
    text(this.raceSplitEl, `PB split ${sign}${Math.abs(deltaSeconds).toFixed(2)} s`);
    this.raceSplitEl.classList.toggle("ahead", ahead);
    this.raceSplitEl.classList.toggle("behind", !ahead);
    this.raceSplitEl.hidden = false;
    this.splitTimer = window.setTimeout(() => {
      this.raceSplitEl.hidden = true;
    }, 2200);
  }

  testDrive(carName: string | null, remainingSeconds = 0): void {
    this.testDriveBar.hidden = !carName;
    if (!carName) return;
    this.dismissIntro();
    text(this.testDriveCar, carName);
    const secs = Math.max(0, Math.ceil(remainingSeconds));
    text(this.testDriveTime, `0:${String(secs).padStart(2, "0")}`);
  }

  stunt(state: StuntHudState | null): void {
    this.stuntPill.hidden = !state;
    if (!state) return;
    text(this.stuntLabel, state.label);
    text(this.stuntMult, `×${state.multiplier}`);
    text(this.stuntPay, `+$${state.payout}`);
    this.stuntFill.style.width = `${Math.round(state.timeLeft * 100)}%`;
  }

  toast(title: string, detail = ""): void {
    clearTimeout(this.toastTimer);
    text($("toast-title"), title);
    text($("toast-detail"), detail);
    this.toastEl.classList.add("show");
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove("show"), 2600);
  }

  /** Top right: the mode, the car's condition (only matters in City Rules) and your cash. */
  status(condition: number, cash: number, mode: GameMode = "chill"): void {
    const chill = mode === "chill";
    text(this.modeName, chill ? "Chill" : "City Rules");
    this.modeDot.classList.toggle("rules", !chill);
    this.condValue.hidden = chill;
    this.condSep.hidden = chill;
    const c = Math.max(0, Math.min(100, Math.round(condition)));
    text(this.condValue, `Car ${c}%`);
    this.condValue.classList.toggle("worn", c <= 55 && c > 30);
    this.condValue.classList.toggle("bad", c <= 30);
    text(this.cashValue, `$${Math.max(0, Math.round(cash)).toLocaleString("en-US")}`);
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

  /** Compact top-center taxi, bus or courier duty bar (hidden when idle or in a race/chase). */
  taxi(status: TaxiStatus | null, courier: CourierStatus | null = null): void {
    const active = status !== null || courier !== null;
    this.taxiBar.hidden = !active;
    if (!active) return;
    this.dismissIntro();
    const arrowPath = this.taxiArrow.querySelector("path");
    const touch = document.body.classList.contains("touch-mode");

    if (courier && !status) {
      this.taxiBar.classList.remove("driving", "bus");
      this.taxiBar.classList.add("courier");
      if (arrowPath) arrowPath.setAttribute("fill", "#ff8c3a");
      text(this.taxiTag, courier.crossPlace ? "HIGHWAY COURIER" : "COURIER");
      text(this.taxiDest, courier.destName);
      text(this.taxiSub, courier.viaHint);
      text(this.taxiDist, `${Math.max(10, Math.round(courier.distance / 10) * 10)} m`);
      text(this.taxiFare, `$${courier.payout} + $${courier.smoothBonus} smooth${touch ? "" : " · B cancel"}`);
      this.taxiArrow.style.transform = `rotate(${courier.bearing}rad)`;
      return;
    }

    const s = status!;
    const isBus = s.mode === "bus";
    const driving = !isBus && s.phase === "driving";
    this.taxiBar.classList.toggle("driving", driving);
    this.taxiBar.classList.toggle("bus", isBus);
    this.taxiBar.classList.remove("courier");
    if (arrowPath) {
      arrowPath.setAttribute("fill", isBus ? "#38bdf8" : driving ? "#2cd689" : "#ffd43b");
    }
    if (isBus) {
      text(this.taxiTag, `BUS LINE 1 · ${s.stopIndex ?? 1}/${s.stopTotal ?? 6}`);
      text(this.taxiDest, s.targetName);
      text(
        this.taxiSub,
        `${s.targetDistrict} · ${touch ? "Slow at blue stop" : "Stop at blue bay or honk H"}`,
      );
      text(this.taxiDist, `${Math.max(10, Math.round(s.distance / 10) * 10)} m`);
      text(
        this.taxiFare,
        `${s.passengers ?? 0} onboard · $50/stop${touch ? "" : " · J off"}`,
      );
    } else {
      text(this.taxiTag, driving ? "DROP-OFF" : "TAXI PICKUP");
      text(this.taxiDest, s.targetName);
      text(
        this.taxiSub,
        driving
          ? `${s.targetDistrict} · Slow down in green ring`
          : `${s.targetDistrict} · ${touch ? "Pull up beside them" : "Pull up or honk H"}`,
      );
      text(this.taxiDist, `${Math.max(10, Math.round(s.distance / 10) * 10)} m`);
      text(
        this.taxiFare,
        driving
          ? `Fare $${s.estimatedFare} · Tip +$${s.tip}`
          : touch
            ? `Rides: ${s.completedRides}`
            : `Rides: ${s.completedRides} · J off`,
      );
    }
    this.taxiArrow.style.transform = `rotate(${s.bearing}rad)`;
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
    isBus = false,
    busStops = 0,
    garageOwned = false,
    courierActive = false,
    courierDone = 0,
    difficulty: RivalDifficulty = "normal",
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
    add(
      "Private Garage",
      garageOwned ? "Owned · Central Ave (store & swap cars)" : `For sale · $${GARAGE_PRICE} on Central Ave`,
    );
    addToggle(
      isBus ? "Bus driver" : "Taxi driver",
      isBus
        ? taxiOnDuty
          ? `On Line 1 · ${busStops} stops`
          : `Off duty · ${busStops} stops`
        : taxiOnDuty
          ? `On duty · ${taxiRides} rides`
          : `Off duty · ${taxiRides} rides`,
      taxiOnDuty,
      () => this.onToggleTaxi?.(),
    );
    addToggle(
      "Courier",
      courierActive ? `Active delivery · ${courierDone} done` : `Start delivery (B) · ${courierDone} done`,
      courierActive,
      () => this.onToggleCourier?.(),
    );
    addToggle(
      "Race rivals",
      difficulty[0].toUpperCase() + difficulty.slice(1),
      difficulty === "hard",
      () => this.onCycleDifficulty?.(),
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
    const photoBtn = document.createElement("button");
    photoBtn.type = "button";
    photoBtn.className = "toggle-btn";
    photoBtn.textContent = "Photo (F)";
    photoBtn.addEventListener("click", () => this.onOpenPhoto?.());
    setWrap.append(photoBtn);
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

  openShowroom(
    cash: number,
    garageOwned: boolean,
    ownedCars: readonly CarSpec[],
    driving: CarSpec,
  ): void {
    text(this.shopTitle, "Apex Motors Showroom");
    text(this.shopSub, "Sports cars, grand tourers, supercars and hypercars · Central Avenue");
    text(this.shopCash, `$${Math.round(cash).toLocaleString("en-US")}`);

    if (!garageOwned) {
      this.shopBanner.hidden = false;
      this.shopBanner.replaceChildren();
      const msg = document.createElement("span");
      msg.innerHTML = `<strong>Private Garage Required:</strong> Buy the Central Private Garage ($${GARAGE_PRICE}, one block south on Central Ave) before buying showroom cars.`;
      this.shopBanner.append(msg);
    } else {
      this.shopBanner.hidden = true;
    }

    this.shopCustom.hidden = true;
    const cards = SHOWROOM_CARS.map((car) => {
      const owned = ownedCars.includes(car);
      const isDriving = car === driving;
      const price = car.price ?? 0;
      const canAfford = cash >= price;

      const card = document.createElement("div");
      card.className = `shop-item${owned ? " owned" : ""}`;

      const top = document.createElement("div");
      top.className = "shop-item-top";
      const nameWrap = document.createElement("div");
      nameWrap.className = "shop-item-name";
      const sw = document.createElement("span");
      sw.className = "shop-swatch";
      sw.style.background = car.swatch ?? "#2ee6d2";
      nameWrap.append(sw, car.name);
      const cat = document.createElement("span");
      cat.className = "shop-cat";
      cat.textContent = car.category ?? "Sports";
      top.append(nameWrap, cat);

      const blurb = document.createElement("p");
      blurb.className = "shop-blurb";
      blurb.textContent = car.blurb;

      const stats = document.createElement("div");
      stats.className = "shop-stats";
      const st = car.stats ?? { speed: 70, accel: 70, handling: 70 };
      for (const [label, val] of [
        ["Top speed", st.speed],
        ["Accel", st.accel],
        ["Handling", st.handling],
      ] as const) {
        const row = document.createElement("div");
        row.className = "shop-stat";
        const lbl = document.createElement("span");
        lbl.textContent = label;
        const bar = document.createElement("div");
        bar.className = "shop-bar";
        const fill = document.createElement("span");
        fill.style.width = `${val}%`;
        bar.append(fill);
        row.append(lbl, bar);
        stats.append(row);
      }

      const foot = document.createElement("div");
      foot.className = "shop-item-foot";
      const priceEl = document.createElement("span");
      priceEl.className = "shop-price";
      priceEl.textContent = owned ? (isDriving ? "Driving now" : "Owned in Garage") : `$${price.toLocaleString("en-US")}`;

      const actions = document.createElement("div");
      actions.className = "shop-actions";

      if (!owned) {
        const testBtn = document.createElement("button");
        testBtn.type = "button";
        testBtn.className = "shop-btn ghost";
        testBtn.textContent = "Test 60s";
        testBtn.addEventListener("click", () => this.onTestDrive?.(car));
        actions.append(testBtn);
      }

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `shop-btn${isDriving ? " active-car" : ""}`;
      if (isDriving) {
        btn.textContent = "In driver's seat";
        btn.disabled = true;
      } else if (owned) {
        btn.textContent = "Drive out";
        btn.addEventListener("click", () => this.onSelectCar?.(car));
      } else if (!garageOwned) {
        btn.textContent = "Need Garage";
        btn.disabled = true;
      } else if (!canAfford) {
        btn.textContent = `Need $${(price - Math.floor(cash)).toLocaleString("en-US")} more`;
        btn.disabled = true;
      } else {
        btn.textContent = `Buy · $${price.toLocaleString("en-US")}`;
        btn.addEventListener("click", () => this.onBuyCar?.(car));
      }
      actions.append(btn);
      foot.append(priceEl, actions);
      card.append(top, blurb, stats, foot);
      return card;
    });

    this.shopGrid.replaceChildren(...cards);
    this.shopModal.hidden = false;
  }

  openGarage(
    cash: number,
    garageOwned: boolean,
    ownedCars: readonly CarSpec[],
    driving: CarSpec,
    upgrades?: CarUpgrades,
  ): void {
    text(this.shopTitle, garageOwned ? "My Private Garage" : "Central Private Garage — For Sale");
    text(
      this.shopSub,
      garageOwned
        ? `4-bay collector garage on Central Ave · ${ownedCars.length} ${ownedCars.length === 1 ? "car" : "cars"} in your collection`
        : "Buy this 4-bay collector garage to unlock showroom car purchases, custom paint and upgrades.",
    );
    text(this.shopCash, `$${Math.round(cash).toLocaleString("en-US")}`);

    if (!garageOwned) {
      this.shopBanner.hidden = false;
      this.shopBanner.replaceChildren();
      const msg = document.createElement("span");
      msg.innerHTML = `<strong>Property Price: $${GARAGE_PRICE}</strong> · Prerequisite for buying cars at Apex Motors Showroom.`;
      const buyBtn = document.createElement("button");
      buyBtn.type = "button";
      buyBtn.className = "shop-btn buy-garage";
      if (cash >= GARAGE_PRICE) {
        buyBtn.textContent = `Buy Garage · $${GARAGE_PRICE}`;
        buyBtn.addEventListener("click", () => this.onBuyGarage?.());
      } else {
        buyBtn.textContent = `Need $${GARAGE_PRICE - Math.floor(cash)} more`;
        buyBtn.disabled = true;
      }
      this.shopBanner.append(msg, buyBtn);
      this.shopCustom.hidden = true;
    } else {
      this.shopBanner.hidden = true;
      // Show Paint & Upgrade Workshop for the currently driven car!
      const u = upgrades ?? { paint: null, engine: 0, grip: 0, steering: 0 };
      this.shopCustom.hidden = false;
      this.shopCustom.replaceChildren();

      const head = document.createElement("div");
      head.id = "shop-custom-head";
      const h3 = document.createElement("h3");
      h3.textContent = `Workshop · ${driving.name}`;
      const sub = document.createElement("span");
      sub.textContent = "Respray ($150) & bolt-on performance stages";
      head.append(h3, sub);

      const paintRow = document.createElement("div");
      paintRow.className = "paint-row";
      for (const opt of PAINT_OPTIONS) {
        const chip = document.createElement("button");
        chip.type = "button";
        const active = u.paint === opt.hex;
        chip.className = `paint-chip${active ? " active" : ""}`;
        chip.style.background = opt.css;
        chip.title = opt.price > 0 ? `${opt.name} ($${opt.price})` : `${opt.name} (Free)`;
        chip.disabled = active || (opt.price > 0 && cash < opt.price);
        chip.addEventListener("click", () => this.onPaintCar?.(opt.hex, opt.price));
        paintRow.append(chip);
      }

      const upgGrid = document.createElement("div");
      upgGrid.className = "upg-grid";
      for (const kind of ["engine", "grip", "steering"] as const) {
        const meta = UPGRADE_META[kind];
        const stage = u[kind];
        const nextPrice = stage < MAX_UPGRADE_STAGE ? meta.prices[stage] : null;
        const card = document.createElement("div");
        card.className = "upg-card";
        const top = document.createElement("div");
        top.className = "upg-top";
        const lbl = document.createElement("span");
        lbl.textContent = meta.label;
        const pips = document.createElement("div");
        pips.className = "upg-pips";
        for (let k = 0; k < MAX_UPGRADE_STAGE; k++) {
          const pip = document.createElement("span");
          pip.className = `upg-pip${k < stage ? " on" : ""}`;
          pips.append(pip);
        }
        top.append(lbl, pips);
        const desc = document.createElement("div");
        desc.className = "upg-desc";
        desc.textContent = meta.detail;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `shop-btn${nextPrice === null ? " active-car" : ""}`;
        if (nextPrice === null) {
          btn.textContent = "Maxed (3/3)";
          btn.disabled = true;
        } else if (cash < nextPrice) {
          btn.textContent = `Stage ${stage + 1} · $${nextPrice}`;
          btn.disabled = true;
        } else {
          btn.textContent = `Install Stage ${stage + 1} · $${nextPrice}`;
          btn.addEventListener("click", () => this.onUpgradeCar?.(kind));
        }
        card.append(top, desc, btn);
        upgGrid.append(card);
      }

      this.shopCustom.append(head, paintRow, upgGrid);
    }

    const cards = ownedCars.map((car) => {
      const isDriving = car === driving;
      const card = document.createElement("div");
      card.className = `shop-item${isDriving ? " owned" : ""}`;

      const top = document.createElement("div");
      top.className = "shop-item-top";
      const nameWrap = document.createElement("div");
      nameWrap.className = "shop-item-name";
      const sw = document.createElement("span");
      sw.className = "shop-swatch";
      sw.style.background = car.swatch ?? "#6889a8";
      nameWrap.append(sw, car.name);
      const cat = document.createElement("span");
      cat.className = "shop-cat";
      cat.textContent = car.category ?? (car.price ? "Showroom" : "City");
      top.append(nameWrap, cat);

      const blurb = document.createElement("p");
      blurb.className = "shop-blurb";
      blurb.textContent = car.blurb;

      const foot = document.createElement("div");
      foot.className = "shop-item-foot";
      const statusEl = document.createElement("span");
      statusEl.className = "shop-price";
      statusEl.textContent = isDriving ? "Active car" : "Stored in bay";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `shop-btn${isDriving ? " active-car" : ""}`;
      if (isDriving) {
        btn.textContent = "Driving now";
        btn.disabled = true;
      } else {
        btn.textContent = "Drive out";
        btn.addEventListener("click", () => this.onSelectCar?.(car));
      }
      foot.append(statusEl, btn);
      card.append(top, blurb, foot);
      return card;
    });

    this.shopGrid.replaceChildren(...cards);
    this.shopModal.hidden = false;
  }

  private offerDealership(spot: DealershipSpot, garageOwned: boolean, cash: number): void {
    const id = `dealership:${spot}:${garageOwned ? 1 : 0}:${cash >= GARAGE_PRICE ? 1 : 0}`;
    if (id === this.promptId) return;
    this.promptId = id;
    this.prompt.hidden = false;
    this.dismissIntro();
    this.prompt.classList.add("car");
    text($("prompt-key"), "E");
    if (spot === "showroom") {
      text($("prompt-name"), "Apex Motors Showroom");
      text(
        $("prompt-blurb"),
        garageOwned
          ? "Browse and buy sports cars, supercars and hypercars."
          : `Browse the lineup. Buy the Private Garage ($${GARAGE_PRICE}) first to purchase cars.`,
      );
      text($("prompt-action"), "Open Showroom");
      text($("prompt-best"), `${SHOWROOM_CARS.length} models on display`);
    } else {
      text($("prompt-name"), garageOwned ? "My Private Garage" : "Central Private Garage");
      text(
        $("prompt-blurb"),
        garageOwned
          ? "Swap between your cars and view your showroom collection."
          : "Buy your own 4-bay collector garage to store showroom cars.",
      );
      text($("prompt-action"), garageOwned ? "Open Garage" : `View / Buy ($${GARAGE_PRICE})`);
      text($("prompt-best"), garageOwned ? "Owned" : cash >= GARAGE_PRICE ? "Ready to buy" : `Need $${GARAGE_PRICE}`);
    }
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
    text($("prompt-best"), `Hidden car ${cars.foundCount + 1} of ${cars.total}`);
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
