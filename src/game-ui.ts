import { districtName } from "./city/plan";
import { SHOWROOM_CARS, type CarSpec } from "./cars";
import type { District } from "./city/layout";
import type { HiddenCars } from "./hidden-cars";
import { formatTime, medalFor, type RaceDef, type Races } from "./races";
import type { PoliceStatus } from "./police";
import type { TaxiStatus } from "./taxi";
import type { MoneyEvent } from "./wallet";
import type { GameMode } from "./rules";
import { ordinal, type RaceStanding } from "./rivals";
import type { DiscoverySummary } from "./surprises";
import { GARAGE_PRICE, type DealershipSpot } from "./showroom";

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
  private readonly shopGrid = $("shop-grid");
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
  onBuyGarage?: () => void;
  onBuyCar?: (car: CarSpec) => void;
  onCloseShop?: () => void;
  private promptId = "";
  private toastTimer = 0;
  private countTimer = 0;

  constructor() {
    $("shop-close").addEventListener("click", () => this.onCloseShop?.());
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

  /** Compact top-center taxi or bus duty bar (hidden when off duty or in a race/chase). */
  taxi(status: TaxiStatus | null): void {
    const active = status !== null;
    this.taxiBar.hidden = !active;
    if (!active) return;
    this.dismissIntro();
    const isBus = status.mode === "bus";
    const driving = !isBus && status.phase === "driving";
    this.taxiBar.classList.toggle("driving", driving);
    this.taxiBar.classList.toggle("bus", isBus);
    const arrowPath = this.taxiArrow.querySelector("path");
    if (arrowPath) {
      arrowPath.setAttribute("fill", isBus ? "#38bdf8" : driving ? "#2cd689" : "#ffd43b");
    }
    const touch = document.body.classList.contains("touch-mode");
    if (isBus) {
      text(this.taxiTag, `BUS LINE 1 · ${status.stopIndex ?? 1}/${status.stopTotal ?? 6}`);
      text(this.taxiDest, status.targetName);
      text(
        this.taxiSub,
        `${status.targetDistrict} · ${touch ? "Slow at blue stop" : "Stop at blue bay or honk H"}`,
      );
      text(this.taxiDist, `${Math.max(10, Math.round(status.distance / 10) * 10)} m`);
      text(
        this.taxiFare,
        `${status.passengers ?? 0} onboard · $50/stop${touch ? "" : " · J off"}`,
      );
    } else {
      text(this.taxiTag, driving ? "DROP-OFF" : "TAXI PICKUP");
      text(this.taxiDest, status.targetName);
      text(
        this.taxiSub,
        driving
          ? `${status.targetDistrict} · Slow down in green ring`
          : `${status.targetDistrict} · ${touch ? "Pull up beside them" : "Pull up or honk H"}`,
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
    }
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
    isBus = false,
    busStops = 0,
    garageOwned = false,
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
      foot.append(priceEl, btn);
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
  ): void {
    text(this.shopTitle, garageOwned ? "My Private Garage" : "Central Private Garage — For Sale");
    text(
      this.shopSub,
      garageOwned
        ? `4-bay collector garage on Central Ave · ${ownedCars.length} ${ownedCars.length === 1 ? "car" : "cars"} in your collection`
        : "Buy this 4-bay collector garage to unlock showroom car purchases and park your collection.",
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
    } else {
      this.shopBanner.hidden = true;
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
