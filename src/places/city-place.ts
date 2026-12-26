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
import { buildStrip, cityHighway, highwayCut, highwaySupports, sign, tunnelSign } from "./highway";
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
    yield* city.build(this.highway.gate, highwayCut(this.highway.route));
    const heightAt = (x: number, z: number) => city.heightAt(x, z);
    this.props = new Props(world);
    yield* this.props.build(scene, rapier, city.propSpawns.filter((p) => clearOfHidingSpots(p) && clearOfSurpriseSpots(p)));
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
    yield* buildStrip(this, rapier, this.highway.route, { openStart: true });
    highwaySupports(this, this.highway.route);
    yield* buildStrip(this, rapier, tunnel, { enclosed: true, visuals: tunnelVisuals });
    tunnelSign(this, true);
    const join = this.highway.route[0];
    sign(this, join.x + 10, join.y + 0.6, join.z + 11, true, DESERT_NAME);
  }

  road(x: number, z: number) {
    return x >= MOUTH_CITY ? tunnelRoad(x, z) : nearestOn(this.highway.route, x, z);
  }

  heightAt(x: number, z: number, carY = Infinity): number {
    const road = this.road(x, z);
    const { city } = this;
    let ground = city.heightAt(x, z);
    if (city.land.contains(x, z)) ground += city.land.heightAt(x, z, true) - city.land.heightAt(x, z);
    const onDeck = road.distance <= road.half + 0.35 && carY >= road.y - 1;
    return onDeck ? Math.max(road.y, ground) : ground;
  }

  *makeMap(mini: HTMLCanvasElement, full: HTMLCanvasElement): Generator<void, CityMap> {
    const { footprints, lawns, country } = this.city;
    const base = yield* drawCityBase(footprints, lawns, country.outlines, country.placedOutlines);
    return new CityMap(mini, full, base, this.highway.route);
  }
}
