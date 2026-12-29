/**
 * Player cash balance and clean-driving streak rewards.
 *
 * Starts with a friendly $500 bankroll, pays out for races, dashes, speed traps,
 * jumps, discoveries and clean driving, and deducts traffic fines and modest
 * repair fees — clamping at $0 so free driving is never punishing or blocked.
 */

const STORAGE_KEY = "city-driving.cash.v1";
const STARTING_CASH = 500;
const CLEAN_DRIVE_SECONDS = 60;
const CLEAN_DRIVE_MIN_SPEED = 7; // m/s (~25 km/h)
const CLEAN_DRIVE_BONUS = 100;

export interface MoneyEvent {
  readonly delta: number;
  readonly label: string;
  readonly balance: number;
  readonly kind: "earn" | "fine" | "repair" | "purchase";
}

export class Wallet {
  balance: number;
  sessionEarned = 0;
  sessionSpent = 0;
  cleanSeconds = 0;

  onChange?: (event: MoneyEvent) => void;

  constructor() {
    const saved = readStorage(STORAGE_KEY);
    const parsed = saved !== null ? Number(saved) : NaN;
    this.balance = Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : STARTING_CASH;
  }

  earn(amount: number, label: string): MoneyEvent {
    const gain = Math.max(0, Math.round(amount));
    this.balance += gain;
    this.sessionEarned += gain;
    writeStorage(STORAGE_KEY, String(this.balance));
    const event: MoneyEvent = { delta: gain, label, balance: this.balance, kind: "earn" };
    if (gain > 0) this.onChange?.(event);
    return event;
  }

  /** Deducts up to `amount`, clamping balance at $0 so you never go into debt. */
  spend(amount: number, label: string, kind: "fine" | "repair" | "purchase"): { paid: number; full: boolean; event: MoneyEvent } {
    const want = Math.max(0, Math.round(amount));
    const paid = Math.min(this.balance, want);
    this.balance -= paid;
    this.sessionSpent += paid;
    writeStorage(STORAGE_KEY, String(this.balance));
    const event: MoneyEvent = { delta: -want, label, balance: this.balance, kind };
    this.onChange?.(event);
    return { paid, full: paid >= want, event };
  }

  /** Rewards 60 s of smooth free-roam driving with zero fines and zero crashes. */
  stepCleanDrive(dt: number, roaming: boolean, speed: number, wheelsOnGround: number): void {
    if (!roaming) return;
    if (speed >= CLEAN_DRIVE_MIN_SPEED && wheelsOnGround > 0) {
      this.cleanSeconds += dt;
      if (this.cleanSeconds >= CLEAN_DRIVE_SECONDS) {
        this.cleanSeconds -= CLEAN_DRIVE_SECONDS;
        this.earn(CLEAN_DRIVE_BONUS, "Clean driving");
      }
    }
  }

  breakCleanStreak(): void {
    this.cleanSeconds = 0;
  }

  set(amount: number): void {
    this.balance = Math.max(0, Math.round(amount));
    writeStorage(STORAGE_KEY, String(this.balance));
  }

  resetSession(balance = STARTING_CASH): void {
    this.balance = Math.max(0, Math.round(balance));
    this.sessionEarned = 0;
    this.sessionSpent = 0;
    this.cleanSeconds = 0;
    writeStorage(STORAGE_KEY, String(this.balance));
  }
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage errors in restricted environments.
  }
}
