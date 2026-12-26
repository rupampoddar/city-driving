import type { Group } from "three";
import type RAPIER from "@dimforge/rapier3d-compat";
import { City } from "../city/city";
import { Props } from "../city/props";
import { Traffic } from "../city/traffic";
import { Pedestrians } from "../city/pedestrians";
import { Races } from "../races";
import { HiddenCars, type Garage, clearOfHidingSpots } from "../hidden-cars";
import { Surprises, clearOfSurpriseSpots } from "../surprises";
import { WorldEvents } from "../events";
import { CityMap, drawCityBase } from "../map";
import { Place } from "./place";
import { buildApron, buildStrip, cityHighway, highwayCut, highwaySupports, sign, tunnelSign } from "./highway";
import { DESERT_NAME, MOUTH_CITY, nearestOn, tunnel, tunnelRoad } from "./route";

export class CityPlace extends Place {
  readonly kind = "city";
  readonly highway = cityHighway();
  city!: City;
  props!: Props;
  traffic!: Traffic;
  pedestrians!: Pedestrians;
  races!: Races;
  hiddenCars!: HiddenCars;
  surprises!: Surprises;
  events!: WorldEvents;

  *build(rapier: typeof RAPIER, garage: Garage, tunnelVisuals?: Group): Generator<void> {
    const { scene, world } = this;
    const city = this.city = new City(scene, rapier, world, true);
    yield* city.build(this.highway.gate, highwayCut(this.highway), this.highway.junction);
    const heightAt = (x: number, z: number) => city.heightAt(x, z);
    this.props = new Props(world);
    const spawns = city.propSpawns
      .filter((p) => clearOfHidingSpots(p) && clearOfSurpriseSpots(p) && !city.land.clearsScenery(p.x, p.z, p.kind === "lamp" ? 2 : 1))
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
    yield;
    this.hiddenCars = new HiddenCars(scene, rapier, world, heightAt, garage);
    yield;
    this.surprises = new Surprises(scene, rapier, world);
    yield;
    this.events = new WorldEvents(scene, rapier, world);
    buildApron(this, city.land, this.highway.apron);
    yield* buildStrip(this, rapier, this.highway.deck);
    highwaySupports(this, this.highway.deck);
    yield* buildStrip(this, rapier, tunnel, { enclosed: true, visuals: tunnelVisuals });
    tunnelSign(this, true);
    const join = this.highway.route[0];
const signX = join.x + 22, signZ = join.z + 13;
    sign(this, signX, city.land.heightAt(signX, signZ, true), signZ, true, DESERT_NAME);
  }

  road(x: number, z: number) {
    return x >= MOUTH_CITY ? tunnelRoad(x, z) : nearestOn(this.highway.route, x, z);
  }

  heightAt(x: number, z: number, carY = Infinity): number {
    const road = this.road(x, z);
    const { city } = this;
    let ground = city.heightAt(x, z);
    if (city.land.contains(x, z)) ground += city.land.groundShift(x, z);
    const onDeck = x >= this.highway.deck[0].x && road.distance <= road.half + 0.35 && carY >= road.y - 1;
    return onDeck ? Math.max(road.y, ground) : ground;
  }

  *makeMap(mini: HTMLCanvasElement, full: HTMLCanvasElement): Generator<void, CityMap> {
    const { footprints, lawns, country } = this.city;
    const base = yield* drawCityBase(footprints, lawns, country.outlines, country.placedOutlines);
    return new CityMap(mini, full, base, this.highway.route);
  }
}
