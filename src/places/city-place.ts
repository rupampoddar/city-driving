import type RAPIER from "@dimforge/rapier3d-compat";
import { City } from "../city/city";
import { Props } from "../city/props";
import { Traffic } from "../city/traffic";
import { Pedestrians } from "../city/pedestrians";
import { Races } from "../races";
import { HiddenCars, clearOfHidingSpots } from "../hidden-cars";
import { Surprises, clearOfSurpriseSpots } from "../surprises";
import { WorldEvents } from "../events";
import { CityMap } from "../map";
import { Place } from "./place";

export class CityPlace extends Place {
  readonly city: City;
  readonly props: Props;
  readonly traffic: Traffic;
  readonly pedestrians: Pedestrians;
  readonly races: Races;
  readonly hiddenCars: HiddenCars;
  readonly surprises: Surprises;
  readonly events: WorldEvents;

  constructor(rapier: typeof RAPIER, dt: number) {
    super(rapier, dt);
    const { scene, world } = this;
    const city = this.city = new City(scene, rapier, world);
    const heightAt = (x: number, z: number) => city.heightAt(x, z);
    this.props = new Props(scene, rapier, world, city.propSpawns.filter((p) => clearOfHidingSpots(p) && clearOfSurpriseSpots(p)));
    this.traffic = new Traffic(scene, rapier, world, heightAt);
    this.pedestrians = new Pedestrians(scene, heightAt);
    this.races = new Races(scene, heightAt);
    this.hiddenCars = new HiddenCars(scene, rapier, world, heightAt);
    this.surprises = new Surprises(scene, rapier, world);
    this.events = new WorldEvents(scene, rapier, world);
  }

  makeMap(mini: HTMLCanvasElement, full: HTMLCanvasElement): CityMap {
    const { footprints, lawns, country } = this.city;
    return new CityMap(mini, full, footprints, lawns, country.outlines, country.placedOutlines);
  }
}
