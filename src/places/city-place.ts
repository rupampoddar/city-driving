import type RAPIER from "@dimforge/rapier3d-compat";
import { City, KERB_GROUP } from "../city/city";
import { clearOfHiddenTunnels, hiddenTunnelLandCuts } from "../city/hidden-tunnels";
import { Props } from "../city/props";
import { Traffic } from "../city/traffic";
import { Pedestrians } from "../city/pedestrians";
import { Races } from "../races";
import { Rivals } from "../rivals";
import { Police } from "../police";
import { HiddenCars, type Garage, clearOfHidingSpots } from "../hidden-cars";
import { Surprises, clearOfSurpriseSpots } from "../surprises";
import { WorldEvents } from "../events";
import { RepairShops } from "../repair-shops";
import { TaxiService } from "../taxi";
import { DealershipSystem, clearOfDealership } from "../showroom";
import { RouteGuide } from "../route-guide";
import { LAND_EAST, LAND_NORTH } from "../city/roads";
import { CityMap, drawCityBase } from "../map";
import { Place } from "./place";
import {
  buildApron,
  buildCorridorColliders,
  buildStrip,
  cityHighway,
  corridorPortal,
  highcrestFreeway,
  highwayCut,
  highwaySupports,
  pineRidgePass,
  roadSign,
  sign,
  type CityApproach,
} from "./highway";
import {
  DESERT_NAME,
  HIGHCREST_TUNNEL_CORRIDOR,
  MOUNTAIN_NAME,
  PASS_GALLERY_CITY_Z,
  PINE_RIDGE_GALLERY_CORRIDOR,
  REDROCK_CORRIDOR,
  corridorRoad,
  nearestOn,
  type RoadSpot,
} from "./route";

export class CityPlace extends Place {
  readonly kind = "city";
  readonly highway = cityHighway();
  readonly mountainFreeway = highcrestFreeway();
  readonly mountainPass = pineRidgePass();
  readonly approaches: readonly CityApproach[] = [this.highway, this.mountainFreeway, this.mountainPass];

  city!: City;
  props!: Props;
  traffic!: Traffic;
  pedestrians!: Pedestrians;
  races!: Races;
  rivals!: Rivals;
  police!: Police;
  hiddenCars!: HiddenCars;
  surprises!: Surprises;
  events!: WorldEvents;
  repairShops!: RepairShops;
  taxi!: TaxiService;
  dealership!: DealershipSystem;
  routeGuide!: RouteGuide;

  *build(rapier: typeof RAPIER, garage: Garage): Generator<void> {
    const { scene, world } = this;
    const city = this.city = new City(scene, rapier, world, true);
    const gates = {
      east: [this.highway.gate],
      north: [this.mountainFreeway.gate, this.mountainPass.gate],
    };
    const cuts = [...this.approaches.map((a) => highwayCut(a)), ...hiddenTunnelLandCuts()];
    const turnoffs = this.approaches.flatMap((a) => (a.junction ? [a.junction] : []));
    yield* city.build(gates, cuts, turnoffs);

    const heightAt = (x: number, z: number) => city.heightAt(x, z);
    this.props = new Props(world);
    const spawns = city.propSpawns
      .filter((p) => clearOfHidingSpots(p) && clearOfSurpriseSpots(p) && clearOfHiddenTunnels(p) && clearOfDealership(p) && !city.land.clearsScenery(p.x, p.z, p.kind === "lamp" ? 2 : 1))
      .map((p) => {
        const shift = city.land.groundShift(p.x, p.z);
        return shift ? { ...p, y: p.y + shift } : p;
      });
    yield* this.props.build(scene, rapier, spawns);
    yield;
    this.traffic = new Traffic(scene, rapier, world, heightAt);
    yield;
    this.pedestrians = new Pedestrians(scene, heightAt);
    this.races = new Races(scene, heightAt);
    this.rivals = new Rivals(scene, rapier, world, heightAt, (x, y, z) => city.isWater(x, y, z), KERB_GROUP);
    this.police = new Police(scene, rapier, world, heightAt, (x, y, z) => city.isWater(x, y, z), KERB_GROUP);
    yield;
    this.hiddenCars = new HiddenCars(scene, rapier, world, heightAt, garage);
    yield;
    this.surprises = new Surprises(scene, rapier, world, heightAt);
    yield;
    this.events = new WorldEvents(scene, rapier, world);
    this.repairShops = new RepairShops(scene, rapier, world, heightAt);
    this.taxi = new TaxiService(scene, heightAt);
    this.dealership = new DealershipSystem(scene, rapier, world, garage);
    this.routeGuide = new RouteGuide(scene, (x, z, carY) => this.heightAt(x, z, carY));

    // Build all three city-side approaches and their tunnel/gallery colliders + portals.
    for (const approach of this.approaches) {
      buildApron(this, city.land, approach.apron, approach.half);
      const endNormal = approach.axis === "east" ? ([0, 1] as const) : ([1, 0] as const);
      yield* buildStrip(this, rapier, approach.deck, { half: approach.half, endNormal });
      highwaySupports(this, approach.deck, approach.half);
    }

    yield* buildCorridorColliders(this, rapier, REDROCK_CORRIDOR);
    corridorPortal(this, REDROCK_CORRIDOR, true);
    yield* buildCorridorColliders(this, rapier, HIGHCREST_TUNNEL_CORRIDOR);
    corridorPortal(this, HIGHCREST_TUNNEL_CORRIDOR, true);
    yield* buildCorridorColliders(this, rapier, PINE_RIDGE_GALLERY_CORRIDOR);
    corridorPortal(this, PINE_RIDGE_GALLERY_CORRIDOR, true);

    // Turnoff signs inside the city.
    const redJoin = this.highway.route[0];
    const redSignX = redJoin.x + 22, redSignZ = redJoin.z + 13;
    sign(this, redSignX, city.land.heightAt(redSignX, redSignZ, true), redSignZ, true, DESERT_NAME);

    const hcJoin = this.mountainFreeway.route[0];
    const hcSignX = hcJoin.x + 15, hcSignZ = hcJoin.z - 22;
    roadSign(this, hcSignX, city.land.heightAt(hcSignX, hcSignZ, true), hcSignZ, 0, `${MOUNTAIN_NAME} (Freeway)`);

    const passJoin = this.mountainPass.route[0];
    const passSignX = passJoin.x + 12, passSignZ = passJoin.z - 22;
    roadSign(this, passSignX, city.land.heightAt(passSignX, passSignZ, true), passSignZ, 0, `${MOUNTAIN_NAME} (Pass)`);
  }

  road(x: number, z: number): RoadSpot {
    let best = nearestOn(this.highway.route, x, z, this.highway.half, this.highway.name);
    const check = (spot: RoadSpot) => {
      if (spot.distance < best.distance) best = spot;
    };
    if (x >= REDROCK_CORRIDOR.startCoord) check(corridorRoad(REDROCK_CORRIDOR, x, z));
    check(nearestOn(this.mountainFreeway.route, x, z, this.mountainFreeway.half, this.mountainFreeway.name));
    if (z <= HIGHCREST_TUNNEL_CORRIDOR.startCoord) check(corridorRoad(HIGHCREST_TUNNEL_CORRIDOR, x, z));
    check(nearestOn(this.mountainPass.route, x, z, this.mountainPass.half, this.mountainPass.name));
    if (z <= PASS_GALLERY_CITY_Z) check(corridorRoad(PINE_RIDGE_GALLERY_CORRIDOR, x, z));
    return best;
  }

  outside(x: number, z: number): boolean {
    if (x <= LAND_EAST && z >= LAND_NORTH) return false;
    const road = this.road(x, z);
    return road.distance > road.half + 10;
  }

  heightAt(x: number, z: number, carY = Infinity): number {
    const hidden = this.city.hiddenTunnels.inside(x, carY, z);
    if (hidden) return hidden.y;
    const road = this.road(x, z);
    const { city } = this;
    let ground = city.heightAt(x, z);
    if (city.land.contains(x, z)) ground += city.land.groundShift(x, z);
    const onDeck = road.distance <= road.half + 0.35 && carY >= road.y - 1 && (
      (road.name === this.highway.name && x >= this.highway.deck[0].x) ||
      (road.name === this.mountainFreeway.name && z <= this.mountainFreeway.deck[0].z) ||
      (road.name === this.mountainPass.name && z <= this.mountainPass.deck[0].z) ||
      road.name === REDROCK_CORRIDOR.name ||
      road.name === HIGHCREST_TUNNEL_CORRIDOR.name ||
      road.name === PINE_RIDGE_GALLERY_CORRIDOR.name
    );
    return onDeck ? Math.max(road.y, ground) : ground;
  }

  *makeMap(mini: HTMLCanvasElement, full: HTMLCanvasElement): Generator<void, CityMap> {
    const { footprints, lawns, country } = this.city;
    const base = yield* drawCityBase(footprints, lawns, country.outlines, country.placedOutlines);
    return new CityMap(mini, full, "city", base, [
      this.highway.route,
      this.mountainFreeway.route,
      this.mountainPass.route,
    ]);
  }
}
