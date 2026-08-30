# Phase 0 — Feel

A driveable car on an empty plane. Nothing else.

This exists to answer one question before any world-building work starts:

> **Is it fun to drive with no world?**

If the answer is no, no amount of city streaming, traffic AI or art direction will
save it — so this is a gate, not a milestone. Tune it, drive it, and decide.

```bash
pnpm install
pnpm dev          # http://localhost:5180
```

## Controls

| | |
|---|---|
| `W` `S` / `A` `D` | throttle, brake/reverse, steer |
| `Space` | handbrake |
| `R` | reset car and cones |
| `C` | camera: chase → hood → side |
| `T` (hold) | slow motion |
| `P` / `M` | pause / mute |
| `K` / `H` | clear skid marks / hide panels |
| Gamepad | auto-detected, takes over when a stick or trigger moves |

Use a gamepad if you have one. Analog steering and a progressive throttle change
the judgement enormously — a keyboard makes almost any car feel worse than it is.

## How to use it

The right-hand panel edits the car live and saves to `localStorage`. **Copy**
dumps the current setup as JSON; paste it over `DEFAULT_TUNING` in
`src/tuning.ts` once you find something worth keeping.

The test pad is deliberately abstract — every feature answers a question:

| Feature | Question it answers |
|---|---|
| Grid ground + roadside posts | Is the sense of speed right? |
| Skidpad rings (two radii) | Is the car controllable at the cornering limit? |
| Slalom cones (real rigid bodies) | Does it change direction crisply? Do impacts read as solid? |
| Ramps | Do landings settle, or does the suspension pogo? |
| Blocks | Does hitting something feel like an impact? |

Watch the friction circle bottom-left while you drive. The four outer dots are
per-wheel load — seeing them pump under braking and turn-in is the fastest way to
tell whether weight transfer is doing anything. The centre dot is combined g.

## Design decisions worth knowing

**Fixed 60 Hz physics, decoupled from rendering, with interpolation.** In from the
first commit, because retrofitting it later means re-tuning every handling number
— the car would silently change behaviour with frame rate.

**Raycast vehicle, not four constrained bodies.** The chassis is one Rapier rigid
body; the wheels are four downward raycasts converted into spring/damper and tyre
forces. This is the standard model for arcade-to-sim driving and costs almost
nothing, which is what makes 60 traffic cars affordable later.

**The tyre model is a friction circle, not a slip curve.** Lateral force is the
impulse that would cancel the contact patch's sideways velocity this step, scaled
by `latGain`; the combined longitudinal + lateral vector is then clamped to µ·Fz.
Below the limit the tyre grips, at the limit it slides. It is inherently bounded
(no stiff ODE), stable at 60 Hz, and every knob maps onto something a driver can
feel. A Pacejka-style slip curve is the upgrade path if the limit behaviour ever
feels too binary — but do that *after* the gate, not before.

**Wheel spin is cosmetic.** Unmet longitudinal demand feeds a decaying `slipOmega`
per wheel rather than a real wheel-inertia ODE. That drives the visual spin, the
skid marks, the screech and the rev counter, without the stiffness problems a
proper wheel model has at 60 Hz.

**Custom-built car mesh, blob shadow, synthesised audio.** No assets at all, on
purpose. The blob shadow reuses the contact points the raycast already computed
(one draw call, no shadow map). The engine is two detuned saws plus a sub through
a lowpass — it exists to tell you whether the gearing is sensible, not to sound
good. Sampled audio is a Phase 5 job.

**Performance budgets are enforced from day one**, not discovered in month five.
Anything over budget goes red in the top-left panel immediately.

## Measured (dev machine, 1708×838, DPR 1.125)

| | Measured | Budget |
|---|---|---|
| Physics, per fixed step | 0.09 ms | 3 ms |
| Render submission | 0.60 ms | — |
| Draw calls | 21 | 150 |
| Triangles | 5.5k | 200k |
| Shader programs | 6 | — |
| JS heap | 33 MB | — |
| Bundle, gzipped | 955 KB | 10 MB first load |

Of that bundle, 815 KB is Rapier: the `-compat` build inlines its wasm as base64,
which is ~33% larger than the raw binary and has to be decoded at startup.
Switching to `@dimforge/rapier3d` with `vite-plugin-wasm` roughly halves it. Worth
doing before shipping, not worth doing now.

**These numbers are from a dev machine, not the low-end target.** The point of the
harness is that the budgets are already wired up — the real measurement happens
when this runs on an Intel UHD 620.

## Scripting repeatable manoeuvres

`window.__game` is exposed in dev. Pause first, or the render loop will step the
world underneath you:

```js
__game.setPaused(true);
__game.vehicle.reset();
__game.drive({ throttle: 1 }, 300);              // 5 s flat out
__game.drive({ steer: 0.8, handbrake: 1 }, 30);  // kick the tail out
__game.vehicle.telemetry;
```

`drive()` runs the exact same fixed step the render loop uses, so a scripted test
and a played lap cannot diverge.

## Deliberately not here

Multiplayer, day/night, weather, pedestrians, damage models, car customisation,
touch controls, and any world larger than a flat pad. All of it is Phase 2+, and
none of it changes the answer to the gate question.

## Known rough edges

- The inside front wheel lifts at around 0.9 g on the default setup. Physically
  consistent with a 0.5 m CoM and stiff anti-roll bars, but the defaults are
  probably stiffer than they want to be. Start tuning there.
- No wheelspin off the line at default grip — the tyres are grippier than the
  engine is strong. Drop `grip rear` to about 1.1 to get it.
- Braking from 100 km/h takes 27 m; a real performance car needs ~34 m. Again a
  consequence of high default µ.
- Driving off the 2.4 km pad drops the car; a guard resets it below y = −25.
