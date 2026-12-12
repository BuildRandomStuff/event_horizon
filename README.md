# EVENT HORIZON: THE LAST OBSERVATORY

A hard-science space exploration and engineering game that runs in the browser, on desktop and in WebXR headsets.

**▶ Play in your browser: https://buildrandomstuff.github.io/event_horizon/**

Every push to `main` rebuilds the site with `.github/workflows/pages.yml`. The link only works once the repository is set up for it, which you do once: Settings → Pages → Build and deployment → Source: **GitHub Actions**. The hosted copy is the full single-player game, VR included. Multiplayer and free-form conversation with ELIAS need the server below.

It is the year 2479. You are an independent scientist aboard the research vessel *Asterion*, with ELIAS, a robot science officer. Pulsars across the Kepler Reach have started keeping bad time. The Survey Authority calls the events glitches. ELIAS isn't sure they are.

You find out what is happening by doing science: observe, analyse, propose hypotheses (which can be wrong) and test them against data. The answer is out there, a few hundred light-years away, and it is on a clock.

There are no weapons on the Asterion.

```
npm install
npm run dev          # play at http://localhost:5173
npm test             # 63 tests: physics, the anomaly model, ASTRA, the full campaign, guided play and free-play exploration
npm run server       # optional shared-universe server on :8787
npm start            # build the client and serve it plus multiplayer on :8787
```

Requires Node 20+ and a browser with WebGL2. For VR you need a WebXR browser (Quest Browser, or Chrome with a PC headset), served over HTTPS or from localhost.

## What's in the game

| System | What exists |
|---|---|
| **Galaxy** | A deterministic procedural galaxy (seed 2479) with realistic stellar density, an initial mass function and stellar evolution: main sequence, giants, white dwarfs, neutron stars and black holes. Planetary systems obey Kepler's laws with self-consistent planet physics (equilibrium temperature, atmospheres, tidal locking, landability). Twenty-three hand-placed anchor systems carry the story: stations, pulsars, a magnetar, an X-ray binary, a planetary nebula, a hypervelocity star, a rogue planet, an emission nebula and the dark Veil cloud. |
| **Ship** | A grid-based ship designer with 47 components. Power, heat (with T⁴ radiative rejection), structure, propellant and Δv, radiation shielding and part reliability (MTBF, wear, failures) are all simulated. Refits happen at shipyards with real material costs. In-system travel uses Hohmann or brachistochrone transfers; interstellar travel uses a metric drive with charge time, heat and range. |
| **Interior** | The walkable interior is generated from the modules you fit: bridge, observatory dome, lab, computer core, habitat, fabricator, airlock, hangar and engineering. Consoles show live data and open the matching panels. ELIAS walks the corridors to wherever his task is. |
| **Science** | Ten instruments: imaging, photometer, spectrometer, magnetometer, radio, X-ray, radiation, gravimeter, atmosphere and seismic. Each has noise, integration time and calibration drift. There are 14 analyses, including timing residuals, coincidence tests, antenna-pattern fits, dispersion checks, chirp fits, localisation and ringdown. Seventeen hypothesis templates are tested against evidence and can be confirmed, refuted or contested. A persistent database holds your measurements, notes, samples and discoveries. |
| **Programming** | ASTRA is a small scripting language with functions, closures, lists, maps and loops. A visual block editor compiles to readable ASTRA. Programs run in game time on the ship or on any installation, and they can observe, wait, analyse, query the database, report and raise alerts. |
| **Field work** | Land on airless and atmospheric worlds where lander Δv, gravity and heat shielding allow it. Walk procedural terrain lit by the local star at the correct time of day, with a headlamp at night, and collect rock, regolith, ice and air samples. Deploy probes, rovers, weather stations, seismic networks, pulsar timing arrays, strain monitors, relays and surface labs. Each installation is a programmable device. |
| **ELIAS** | ELIAS has memory, mood, rapport and trust, and he comments on context: where you are, what's broken, what you just found. He explains the physics on request, takes tasks (repairs, calibration), and his lattice "sync faults" are part of the mystery. His arc is fixed: he dies, permanently, during the climax, leaving an archive and a final message. |
| **Story** | The campaign has five acts, 12 chapters and 51 objectives, ending with a definitive conclusion. The universe stays open afterwards, and side contracts keep coming. |
| **Rendering** | three.js / WebGL2 with a floating origin and a logarithmic depth buffer, so a 4 m corridor and a 280-light-year sky share one scene. Effects include Rayleigh and Mie atmospheric scattering, raymarched nebulae, the Milky Way with dust lanes, limb-darkened granulated stars, a Keplerian accretion disk with Doppler beaming, gravitational lensing with photon ring and shadow, bloom and ACES tone mapping. Four quality tiers range from low (standalone VR, integrated GPUs) to ultra. |
| **Audio** | Procedural WebAudio: ship hum and air handling inside, wind scaled by pressure on surfaces, drive whine, engine rumble, and gravitational-wave bursts sonified as chirps. Music is selective: short generative cues for arrivals, chapters, discoveries, the merger, a death and the ending, and nothing looping in the background. ELIAS can optionally speak through browser speech synthesis. |
| **VR** | WebXR at real scale, inside the ship or on a surface. Controller rays work the consoles, the trigger teleports, the left stick walks and the right stick snap-turns. Consoles open on a floating board with working buttons, and subtitles appear in view. |
| **Multiplayer** | Optional. Everyone on a server shares one universe, sees each other's ships in the same system, chats, forms organisations, and publishes discoveries into a shared database. First discoverers get credit, and each hypothesis shows a network consensus (how many confirmed or refuted it). |
| **ELIAS, free-form** | Optional. If the server has Anthropic credentials, a "Say anything" box sends your words to Claude with ELIAS' persona and the current game context. Without credentials, the built-in dialogue is used. |

## Two ways to play

**Campaign.** The story, guided one step at a time. There is always exactly one next thing to do, shown at the bottom of the screen; press **Space** (or click it) to do it: take a spectrum, jump to the next observatory, run the analysis, put forward an explanation. Every character talks to you in the dialogue box at the bottom. There are no windows, notices or pop-ups, and the checklist on the right shows where you are in the chapter. When the story ends, the game turns into free play.

**Free play.** An open survival-exploration game. You start on foot on a living world with your small ship, the *Wren*, parked beside you and the Asterion in orbit overhead. ELIAS talks to you over the radio.

- **Explore on foot.** Walk, run and jetpack across endless streamed terrain. Every world in the galaxy can be visited. Its plants, animals, minerals, weather, day length and hazards follow from its real temperature, pressure, gravity and star.
- **Mine and catalogue.** The Prospector mines plants, rocks and ore (hold the left button). Analysing something (hold the right button) catalogues it and pays credits. Name the species you find, and survey a whole world for a bonus. A pulse scan (`C`) marks resources nearby. Beacons, supply caches, crashed probes, shelters and strange resonance pillars hold salvage and recovered logs.
- **Survive.** Life support drains wherever you can't breathe, and hazard protection drains in cold, heat, radiation and corrosive air. Recharge with oxygen and lithium you mine, climb into the Wren, or find a shelter. Storms roll in on stormy worlds, some animals bite, falls hurt, and if you go down you lose part of your cargo.
- **Fly anywhere.** Board the Wren, take off and fly. Climb out of the atmosphere into space without a loading screen, and drop into any world's atmosphere to land wherever you like. In space you can cruise between worlds, mine asteroids and skim gas giants for fuel.
- **Build up.** Refine what you mine (water into oxygen and hydrogen, heavy water into deuterium, helium-3 and deuterium into jump cells). Upgrade your suit, the Prospector and the Wren. Trade at each system's station, and dock with the Asterion to repair for free and upgrade the drive.
- **Travel between stars.** From the galaxy map (`M`), pick a star in range and jump, using one jump cell. A field guide on screen walks you through the first loop, from your first scan to your first jump.

Free play starts from the title screen, and the campaign turns into it when the story ends. The two modes keep separate saves, so you can explore without losing your place in the story.

## Controls

**Campaign**

| Key | Action |
|---|---|
| `Space` or `Enter` | Continue: show the next line, or do the next thing |
| Drag · scroll | Look around · zoom |
| `V` | Inside or outside the ship |
| `WASD` | Walk (inside the ship) |
| `T` | Talk to ELIAS |
| `1` `2` `3` | Pick an answer when you're asked something |
| `Esc` | Menu |

**Free play**

| Key | Action |
|---|---|
| Click | Take the mouse (pointer lock). `Esc` releases it; `Esc` again opens the menu |
| Mouse | Look, or steer the Wren |
| `W` `A` `S` `D` · `Shift` · `Space` | Walk · run · jump (hold `Space` in the air for the jetpack) |
| Left mouse (hold) | Mine with the Prospector; stun an animal |
| Right mouse (hold) | Analyse and catalogue a plant, animal or mineral |
| `C` | Pulse scan |
| `E` | Use: read a beacon, open a cache, board or leave the Wren, land, dock |
| `R` | Recharge life support, hazard protection, the Prospector and the Wren from your cargo |
| `Tab` | Pack, refining, upgrades, survey log and guide |
| `M` | Galaxy map and jumps |
| In the Wren | `W`/`S` throttle, `Shift` boost, `A`/`D` turn, `Space`/`Q` hover up and down; climb high enough and you reach space |
| In space | `W`/`S` throttle, `Shift` boost, `A`/`D` roll, `Space` toggles the cruise drive, left mouse mines asteroids |
| `F5` · `Esc` | Save · menu |

In VR, press either grip button to continue the campaign. Point and pull the trigger to use things; the left stick walks and the right stick turns. Free play is mouse and keyboard only for now: it does not support VR or touch screens.

The game autosaves to `localStorage` every minute and when you leave. Settings → Game can export and import save files. Settings → Audio can read everyone's lines aloud with the browser's built-in voices.

## Running a shared universe

```
npm start                       # builds, then serves the game and multiplayer on :8787
PORT=9000 SEED=2479 npm start   # other port or seed
```

Players open the server's URL and connect in Settings → Multiplayer. State lives in `data/universe.json`.

The server has no accounts or authentication. Names are first come, first served, and published data is trusted. Run it for people you know, not on the open internet.

### Optional: free-form ELIAS

```
ant auth login        # or: export ANTHROPIC_API_KEY=...
ELIAS_LLM=on npm start
```

With credentials, `POST /api/elias` answers with Claude (`claude-opus-5-5`, low effort, the persona prompt cached). Server-side refusal fallback is turned on, so a declined reply is retried on a suitable model. Each IP is rate limited to roughly three requests a minute after a burst of 12. Set `ELIAS_LLM=off` to disable it. ELIAS is told what the player has learned so far and instructed not to reveal later plot; that is a prompt instruction, not a guarantee.

## Layout

```
src/core          units, vectors, seeded RNG, event bus
src/astro         stellar physics, orbits, planets, galaxy, anchors, the anomaly model
src/ship          components, design validation, power/heat/structure/reliability sim
src/science       instruments, timing, analyses, hypotheses
src/programming   ASTRA lexer/parser/interpreter, runner, blocks
src/elias         ELIAS state, memory and dialogue
src/story         campaign chapters, the director that picks the next guided step, contracts, pacing
src/game          Game (the simulation API everything else calls), state, travel, installations
src/render        renderer, shaders, space/interior/surface/map views, ship and ELIAS models
src/explore       free play: worlds, terrain, flora and fauna, survival, mining, crafting, flight, jumps, and its renderer and HUD
src/ui            HUD, dialogue box, panels and menus
src/audio         procedural audio
src/xr            WebXR controls
src/net           multiplayer client, remote ELIAS
server            HTTP + WebSocket server, ELIAS endpoint
tests             vitest suites, including full campaign playthroughs (scripted, and with the one action button)
docs/DESIGN.md    story bible, systems and the scientific liberties taken
```

The simulation (`src/game`, `src/astro`, `src/science` and the rest) has no rendering dependencies and runs headless in tests. The renderer and UI read from it and call its actions; they never change simulation state directly.

## Scope against the original specification

The specification describes a large commercial production. This repository is a complete, playable implementation of its core, built by one agent in one session. These are the main differences:

- **Length.** The campaign is a full five-act arc with an ending, but it is far shorter than the 70–100 hours the specification asks for. Play time has not been measured. Most of it comes from the science loop and travel, not from a large volume of authored content.
- **Visuals.** Everything is procedural shaders and primitive geometry, with no authored art, textures or models. It is atmospheric, not photoreal. Lensing is a screen-space point-lens approximation, not a geodesic ray tracer.
- **Voice and music.** There is no recorded voice acting or composed score: voice comes from the browser's speech synthesiser and music is generative.
- **Not tested on real hardware.** VR is implemented against the WebXR API but has not been tried on a physical headset. All visual testing was headless with software rendering, so frame rates on real GPUs are unmeasured.
- **Multiplayer.** This is a small trusted-group server, not a scalable, authenticated MMO backend. Other ships are shown as simple hulls.
- **Untested combinations.** Many ship designs and system combinations are untested, so balance will need tuning.

## Licence

Unlicensed (all rights reserved) until the owner chooses a licence.
