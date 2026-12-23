import type { InputState } from "../input";
import type { Vehicle } from "../vehicle";

/**
 * A scripted driver for checking the city from the console: does a route work,
 * how long does it take, where does the car get stuck. Development builds only.
 */

interface Host {
  vehicle: Vehicle;
  drive(control: (i: number) => Partial<InputState>, steps: number): void;
  putCar(x: number, z: number, yaw: number): void;
}

export interface AutoOptions {
  maxSteps?: number;
  topSpeed?: number;
  cornerSpeed?: number;
  radius?: number;
}

export function makeAutopilot(host: Host) {
  const { vehicle } = host;
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  const yaw = () => {
    const q = vehicle.quaternion;
    return Math.atan2(-2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
  };

  return (points: readonly { x: number; z: number }[], options: AutoOptions = {}) => {
    const { maxSteps = 6000, topSpeed = 45, cornerSpeed = 14, radius = 12 } = options;
    let index = 0;
    let steps = 0;
    let still = 0;
    const stuck: number[][] = [];

    while (index < points.length && steps < maxSteps) {
      const p = vehicle.position;
      const t = points[index];
      const distance = Math.hypot(t.x - p.x, t.z - p.z);
      const bearing = Math.atan2(t.x - p.x, -(t.z - p.z));
      const error = wrap(bearing - yaw());
      let want = topSpeed;
      const after = points[index + 1];
      if (after) {
        const turn = Math.abs(wrap(Math.atan2(after.x - t.x, -(after.z - t.z)) - bearing));
        const through = turn > 0.5 ? cornerSpeed : turn > 0.2 ? cornerSpeed * 1.8 : topSpeed;
        want = Math.min(want, Math.sqrt(through ** 2 + 18 * Math.max(0, distance - radius)));
      }
      if (Math.abs(error) > 0.6) want = Math.min(want, 10);
      const speed = vehicle.telemetry.speed;
      host.drive(
        () => ({
          steer: Math.max(-1, Math.min(1, error * 2.2)),
          throttle: speed < want ? 1 : 0,
          brake: speed > want + 2 ? 1 : 0,
        }),
        1,
      );
      steps++;
      still = vehicle.telemetry.speed < 1 ? still + 1 : 0;
      if (still > 90) {
        still = 0;
        stuck.push([Math.round(p.x), Math.round(p.z)]);
        host.putCar(p.x, p.z, yaw() + 1.2);
      }
      if (Math.hypot(t.x - vehicle.position.x, t.z - vehicle.position.z) < radius) index++;
    }
    return { reached: `${index}/${points.length}`, seconds: +(steps / 60).toFixed(1), stuck };
  };
}
