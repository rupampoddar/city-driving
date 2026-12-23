import type { InputState } from "../input";
import type { Vehicle } from "../vehicle";

/**
 * Handling numbers for keyboard driving: full-on, full-off keys, the way most
 * people play. Run `__game.handling()` before and after touching the tuning.
 */

interface Host {
  vehicle: Vehicle;
  drive(control: Partial<InputState>, steps: number): void;
  putCar(x: number, z: number, yaw: number): void;
}

const DEG = 180 / Math.PI;

export function makeHandlingProbe(host: Host) {
  const { vehicle } = host;
  const keys = (control: Partial<InputState>, steps = 1) => host.drive({ analog: false, ...control }, steps);
  const kmh = () => vehicle.telemetry.speed * 3.6;
  const yawRate = () => -vehicle.body.angvel().y * DEG;
  // The west ring road: a kilometre, straight and wide.
  const line = () => host.putCar(-520, 500, 0);

  const reach = (speed: number) => {
    line();
    for (let i = 0; i < 1500 && kmh() < speed; i++) keys({ throttle: 1 });
  };

  const launch = () => {
    line();
    const times: Record<string, number> = {};
    let steps = 0;
    for (; steps < 60 * 22 && vehicle.position.z > -480; steps++) {
      keys({ throttle: 1 });
      for (const mark of [50, 100, 130]) if (!times[mark] && kmh() >= mark) times[mark] = +(steps / 60).toFixed(1);
    }
    return { secondsTo: times, topKmh: Math.round(kmh()) };
  };

  /** Tap a direction for 0.25 s, let go, and watch what the car does by itself. */
  const tap = (speed: number) => {
    reach(speed);
    let peak = 0;
    let slip = 0;
    let swings = 0;
    let sign = 0;
    for (let i = 0; i < 120; i++) {
      keys({ throttle: 0.5, steer: i < 15 ? 1 : 0 });
      const rate = yawRate();
      peak = Math.max(peak, Math.abs(rate));
      slip = Math.max(slip, Math.abs(vehicle.telemetry.sideslip) * DEG);
      if (i > 15 && Math.abs(rate) > 3 && Math.sign(rate) !== sign) {
        if (sign !== 0) swings++;
        sign = Math.sign(rate);
      }
    }
    return { peakYaw: Math.round(peak), slip: +slip.toFixed(1), swings, yawAfter2s: +yawRate().toFixed(1) };
  };

  /** Hold a direction for 1.2 s. More than about 12 degrees of slip feels like losing it. */
  const hold = (speed: number, handbrake = 0) => {
    reach(speed);
    let slip = 0;
    let g = 0;
    for (let i = 0; i < 72; i++) {
      keys({ throttle: handbrake ? 0 : 0.5, steer: 1, handbrake });
      slip = Math.max(slip, Math.abs(vehicle.telemetry.sideslip) * DEG);
      g = Math.max(g, Math.abs(vehicle.telemetry.gLat));
    }
    return { slip: +slip.toFixed(1), g: +g.toFixed(2), yaw: Math.round(yawRate()) };
  };

  const stop = (speed: number) => {
    reach(speed);
    const z = vehicle.position.z;
    for (let i = 0; i < 600 && kmh() > 3; i++) keys({ brake: 1 });
    return Math.round(Math.abs(vehicle.position.z - z));
  };

  return () => ({
    launch: launch(),
    tap: { 50: tap(50), 90: tap(90), 130: tap(130) },
    hold: { 50: hold(50), 90: hold(90), 130: hold(130) },
    handbrake60: hold(60, 1),
    stopFrom100: stop(100),
  });
}
