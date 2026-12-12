# EVENT HORIZON: THE LAST OBSERVATORY — design

## 1. Pillars

1. **You are a scientist, not a soldier.** Progress comes from measurements, analyses and arguments. There is no combat.
2. **The universe is physically consistent.** Stars evolve, orbits are Keplerian, ships obey the rocket equation and radiate their heat. The central mystery is modelled from physics; it is not scripted on top of the world.
3. **Hypotheses can be wrong.** The game never tells you the answer. You propose explanations, and the evidence confirms, refutes or contests them. Several plausible wrong answers are built in and have to be ruled out.
4. **ELIAS is a crewmate, not a menu.** He remembers, worries, explains, works and walks the ship. His arc is fixed and it ends.
5. **Scale is felt.** One floating-origin scene runs from a 4 m corridor to a sky 280 light-years deep. Travel takes days in-system and charge hours between stars.

## 2. Story bible

### Setting

In 2479 the **Kepler Reach** is a bubble of human settlement about 300 ly across, linked by metric-drive ships. It is administered from **Halcyon Station** (Tamsin system) by the **Survey Authority** under Director **Mireille Abara**.

Several observatories run pulsar-timing programmes, mainly to navigate and keep time:
- Halcyon;
- the **Varga Deep Field Observatory** at Ilmari;
- the **Okonkwo Radio Array** at Pell's Rest;
- **Meridian** at Ostrava Reach;
- **Thorne Waystation** at Ashfall.

For a year, all of them have reported "glitches".

### The truth (spoilers)

A supermassive black-hole binary of 1.1 and 0.7 million solar masses, nicknamed **the Choir**, lies inside the **Veil**, a dark molecular cloud about 280 ly from Halcyon.

About 2,900 years ago a third body pumped the binary to an eccentricity of about 0.9. That third body was ejected, and the hypervelocity star **Kestrel** is part of the debris. Each periapsis passage emits a gravitational-wave burst with memory. Wherever the burst passes, it shifts the arrival times of every pulsar seen from that place at once. The size and sign of each shift follow the quadrupolar antenna pattern.

The bursts grow more frequent as the binary inspirals. An observatory nearer the source sees a later stage of the inspiral, so its burst period is shorter. Comparing chirps across observatories localises the source.

**ELIAS' lattice** is a cryogenic optical-lattice clock array. It is a sensitive gravitational-wave detector, though nobody intended that. His "sync faults" are the bursts.

### Acts

| Act | Chapters | Beat |
|---|---|---|
| I | Commissioning · Nonsense from Halcyon · A Second Opinion | Learn the instruments. The Halcyon archive shows timing events. Ilmari sees the same events at the same moment, which rules out glitches inside the pulsars. |
| II | The Shape of Coincidence · Meridian · A Rising Tone | Opposite signs in different pulsars, and no frequency dependence, so it is not plasma. One observatory's real clock fault is separated from the signal. Conclusion: gravitational-wave bursts. A chirp fit gives a time to merger. ELIAS' faults turn out to be bursts. |
| III | Triangulation · The Dark Cloud · The Runaway | Time-difference-of-arrival localisation points into the Veil, and the X-ray binary Corwin X-1 is ruled out. Stellar radial velocities around the Veil weigh a hidden mass of millions of suns. Kestrel's back-traced path tells the history. |
| IV | Two Voices · I Was the Instrument | Inside the Veil: periapsis X-ray flares, a compact radio core, a binary. ELIAS confirms that he is a detector. The player builds a monitor and holds station for the merger. During the merger the drive decouples and an accretion flare follows. ELIAS takes the drive manually through peak strain, records the merger and dies. |
| V | Ringdown | Open his archive and final message, fit the ringdown (remnant mass and spin), and file the report at Halcyon. The universe stays open. |

### ELIAS

ELIAS was built for the defunded Ashfall timing programme and spent decades in storage. He is curious, precise, warm and dry.

- **State:** mood, rapport, trust, memories (weighted and tagged), an archive he writes at act ends, a sync-fault log and a task queue.
- **Dialogue:** topics adapt to context (status, here, advice, anomaly, you, feel, memory, faults, explain, thanks), and he volunteers comments on events.
- **Death:** permanent. The cradle keeps his body with a dark visor. His archive and final message can be read, and restoration attempts fail, with dialogue to match.

## 3. Systems

### Two modes

The **campaign** is guided. `src/story/director.ts` looks at the current objective and the real state of the world (what has been measured, analysed and proposed, where the ship is) and offers exactly one next step. The player takes it with one button (Space, a click, or the VR grip). Steps call the same `Game` actions the free-play consoles use: jumps, docking, observations, analyses, hypotheses. The science is still done for real; the director only decides the order. Jumps and docking are cinematic: the drive is charged and the ship goes, without the in-system transfer planning that free play exposes. All text arrives as dialogue. Story letters are split into short spoken lines, ELIAS' reactions are dropped when the queue is busy, and nothing opens a window by itself. The one choice in the story, at the merger, appears as answers under ELIAS' question. A test (`tests/director.test.ts`) plays the whole story by pressing the button about sixty times.

**Free play** starts with everything unlocked and no objectives: a menu to jump anywhere instantly, orbit or land on any world with a surface, refill the ship and skip time, plus every console in a labelled dock. Fuel, power, parts and credits never run out unless that is switched off. The campaign turns into free play when it ends; the two modes keep separate save slots.

### Simulation core

The `Game` class owns the state (`GameState`, which is JSON-serialisable and versioned) and exposes actions. Each action returns `{ok, reason}`. Time warp runs from ×1 to ×1M; `maxWarp()` caps it near events, and `waitTo()` skips ahead. Sub-systems communicate through the `EventBus`.

### Galaxy

- Stars are placed per 10 ly cell with a realistic local density. Masses come from a Kroupa initial mass function and ages are uniform. Evolution is calculated, not tabulated by hand, and produces giants, white dwarfs, neutron stars and black holes.
- Planets form by orbital spacing rules and frost lines. Equilibrium temperature, greenhouse warming and atmospheric retention determine conditions. Habitability and biosignatures are rare.
- Anchors override procedural cells at their positions. Nebulae are density fields used both for rendering and for extinction.

### Ship

Ships are designed on a grid (4 m cells) with 47 components across twelve categories. Validation checks connectivity, required modules, structural margin and thermal balance.

The per-tick simulation covers:
- power generation, storage and load shedding;
- heat in, and radiative rejection that scales with T⁴, with thermal runaway at high temperature;
- radiation dose with shelter rooms;
- part wear and failure (MTBF) and repair using spares.

Travel works on three levels:
- Hohmann transfers on chemical propellant.
- Brachistochrone transfers on the fusion torch. Δv comes from the rocket equation using actual propellant mass.
- Metric-drive jumps between stars, which need charge energy, generate heat and have a range that scales with mass.

### Science

- **Measurements** come from instrument physics: signal-to-noise depends on aperture, integration time, distance and calibration drift.
- **Timing series** are generated from the anomaly model: pulsar spin-down plus the Earth term and the pulsar term of each burst that has reached that point, plus noise and real glitches. SGR K1 glitches on its own; Meridian has a genuine clock fault.
- **Analyses** turn measurements into derived results with uncertainties. Some answer the story directly, such as coincidence, sign mixing, achromaticity, chirp fit, TDOA localisation, virial mass and ringdown. Others are general, such as radius from luminosity and temperature, or composition.
- **Hypotheses** come from 17 templates, and each states what evidence would support or refute it. Status moves from proposed to supported or contested, then confirmed or refuted. Several templates are deliberately wrong turns: intrinsic glitches, plasma, clock error, and Corwin X-1 as the source.

### ASTRA

ASTRA is a small dynamically typed language with `let`, `fn` and closures, `if`/`while`/`for … in`, lists, maps, `break`/`continue` and `return`.

Device actions such as `observe`, `wait` and `analyze` suspend the program and resume it in game time, so a program can monitor a pulsar for a year at time warp. Each frame has an instruction budget, which stops runaway loops from freezing the game. Visual blocks compile to readable ASTRA.

### Rendering

- **Camera and depth:** a floating origin keeps the camera at (0,0,0) with every object placed at a float64 position minus the camera position, and the depth buffer is logarithmic.
- **Space view:** the sky has a Milky Way band and nebulae raymarched in ly coordinates around the ship. Stars have limb darkening and granulation. Planets have bands, continents, clouds and twilight on the terminator, with single-scattering atmospheres. Rings cast planet shadows. Accretion disks follow T ∝ r^(−3/4) with D³ Doppler beaming.
- **Lensing** is a post-process: the Einstein radius √(2 r_s / D), plus a shadow and a photon ring.
- **Interior:** generated from the design's pressurised modules, with consoles whose canvas screens show live data.
- **Surface:** procedural terrain shaped by body type (craters on airless bodies, flattening under pressure, lava on hot worlds), the local solar angle and a headlamp at night.
- **Galaxy map:** its own scene, in ly.

## 4. Scientific liberties

These are deliberate departures from known physics, made for the story or for playability.

1. **Faster-than-light travel.** The metric drive is speculative. It is constrained to feel like engineering: charge energy, waste heat, a mass-dependent range, and failure in strongly curved spacetime.
2. **Inspiral timescale.** The burst period follows P ∝ τ^(3/8), and the time to merger is about 300 years when the period is 30 days. Peters' formula for these masses gives about 650,000 years for a circular orbit, falling to a few thousand years at e ≈ 0.9 because of the (1 − e²)^(7/2) enhancement. The game compresses this by a further factor of several. Eccentricity is also held fixed instead of decaying as the orbit circularises.
3. **Merger pacing guard** (`mergerPacing` in `src/story/campaign.ts`). The merger is an absolute event in game time, but players progress at very different speeds.
   - If you haven't reached the Choir within 40 days of the merger, it is postponed so that it can't happen without you.
   - When you first arrive, the merger is moved to between 30 and 120 days out.
   - Both rules are invisible in normal play and keep the climax playable.
4. **Burst sizes.** Burst strain uses the physical estimate h ≈ 4Gμv_p² / (c⁴D). This gives about 10⁻¹¹ at Halcyon, which means microsecond-scale timing shifts. These are large but plausible for pulsar timing. Their visibility in a single archive is generous.
5. **ELIAS' lattice.** An optical-lattice clock array reading out strain directly is speculative. Its sensitivity is set where the story needs it.
6. **Kestrel's speed** (about 9,000 km/s) is at the extreme end of what three-body slingshots around supermassive black holes can produce.
7. **Lensing** is a thin point-lens screen-space effect, not a full geodesic render. It is still correct in where it appears and how large it is.

## 5. Multiplayer model

The server is authoritative only for shared science: first discoverers, verdicts and consensus. It also handles presence, chat and organisations. Each client simulates its own ship and time, so players are in the same universe but not at the same moment. This is deliberate: time warp and shared real-time play don't mix. Presence shows where others are on their own timelines. There are no accounts and no authentication, so run it for trusted groups.

## 6. Accessibility and scale

- Four graphics tiers, chosen automatically and adjustable.
- Every line of dialogue is on screen with the speaker's name; optional speech synthesis with a voice per character.
- The campaign needs one button. Mouse look is drag-to-look everywhere (no pointer lock), with sensitivity and invert-Y settings.
- In free play every action is available from panels as well as from walking to consoles.
- Responsive layout down to phone width.
- In VR, the grip button continues the campaign, captions follow your view, and in free play every console is usable from the floating board.
