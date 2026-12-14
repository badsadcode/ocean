# Saltwater Ledger

*A fisherman's ocean simulator and trading game, from Bad Ideas Works.*

You start with a leaky dory, $1,200 and a home harbour on a 48 × 48 km archipelago.
You fish, haul pots, trawl, trade cargo between ports, read the weather and upgrade
your way to a deep-sea longliner. All of it happens on a 3D ocean where boats float
on the actual waves.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # physics / economy / world unit tests
npm run build      # static build in dist/
```

Needs a WebGL2 browser. Runs in the browser; no server.

## Controls

| Key | Action |
| --- | --- |
| `W` / `S` | Throttle up / down (stays where you leave it) |
| `A` / `D` | Rudder |
| `X` | All stop |
| `E` | Tie up at a nearby harbour |
| `F` | Cast / reel in handline |
| `Space` | Strike on a bite; hold to reel, release when tension spikes |
| `N` | Shoot / haul trawl (Cutter+) |
| `P` | Drop / haul crab pot |
| `L` | Set / haul longline (Trawler+) |
| `M` | Chart. Click sets a waypoint, right-click clears it |
| `Z` | Autopilot to the waypoint (steers around islands) |
| `T` | Time warp ×1 / ×2 / ×4 / ×8 |
| `R` | Radio for a tow (no fuel / badly damaged) |
| `K` | Sound on / off |
| `H` | Help |
| Mouse | Drag to orbit the camera, wheel to zoom |

## What's simulated

**Ocean.** 16 Gerstner waves whose amplitudes come from a JONSWAP / Pierson–Moskowitz
spectrum driven by the wind. Weather only changes amplitudes, so the sea builds up
smoothly with no popping. The GPU and the CPU evaluate the *same* wave sum: the shader
draws it, and `WaveModel.heightAt()` inverts the horizontal Gerstner displacement for
physics. Shading has Fresnel sky reflections from a live cube map, sun or moon glitter,
subsurface scattering through crests, Jacobian whitecaps and gale spindrift streaks.

**Boats.** A 6-DOF rigid body. The hull is a grid of 27 buoyancy columns lofted from
the same shape as the visible mesh. Each column samples the real wave surface and adds
Archimedes buoyancy plus anisotropic drag relative to the *moving* water, using wave
orbital velocity. Heave, pitch, roll, heel in turns and surfing on swells all come out
of that without scripting. Cargo, fuel, ice and bilge water from hull damage add mass,
so a loaded or leaking boat sits deeper. Hitting rocks damages the hull.

**Fish.** Twelve species, each with depth, temperature (the north is cold) and
time-of-day preferences, plus its own patchy "ground" noise field. Fishing depletes a
500 m stock grid that regrows over a couple of game days. The NPC fleet fishes the same
stocks.

**Economy.** Every port has stock levels for each fish species and each commodity.
Selling floods the market and lowers the price, which then recovers as the town eats.
Ports make some goods and want others (buy salt in Brindle Bay, sell it in Grimsholm).
Random events cause festivals, shortages and gluts. Fish loses value as it spoils, and
ice slows that down. The harbour office remembers the prices you saw on your last visit
to each port.

**NPC fleet.** Twelve rival skippers pick grounds, fish, choose the best market for
their catch and sell it, moving prices whether you're there or not. Near you they use
full physics; far away they're cheap kinematic sims that still steer around islands.

## Code map

```
src/
  core/      Game loop & clocks, input + chase camera, procedural audio, maths/noise
  ocean/     WaveModel (CPU waves), oceanShader (GLSL), Ocean (LOD grid mesh)
  env/       SkySystem (sky dome, sun/moon, fog, reflection probe), Weather (Markov patterns)
  world/     WorldData (islands, ports, terrain/seabed functions), WorldView (meshes)
  physics/   RigidBody
  boat/      Boat (buoyancy/drag/engine/rudder), BoatTypes, BoatMesh, Effects (wake/spray), NpcFleet
  fishing/   Species, FishPopulation (habitat + depletion), Fishing (gear rules), GearView
  economy/   Market (ports, prices, events), Player (hold, freshness, money, save data)
  ui/        Hud, PortMenu (harbour screens), MapView (chart)
tests/       Vitest: wave maths, boat physics, world gen, economy, fishing
```

Time runs on three clocks: real seconds (rendering), sim seconds (real × warp, which
drives physics and waves) and game hours (sim × 30 / 3600, which drives economy,
weather and spoilage). A full game day lasts 48 real minutes.

The game autosaves to `localStorage` whenever you dock and every 90 seconds.

**Golden rule:** if you change the wave formula in `WaveModel.ts`, change
`oceanShader.ts` to match. Otherwise boats will float on a sea that isn't there.
