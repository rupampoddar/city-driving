import data from "./plan.json";
import type { MapEdits } from "./edits";

const edits: MapEdits = data as typeof data & MapEdits;
export const { BUILDINGS = [], TREES = [], CLEARINGS = [], TRACKS = [] } = edits;
/** Editable city plan. Coordinates in metres, east is +x and south is +z. */
export type Point = readonly [number, number];
export const LAND_EAST = 1480;
export const LAND_NORTH = -1507;

export interface Street {
  at: number;
  width: number;
  name: string;
}

export const CITY_HALF = 548; // limit of the original grid
export const WORLD_HALF = 620; // shadow texture half-width
export const RIVER = { z0: -20, z1: 40, waterY: -5 };
export const KERB_HEIGHT = 0.12;
export const SIDEWALK = 5;

/** Avenue indices that cross the river. Central Avenue is the drawbridge. */
export const BRIDGES: readonly number[] = [0, 2, 5, 7, 9];
export const DRAWBRIDGE = 5;
/** Long Drop has no bridge — it has ramps. */
export const RIVER_JUMP = 3;

export const RIVER_ROW = 5; // cell row between North Quay and South Quay

export interface CellRegion {
  i0: number;
  i1: number;
  j0: number;
  j1: number;
}

// Cell ranges (inclusive) that are merged into one open space.
export const HARBOUR_CELLS: CellRegion = { i0: 0, i1: 1, j0: 7, j1: 9 };
export const PARK_CELLS: CellRegion = { i0: 7, i1: 8, j0: 6, j1: 9 };

export type RoadKind = "highway" | "street" | "dirt";

export interface RoadPlan {
  name: string;
  kind: RoadKind;
  half: number;
  points: Point[];
  softness: number;
  /** Lowest the road may lie, so it clears the beach. */
  floor?: number;
}

export const TUNNEL = { x0: -120, x1: 140, z: -1080, floor: 12 };
export const TOWER_PLAZA = { x: 244, z: -613, hw: 118, hd: 56, y: 0.12 };

export const AVENUES: readonly Street[] = data.AVENUES;
export const CROSS_STREETS: readonly Street[] = data.CROSS_STREETS;
export const COAST_POINTS = data.COAST_POINTS as [number, number][];
export const { TOWER_SITES, LIGHTHOUSE, CIRCLE, REPAIR_PLOTS, OUTER_DISTRICTS } = data;
export type District = "Hill Park" | "Harbour" | "Riverside" | "Old Town" | "Eastside" | "Downtown";
export const GRID_DISTRICTS = data.GRID_DISTRICTS as (typeof data.GRID_DISTRICTS[number] & { id: District })[];
export const DISTRICTS = [...GRID_DISTRICTS, ...OUTER_DISTRICTS];
export const districtName = (id: string) => DISTRICTS.find(d => d.id === id)?.name ?? id;

// Each route can join only roads earlier in the list.
export const ROUTES = data.ROUTES as unknown as RoadPlan[];
