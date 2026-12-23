# Hot Lap

Start → drive → see your time → tune → drive → faster. A small, fast, single-purpose driving game.

The car physics *is* the game — every tuning knob directly affects your lap
time. Everything else exists to get you into the car and back to the timer as
fast as possible.

```bash
pnpm install
pnpm dev          # http://localhost:5180
```

## Controls

| | |
|---|---|
| `W` `S` / `A` `D` | throttle, brake/reverse, steer |
| `Space` | handbrake |
| `R` | restart lap |
| `Esc` | back to menu |
| `F1` | dev mode (telemetry, perf, tuning) |
| Gamepad | auto-detected, takes over when a stick or trigger moves |

Use a gamepad if you have one. Analog steering and a progressive throttle
change the judgement enormously — a keyboard makes almost any car feel worse
than it is.

The tuning panel on the right is part of the gameplay loop: pick a preset,
tweak between laps, watch the timer, repeat. Presets are starting points —
*Commuter* (forgiving, all-wheel drive, traction control), *Track Day*
(the balanced default), *Qualifier* (light, stiff, rear-drive), *Drift*
(slippery rear, huge steering lock). Moving any slider makes the setup
yours. Tab/click into a slider; arrow keys drive the slider, not the car,
while it's focused.

## How it works

Pick a key. A 3-second countdown starts. Drive the circuit
(`main straight → T1 → esses → back straight → T4 → hairpin → sweeper →
esses home`) as fast as you can. Your personal best is your score,
persists across sessions, and is replayed next time you drive as a
translucent ghost.

`R` from any state starts a fresh countdown. `Esc` parks you at the menu.
`F1` swaps the game UI for the dev panels.

## The circuit

A ~1.55 km, 12-corner circuit in a ~475 × 460 m venue, laid out the way real
ones are: straights joined by exact circular arcs, so every corner holds its
true radius and every straight is ruler-straight. Eight timing gates sit
evenly along the racing line; gate 0 is the start/finish line.

| Corner | | Radius | Character |
|---|---|---|---|
| T1 | right 80° | 32 m | end of the main straight — the big braking zone |
| T2 | left 35° | 38 m | fast ess, in |
| T3 | right 35° | 38 m | fast ess, out |
| T4 | right 100° | 27 m | end of the back straight — brake, U onto the west stalk |
| T5 | left 90° | 19 m | flick out to the hairpin |
| T6 | right 180° | 19 m | the hairpin — tyre stacks on the outside |
| T7 | left 90° | 19 m | flick back |
| T8 | right 70° | 42 m | sweeper, take it with commitment |
| T9 | left 35° | 44 m | top ess, in |
| T10 | right 35° | 44 m | top ess, out |
| T11 | right 60° | 35 m | mid-speed right |
| T12 | right 50° | 30 m | final corner, onto the main straight |

Top speed happens on the main straight and the back straight. T1 and T4
reward braking stability, the esses reward balance, the hairpin rewards
rotation. Pick a preset, then the right tyre pressures, spring rates and
damping — the same chassis feels different at every corner. That's the game.

The track surface is a 14 m asphalt ribbon with a rubbered-in racing line;
white lines mark the limits, red/white curbs sit on every apex and exit,
gravel traps fill the braking-zone run-offs, and continuous barriers (with
real colliders) ring the whole venue — the lap is honest, you can't cut it.
Tyre stacks line the hairpin outside. A checkered S/F line and grid slots
finish the picture.

## Design decisions worth knowing

**Fixed 60 Hz physics, decoupled from rendering, with interpolation.** In
from the first commit, because retrofitting it later means re-tuning every
handling number — the car would silently change behaviour with frame rate.
The lap timer and ghost recorder both run inside the fixed step, so a
scripted test and a played lap cannot diverge.

**Raycast vehicle, not four constrained bodies.** The chassis is one Rapier
rigid body; the wheels are four downward raycasts converted into
spring/damper and tyre forces. Standard model for arcade-to-sim driving,
and it costs almost nothing.

**The tyre model is a friction circle, not a slip curve.** Lateral force is
the impulse that would cancel the contact patch's sideways velocity this
step, scaled by `latGain`; the combined longitudinal + lateral vector is
then clamped to µ·Fz. Below the limit the tyre grips, at the limit it
slides. Inherently bounded (no stiff ODE), stable at 60 Hz, and every knob
maps onto something a driver can feel.

**Wheel spin is cosmetic.** Unmet longitudinal demand feeds a decaying
`slipOmega` per wheel rather than a real wheel-inertia ODE. That drives the
visual spin, the skid marks, the screech and the rev counter, without the
stiffness problems a proper wheel model has at 60 Hz.

**Custom-built car mesh, blob shadow, synthesised audio.** No assets at all.
The blob shadow reuses the contact points the raycast already computed (one
draw call, no shadow map). The engine is two detuned saws plus a sub through
a lowpass — it exists to tell you whether the gearing is sensible, not to
sound good.

**Performance budgets are enforced from day one**, not discovered in month
five. Anything over budget goes red in the top-left panel.

## Measured (dev machine, 1708×838, DPR 1.125)

| | Measured | Budget |
|---|---|---|
| Physics, per fixed step | 0.09 ms | 3 ms |
| Render submission | 0.60 ms | — |
| Draw calls | ~20 | 150 |
| Triangles | ~20k | 200k |
| Static colliders | 760 | — |
| Shader programs | 6 | — |
| JS heap | 33 MB | — |
| Bundle, gzipped | 990 KB | 10 MB first load |

The whole venue — asphalt, edge lines, curbs, gravel, both barrier ribbons,
tyre stacks, S/F markings, gate cones — is twelve track meshes plus the car
and skid marks, in a 560 × 560 m world. The barriers add ~730 static cuboid
colliders (one per straight, one per arc chord); nothing on the track moves,
so there is no per-frame sync at all.

A circuit change resets the books: personal bests and ghosts are stored
under a versioned key and deliberately discarded when the track changes.

## Scripting repeatable laps

`window.__game` is exposed in dev. Pause first, or the render loop will step
the world underneath you:

```js
__game.setPaused(true);
__game.vehicle.reset();
__game.start();
__game.drive({ throttle: 1 }, 300);              // 5 s flat out
__game.drive({ steer: 0.8, handbrake: 1 }, 30);  // kick the tail out
__game.lap.snapshot;                              // current state + time
```

`drive()` runs the exact same fixed step the render loop uses, so a
scripted test and a played lap cannot diverge.

## Deliberately not here

Multiple tracks, multiplayer, day/night, weather, pedestrians, damage
models, replays, photo mode, online leaderboards, touch controls. None of
it changes the core loop — *tune → drive → see time → tune → drive*.

## Known rough edges

- The inside front wheel lifts at around 0.9 g on the default setup.
  Physically consistent with a 0.5 m CoM and stiff anti-roll bars, but the
  defaults are probably stiffer than they want to be. Start tuning there.
- No wheelspin off the line at default grip — the tyres are grippier than
  the engine is strong. Drop `grip rear` to about 1.1 to get it.
- Braking from 100 km/h takes 27 m; a real performance car needs ~34 m.
  A consequence of high default µ.
- Gravel and grass are visual only — driving through them costs nothing
  yet. The barriers and tyre stacks are solid, so the lap is still honest.
- Falling out of the world (should no longer be possible with the barriers)
  is still guarded: a reset triggers below y = −25.