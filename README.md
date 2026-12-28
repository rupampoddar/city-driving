# City Driving

An open city to drive around in, in the browser. No menu and no timer: you start on a street and go. Races are places on the map that you pull up to when you feel like it, and four more cars are hidden around the city for you to find.

**[Play it in your browser](https://rupampoddar.github.io/city-driving/)** (keyboard, gamepad or touchscreen)

On a phone, hold it sideways. The corner button beside Menu goes full screen; on an iPhone, add the page to your Home Screen instead.

![Driving down Grand Street in the city](docs/screenshot.jpg)

Built with three.js and Rapier. There are no models, textures or sound files: everything is generated in code.

Made by [Rupam Poddar](https://rupampoddar.com) ([@rupampoddar_ on X](https://x.com/rupampoddar_)).

## Run it locally

```bash
pnpm install
pnpm dev          # http://localhost:5180
```

## Controls

| | |
|---|---|
| `W` `A` `S` `D` or arrows | drive and steer |
| `Space` | handbrake |
| `R` | back on the road |
| `E` | start a race at a start point, or take a hidden car beside you |
| `V` | switch between the cars you have found |
| `Esc` | leave a race |
| `M` | map and controls |
| `C` | camera: behind the car, driver's seat, bonnet, side |
| `T` / `U` | time of day, rain |
| `J` / `K` / `L` | taxi job, Chill or City Rules, police |
| `H` / `N` / `G` / `P` | horn, sound, graphics quality, pause |
| `F1` | developer panels: live car tuning, performance, telemetry |
| Gamepad | stick steers, triggers drive, A is the handbrake |

## The city

The city is about 1.1 km across, split by a river, with a coast to the west and south. The streets are defined in `src/city/layout.ts` and the curved roads outside them in `src/city/roads.ts`; everything else is generated from those with fixed seeds, so it is the same place every time.

- **Downtown, Old Town, Eastside, Riverside:** street grid. Every block has an alley through it.
- **Harbour:** an open yard with container lanes, ramps and a loop.
- **Hill Park:** a drivable hill with a dirt road to the lookout.
- **River:** four fixed bridges, a drawbridge that is a jump when raised, and Long Drop, which has ramps instead of a bridge.

- **The coast:** a 2.6 km highway runs from the north-west beaches, over the river mouth and along the south shore to the farmland in the east. Lanes with houses join it to the city, and a dirt track leads out to the lighthouse.

## Cars

You start in the hatchback. The map (`M`) says which district each hidden car is in, and the ones you find are kept in `localStorage`.

| | |
|---|---|
| Hatchback | calm, and good at everything |
| Muscle car | fast, and slides when you put your foot down in a corner |
| 4x4 | tall and soft, happy off the road |
| Bus | slow and heavy, pushes traffic aside |
| Sofa | light and nimble |

## Races

Defined in `src/races.ts`. Two are any-order checkpoint races and two are fixed routes. Best times and the ghost of your best run are kept for each car in `localStorage`.

## How it fits together

- `main.ts`: boot, input, the fixed 60 Hz `step`, and the frame loop.
- `cars.ts`: every car's size, handling, gears and camera. Start here to add or change one.
- `engine-synth.ts`: how each car's engine sounds, one puff of exhaust at a time. `tyre-synth.ts` does the same for sliding tyres. Both run on the browser's audio thread (`car-worklet.ts`).
- `screen.ts`: keeps the game wide on phones, even held upright, and handles full screen. `touch.ts` has the on-screen buttons.
- `audio.ts`: road, wind, crashes and horns, and how loud everything is.
- `car-body.ts`: stretches a smooth body over cross-sections and fits a cabin on it. `car-models.ts` uses it for every car, traffic included; `car-interior.ts` builds the view from the driver's seat; `car-mesh.ts` draws them.
- `vehicle.ts`: raycast car (suspension, tyres, gearbox) that can become any car in `cars.ts`. `tuning.ts` holds the default handling and the `F1` sliders.
- `hidden-cars.ts`: where the cars are hidden (spoilers), and which ones you have.
- `city/city.ts`: builds the city. `geometry.ts` has the façade shader and the baked shadows.
- `city/roads.ts`: the shoreline, the lie of the land and the curved roads, as plain data. `land.ts` fits the ground to the roads; `country.ts` adds road surfaces, the bridge, houses, trees and the lighthouse.
- `city/night-lights.ts`: street lamps, headlights and reflections, added to every lit material, so a car under a lamp is lit by it.
- `city/traffic.ts`: cars follow lanes as kinematic bodies and become dynamic just before you touch one.
- `city/props.ts`: breakable street furniture. Bodies sleep until hit and restore themselves when you are far away.
- `city/pedestrians.ts`: they always dive clear; you cannot hit anyone.
- `map.ts`, `game-ui.ts`, `races.ts`: minimap and full map, on-screen display, race rules.

Two things that are easy to break:

- Paving is in `KERB_GROUP`, which the car body ignores and the wheels do not. Without that, a 12 cm kerb stops the car dead.
- The car's collision shape is raised at both ends so it can climb ramps. A plain box catches on them.

## Checking changes from the console

`window.__game` exists in development builds.

```js
__game.setPaused(true);
__game.putCar(-200, 250, 0);               // x, z, heading (0 = north, positive = east)
__game.drive({ throttle: 1 }, 300);        // 5 s flat out, same step as real play
__game.auto([{ x: 0, z: -50 }]);           // scripted driver: visits points, reports time and where it got stuck
__game.use("muscle");                      // drive any car, found or not
__game.handling();                         // acceleration, steering and braking on full-on keyboard input
__game.draw();
```

After changing a car, run `__game.handling()` in it: `swings` should stay 0, and slip under `hold` should stay in single figures for everything but the muscle car at low speed. The jumps and the loop are sized for the hatchback, so re-drive them if it gets slower.

## Updating the site

`pnpm publish-site` builds the game and pushes it to the `gh-pages` branch.

## History

This started as a car-handling prototype with a race circuit. That version is tagged `hot-lap`.

## Licence

[MIT](LICENSE)
