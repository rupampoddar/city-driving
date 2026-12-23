# City Driving

An open city to drive around in, in the browser. No menu and no timer: you start on a street and go. Races are places on the map that you pull up to when you feel like it.

**[Play it in your browser](https://rupampoddar.github.io/city-driving/)** (needs a keyboard or a gamepad)

![Driving down Grand Street in the city](docs/screenshot.jpg)

Built with three.js and Rapier. There are no models, textures or sound files: everything is generated in code.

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
| `E` | start a race at a start point |
| `Esc` | leave a race |
| `M` | map and controls |
| `H` / `C` / `N` / `G` / `P` | horn, camera, sound, graphics quality, pause |
| `F1` | developer panels: live car tuning, performance, telemetry |
| Gamepad | stick steers, triggers drive, A is the handbrake |

## The city

About 1.1 km across, split by a river. Defined in `src/city/layout.ts`; everything else is generated from it with a fixed seed, so it is the same city every time.

- **Downtown, Old Town, Eastside, Riverside:** street grid. Every block has an alley through it.
- **Harbour:** an open yard with container lanes, ramps and a loop.
- **Hill Park:** a drivable hill with a dirt road to the lookout.
- **River:** four fixed bridges, a drawbridge that is a jump when raised, and Long Drop, which has ramps instead of a bridge.

## Races

Defined in `src/races.ts`. Two are any-order checkpoint races and two are fixed routes. Best times and the ghost of your best run are kept in `localStorage`.

## How it fits together

- `main.ts`: boot, input, the fixed 60 Hz `step`, and the frame loop.
- `vehicle.ts`: raycast car (suspension, tyres, gearbox). `tuning.ts` holds every handling number.
- `city/city.ts`: builds the city. `geometry.ts` has the façade shader and the baked shadows.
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
__game.handling();                         // acceleration, steering and braking on full-on keyboard input
__game.draw();
```

After changing `tuning.ts`, run `__game.handling()`: slip under `hold` should stay in single figures. The jumps and the loop are sized for the default car, so re-drive them if it gets slower.

## Updating the site

`pnpm publish-site` builds the game and pushes it to the `gh-pages` branch.

## History

This started as a car-handling prototype with a race circuit. That version is tagged `hot-lap`.

## Licence

[MIT](LICENSE)
