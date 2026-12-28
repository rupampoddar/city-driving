/**
 * Keyboard + gamepad. Analog steering matters enormously for judging car feel,
 * so a connected gamepad always wins over the keyboard when its sticks are live.
 */

export interface InputState {
  steer: number; // -1 left .. +1 right
  throttle: number; // 0..1
  brake: number; // 0..1
  handbrake: number; // 0..1
  analog: boolean; // true when the gamepad drove this frame
}

const AXIS_DEADZONE = 0.09;

export class Input {
  readonly state: InputState = { steer: 0, throttle: 0, brake: 0, handbrake: 0, analog: false };

  private readonly keys = new Set<string>();
  private readonly onceHandlers = new Map<string, () => void>();
  private touch: InputState | null = null;
  /** While true, `sample()` returns zeros. Used by the menu so a held key
   *  that started the countdown does not lurch the car the moment it begins. */
  private muted = false;

  constructor() {
    addEventListener("keydown", (e) => {
      if (e.repeat) return;
      const code = e.code;
      this.keys.add(code);
      const handler = this.onceHandlers.get(code);
      if (handler) handler();
      // Space and the arrows scroll the page otherwise.
      if (code === "Space" || code.startsWith("Arrow")) e.preventDefault();
    });
    addEventListener("keyup", (e) => this.keys.delete(e.code));
    // Losing focus mid-corner should not leave the throttle pinned.
    addEventListener("blur", () => this.keys.clear());
  }

  /** Sets the mute and clears any held keys so the next sample is clean. */
  setMuted(value: boolean): void {
    this.muted = value;
    if (value) this.keys.clear();
  }

  isMuted(): boolean {
    return this.muted;
  }

  /** Registers a one-shot action for a key press (not held). */
  onPress(code: string, handler: () => void): void {
    this.onceHandlers.set(code, handler);
  }

  /** Fires a registered one-shot action programmatically (used by touch buttons). */
  trigger(code: string): void {
    this.onceHandlers.get(code)?.();
  }

  /** Binds live touch driving state sampled alongside keyboard and gamepad. */
  setTouchSource(source: InputState | null): void {
    this.touch = source;
  }

  isDown(code: string): boolean {
    return this.keys.has(code);
  }

  sample(): InputState {
    const s = this.state;
    if (this.muted) {
      s.steer = 0;
      s.throttle = 0;
      s.brake = 0;
      s.handbrake = 0;
      s.analog = false;
      return s;
    }
    // While a slider in the tuning panel is focused, arrow keys belong to the
    // slider, not the car — return zeros rather than fighting the browser.
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA")) {
      s.steer = 0;
      s.throttle = 0;
      s.brake = 0;
      s.handbrake = 0;
      s.analog = false;
      return s;
    }
    const held = (...codes: string[]) => (codes.some((c) => this.keys.has(c)) ? 1 : 0);

    s.steer = held("KeyD", "ArrowRight") - held("KeyA", "ArrowLeft");
    s.throttle = held("KeyW", "ArrowUp");
    s.brake = held("KeyS", "ArrowDown");
    s.handbrake = held("Space");
    s.analog = false;

    const t = this.touch;
    if (t && (t.steer !== 0 || t.throttle > 0 || t.brake > 0 || t.handbrake > 0)) {
      if (t.steer !== 0) {
        s.steer = t.steer;
        s.analog = t.analog;
      }
      s.throttle = Math.max(s.throttle, t.throttle);
      s.brake = Math.max(s.brake, t.brake);
      s.handbrake = Math.max(s.handbrake, t.handbrake);
    }

    const pad = this.firstPad();
    if (pad) {
      const stick = deadzone(pad.axes[0] ?? 0);
      const rt = triggerValue(pad, 7);
      const lt = triggerValue(pad, 6);
      const a = pad.buttons[0]?.pressed ? 1 : 0;
      if (stick !== 0 || rt > 0 || lt > 0 || a) {
        s.analog = true;
        s.steer = stick;
        s.throttle = rt;
        s.brake = lt;
        s.handbrake = Math.max(s.handbrake, a);
      }
    }

    return s;
  }

  private firstPad(): Gamepad | null {
    if (!navigator.getGamepads) return null;
    for (const pad of navigator.getGamepads()) {
      if (pad?.connected) return pad;
    }
    return null;
  }
}

function deadzone(v: number): number {
  if (Math.abs(v) < AXIS_DEADZONE) return 0;
  // Rescale so the axis still reaches 1.0 past the deadzone.
  return Math.sign(v) * ((Math.abs(v) - AXIS_DEADZONE) / (1 - AXIS_DEADZONE));
}

function triggerValue(pad: Gamepad, index: number): number {
  const button = pad.buttons[index];
  if (!button) return 0;
  const v = button.value ?? (button.pressed ? 1 : 0);
  return v < 0.03 ? 0 : v;
}
