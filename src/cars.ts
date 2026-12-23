import type { Tuning } from "./tuning";
import { DEFAULT_TUNING } from "./tuning";
import {
  buildBus,
  buildHatchback,
  buildMuscleCar,
  buildOffRoader,
  buildSofa,
  type CarModel,
} from "./car-models";

/**
 * Every car you can drive: its size, gearbox, handling, looks and voice.
 *
 * Body space has its origin at the chassis centre, -Z forward. The physics, the
 * drawn model, the camera and the traffic's idea of how big you are all read
 * from here, so a new car is one entry in this file plus a model.
 */

export type CarId = "hatchback" | "muscle" | "offroader" | "bus" | "sofa";

/** Dimensions and constants the physics needs. Metres, newtons, kilograms. */
export interface CarShape {
  wheelRadius: number;
  wheelWidth: number;
  halfWheelbase: number;
  halfTrack: number;
  /** Suspension mount height in body space. */
  attachY: number;
  /** How far a wheel hangs below rest when airborne. */
  maxDroop: number;
  /** Half-size of the box the car's inertia is worked out from. */
  half: readonly [number, number, number];
  /** Side profile of the collision shape, as [z, y] points. Both ends are raised
   *  so the car rides up ramps instead of digging into them. */
  profile: readonly (readonly [number, number])[];
  /** Half-width and half-length other road users keep clear of. */
  reach: readonly [number, number];
  /** Past this much travel the spring stiffens sharply, so landings load the
   *  tyres instead of slamming the floor into the road. */
  bumpStopAt: number;
  bumpStopRate: number;
  /** Load at which tyre grip is unscaled: a little over a corner's share of the weight. */
  refLoad: number;
  wheelInertia: number;
  gears: readonly number[];
  reverseRatio: number;
  finalDrive: number;
}

export interface CameraRig {
  distance: number;
  height: number;
  /** Height above the car's centre the chase camera looks at. */
  look: number;
  /** Driver's-eye camera, as body-space [y, z]. */
  hood: readonly [number, number];
}

export interface EngineVoice {
  cylinders: number;
  /** Below 1 is a big slow engine, above 1 a small busy one. */
  pitch: number;
  level: number;
  horn: number;
}

export interface CarSpec {
  id: CarId;
  name: string;
  /** What it is like to drive, in a few words, for the player. */
  blurb: string;
  shape: CarShape;
  tuning: Tuning;
  camera: CameraRig;
  voice: EngineVoice;
  /** Width and length of the soft shadow under it. */
  shadow: readonly [number, number];
  /** How high the chassis centre is put down above the road. */
  rideHeight: number;
  build: () => CarModel;
}

const GEARS = [3.42, 2.11, 1.48, 1.13, 0.89, 0.72] as const;

const HATCHBACK: CarSpec = {
  id: "hatchback",
  name: "Hatchback",
  blurb: "Calm, and good at everything",
  rideHeight: 0.75,
  shape: {
    wheelRadius: 0.34,
    wheelWidth: 0.24,
    halfWheelbase: 1.36,
    halfTrack: 0.79,
    attachY: 0.02,
    maxDroop: 0.18,
    // Slightly narrower than the track, so the wheels are the outermost thing on
    // the car and the collider roughly matches what the player sees.
    half: [0.8, 0.45, 2.08],
    profile: [
      [-2.08, -0.02], [-2.08, 0.2], [-1.2, 0.45], [1.6, 0.45],
      [2.08, 0.3], [2.08, -0.02], [1.25, -0.27], [-1.25, -0.27],
    ],
    reach: [0.9, 2.1],
    bumpStopAt: 0.24,
    bumpStopRate: 160_000,
    refLoad: 3200,
    wheelInertia: 1.2,
    gears: GEARS,
    reverseRatio: 3.4,
    finalDrive: 3.7,
  },
  tuning: DEFAULT_TUNING,
  camera: { distance: 7.2, height: 2.75, look: 1.1, hood: [0.74, -0.4] },
  voice: { cylinders: 4, pitch: 1, level: 1, horn: 1 },
  shadow: [2.9, 5.2],
  build: buildHatchback,
};

const MUSCLE: CarSpec = {
  id: "muscle",
  name: "Muscle car",
  blurb: "Strong, and happy to slide",
  rideHeight: 0.76,
  shape: {
    wheelRadius: 0.36,
    wheelWidth: 0.3,
    halfWheelbase: 1.42,
    halfTrack: 0.84,
    attachY: 0,
    maxDroop: 0.18,
    half: [0.86, 0.43, 2.34],
    profile: [
      [-2.34, 0], [-2.34, 0.2], [-1.0, 0.42], [1.6, 0.42],
      [2.34, 0.32], [2.34, 0], [1.4, -0.28], [-1.4, -0.28],
    ],
    reach: [0.96, 2.36],
    bumpStopAt: 0.24,
    bumpStopRate: 200_000,
    refLoad: 4130,
    wheelInertia: 1.6,
    gears: GEARS,
    reverseRatio: 3.4,
    finalDrive: 3.7,
  },
  tuning: {
    ...DEFAULT_TUNING,
    mass: 1550,
    springRate: 46000,
    damperCompression: 3900,
    damperRebound: 5100,
    restLength: 0.42,
    antiRollFront: 13000,
    antiRollRear: 8000,
    gripFront: 1.75,
    gripRear: 1.2,
    steerMax: 34,
    stability: 3,
    corneringG: 1,
    counterSteer: 0.75,
    peakTorque: 380,
    driveSplit: 1,
    brakeForce: 16000,
    handbrakeGrip: 0.62,
    engineBrake: 1700,
    tractionControl: 0.1,
    drag: 1.28,
    downforce: 0.9,
  },
  camera: { distance: 7.7, height: 2.75, look: 1.05, hood: [0.72, -0.3] },
  voice: { cylinders: 8, pitch: 0.62, level: 1.2, horn: 0.86 },
  shadow: [3.1, 5.9],
  build: buildMuscleCar,
};

const OFF_ROADER: CarSpec = {
  id: "offroader",
  name: "4x4",
  blurb: "Tall and soft. Take it off the road",
  rideHeight: 0.88,
  shape: {
    wheelRadius: 0.44,
    wheelWidth: 0.3,
    halfWheelbase: 1.36,
    halfTrack: 0.84,
    attachY: 0.1,
    maxDroop: 0.3,
    half: [0.88, 0.62, 2.12],
    profile: [
      [-2.14, 0.02], [-2.14, 0.4], [-0.5, 1.02], [2.0, 1.02],
      [2.14, 0.5], [2.14, 0.02], [1.2, -0.3], [-1.2, -0.3],
    ],
    reach: [0.98, 2.2],
    bumpStopAt: 0.36,
    bumpStopRate: 240_000,
    refLoad: 5200,
    wheelInertia: 2.4,
    gears: GEARS,
    reverseRatio: 3.4,
    finalDrive: 4.3,
  },
  tuning: {
    ...DEFAULT_TUNING,
    mass: 1950,
    comHeight: -0.42,
    springRate: 36000,
    damperCompression: 3700,
    damperRebound: 4900,
    restLength: 0.6,
    antiRollFront: 11000,
    antiRollRear: 9000,
    gripFront: 1.7,
    gripRear: 1.72,
    corneringG: 0.82,
    steerMax: 34,
    steerRate: 2.8,
    peakTorque: 300,
    driveSplit: 0.5,
    brakeForce: 18500,
    engineBrake: 2300,
    tractionControl: 0.7,
    drag: 1.9,
    downforce: 0.7,
  },
  camera: { distance: 7.9, height: 3.2, look: 1.35, hood: [1.02, -0.2] },
  voice: { cylinders: 6, pitch: 0.7, level: 1.05, horn: 0.92 },
  shadow: [3.2, 5.4],
  build: buildOffRoader,
};

const BUS: CarSpec = {
  id: "bus",
  name: "Bus",
  blurb: "Slow and heavy. Others will move",
  rideHeight: 0.86,
  shape: {
    wheelRadius: 0.5,
    wheelWidth: 0.34,
    halfWheelbase: 3,
    halfTrack: 1.08,
    attachY: 0.1,
    maxDroop: 0.2,
    half: [1.25, 1.3, 5.2],
    profile: [
      [-5.2, -0.02], [-5.2, 2.05], [-5, 2.2], [5, 2.2],
      [5.2, 2.05], [5.2, -0.02], [4.1, -0.38], [-4.1, -0.38],
    ],
    reach: [1.32, 5.25],
    bumpStopAt: 0.26,
    bumpStopRate: 800_000,
    refLoad: 17300,
    wheelInertia: 9,
    gears: GEARS,
    reverseRatio: 3.4,
    finalDrive: 5,
  },
  tuning: {
    ...DEFAULT_TUNING,
    mass: 6500,
    comHeight: -0.35,
    springRate: 150000,
    damperCompression: 15000,
    damperRebound: 19500,
    restLength: 0.5,
    antiRollFront: 90000,
    antiRollRear: 80000,
    gripFront: 1.5,
    gripRear: 1.6,
    corneringG: 0.55,
    steerMax: 42,
    steerRate: 2.2,
    peakTorque: 640,
    driveSplit: 1,
    brakeForce: 52000,
    engineBrake: 6500,
    tractionControl: 0.7,
    drag: 14,
    downforce: 0,
  },
  camera: { distance: 14.5, height: 5.4, look: 2, hood: [1.1, -5.35] },
  voice: { cylinders: 6, pitch: 0.42, level: 1.25, horn: 0.6 },
  shadow: [4, 12.4],
  build: buildBus,
};

const SOFA: CarSpec = {
  id: "sofa",
  name: "Sofa",
  blurb: "Light, nimble and very comfortable",
  rideHeight: 0.62,
  shape: {
    wheelRadius: 0.24,
    wheelWidth: 0.17,
    halfWheelbase: 0.92,
    halfTrack: 0.76,
    attachY: -0.02,
    maxDroop: 0.14,
    half: [0.84, 0.4, 1.28],
    profile: [
      [-1.28, -0.04], [-1.28, 0.16], [-0.2, 0.42], [1.15, 0.66],
      [1.28, 0.5], [1.28, -0.04], [0.85, -0.26], [-0.85, -0.26],
    ],
    reach: [0.92, 1.36],
    bumpStopAt: 0.2,
    bumpStopRate: 50_000,
    refLoad: 1010,
    wheelInertia: 0.35,
    gears: GEARS,
    reverseRatio: 3.4,
    finalDrive: 3.7,
  },
  tuning: {
    ...DEFAULT_TUNING,
    mass: 380,
    comHeight: -0.3,
    springRate: 14000,
    damperCompression: 1050,
    damperRebound: 1350,
    restLength: 0.36,
    antiRollFront: 3600,
    antiRollRear: 2900,
    gripFront: 1.75,
    gripRear: 1.68,
    corneringG: 1,
    steerRate: 3.6,
    stability: 7,
    peakTorque: 42,
    driveSplit: 0.5,
    brakeForce: 3800,
    engineBrake: 400,
    drag: 0.75,
    downforce: 0.3,
  },
  camera: { distance: 5.6, height: 2.35, look: 0.95, hood: [0.98, 0.25] },
  voice: { cylinders: 2, pitch: 1.05, level: 0.85, horn: 1.7 },
  shadow: [2.7, 3.7],
  build: buildSofa,
};

/** In the order `V` steps through them. */
export const CARS: readonly CarSpec[] = [HATCHBACK, MUSCLE, OFF_ROADER, BUS, SOFA];
export const FIRST_CAR = HATCHBACK;

export const carById = (id: string): CarSpec | null => CARS.find((c) => c.id === id) ?? null;

/** How far the wheel centres hang below their mounts when the car is standing still. */
export function restingDroop(spec: CarSpec): number {
  return spec.tuning.restLength - (spec.tuning.mass * 9.81) / 4 / spec.tuning.springRate;
}

/** Height of the chassis centre above flat ground when standing still. */
export function standingHeight(spec: CarSpec): number {
  return restingDroop(spec) + spec.shape.wheelRadius - spec.shape.attachY;
}
