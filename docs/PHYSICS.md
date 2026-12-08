# Diary entrance physics

When the diary slides in from the front of the desk it pushes the loose things lying there (papers, pens, eraser, phone, ...).
This note records what was wrong with that simulation, what was changed, and how it is tested.
The engine lives in [`desk-physics.js`](../desk-physics.js); `index.html` only feeds it the scene and the diary's animation curve.

## What was actually wrong (measured, not guessed)

The old step lived inside `index.html` (`physics(dt, D)`): a 2-D position-and-impulse solver. It was measured by running the real
code with the real scene at 60/30/20/10 fps and checking the result with an independent geometry library (shapely).
These are the causes, in order of how much they mattered:

1. **Items never collided with each other.** The loop only tested each item against the diary, the fixed objects and the desk edges.
   Pens, the phone, the eraser and the sheets passed straight through one another (overlaps of up to 0.4 units were recorded between items that had already moved apart).
2. **Items were only point samples.** An item was a handful of sample points with a radius, and only those points were tested
   (a 2.9-long pen had three). A corner or edge of the diary, or of a fixed object, could enter the item between two samples,
   so contact was detected late or not at all (deepest overlap with the diary: 1.0 to 2.1 units).
3. **The diary was frozen for a whole frame.** All 8 sub-steps of a frame used the diary's *final* pose, so every frame the diary
   "teleported" up to 0.09 units (0.27 at 20 fps) into whatever was in front of it, and the engine then tried to push the item out.
   Its correction was capped (`CAP .04`, `MAXC .02`), so overlaps were resolved slowly and unevenly, and at a low frame rate the
   diary could pass through thin items.
4. **The diary's velocity was a finite difference with a capped time step.** At low frame rates the diary moved by the real elapsed
   time but its velocity was divided by the capped `dt` (0.05 s), so items were hit with a velocity up to 9 u/s although the diary
   never exceeds 5.3 u/s ("excessive, unexplained momentum").
5. **Made-up escape logic instead of contact physics.** Squeezed items were helped by (a) `pickDir`/`LAT`: sideways position nudges
   chosen by a timer, (b) a velocity added along +x when "stuck", and (c) for sheets a flag that, after ~0.17 s, squashed the sheet
   to 12 % thickness and dropped it under the diary. None of these were derived from forces, masses or shapes.
6. **Friction was viscous (`v *= e^(-mu dt)`) and the same in every direction.** Items kept coasting on a decaying exponential
   instead of stopping when no longer pushed, and a pen could not roll sideways more easily than it slides along its length.
7. **Small collision-boundary errors:** the diary lock was a padded box, 0.3 longer than the real lock sideways and 0.45 wider at each end.

What the old engine did *not* need: there was no missing "continuous collision detection" bolted on elsewhere, so sub-stepping /
speculative contacts were added (they were absent, see 3), not duplicated.

## What changed

| Area | Before | Now |
|---|---|---|
| Collision shape | sample points + radius | convex hull of the sample points, rounded by the radius (capsule pen, rounded-rectangle sheet, disc sharpener). Exact-distance tested against 4000 random shape pairs |
| Pairs tested | item-diary, item-fixed, item-edge | + **item-item** (two-point face contacts, so flat faces push flat and rotate correctly) |
| Diary motion | frozen per frame | pose evaluated from the animation curve at **every sub-step** (≤ 0.02 units of travel, ≤ 1/240 s), velocity taken from the same curve |
| Tunnelling | possible | **speculative contacts**: a contact within 0.05 units may close its gap but never beyond touching |
| Contact solver | position pushes + ad-hoc impulses | sequential impulses (normal + Coulomb friction, warm-started, 10 iterations); penetration is corrected by separate pseudo-velocities that never become momentum (`BETA .25`, speed limit 1.4 u/s) |
| Restitution | 0.05 and 0.3 mixed | 0.04 diary, 0.10 otherwise, only for impacts faster than 1.2 u/s |
| Desk friction | viscous, isotropic | **Coulomb** (`mu * g`, `g = 60` u/s², `mu = old mu / 12`, 0.05 to 0.6); a pen slides along its length with 0.3 and rolls sideways with 0.05; spin friction from the item's radius of gyration |
| Contact friction | none | 0.3 (pens 0.15) between rubbing surfaces |
| Escape logic | `pickDir`, `LAT`, +x velocity, squash-under flag | **removed** |
| Jammed item | hacks | impulses are limited to what is physically needed (see below), so an impossible squeeze becomes overlap with the diary, never an explosion |
| Sheets | squashed away after 0.17 s | a sheet is a thin layer (see below); when it is squeezed between the diary and something that cannot give way, the diary rides over its edge and the sheet bends down under the cover — continuous, no teleport |
| Lock collider | 0.8 × 2.6 padded box | 0.5 × 1.74, the lock's real footprint |
| Diary start height | recomputed every frame (a resize jumped the diary) | fixed when the entrance starts |

Unchanged: the desk layout, models, materials, lighting, camera, the diary's animation curve and its target position, the plant
and organizer reactions (leaf and pen rattle still fire from impact strength).

### Rules worth knowing

- **Things that overlap at the start rest on top of each other.** The starting pile (sheets with pens lying across them, a paper
  under the mug's saucer) overlaps in plan view. Such pairs ignore each other until they have moved apart (gap > 0.03), after which
  they collide normally. Nothing is pushed apart at the start; no item is repositioned.
- **A sheet of paper is a thin layer.** Items rest on it and slide over it, it slides under them, so sheets are not obstacles for
  other items. Sheets do collide with the diary, the lock, the fixed objects and the desk edges.
- **The diary is scripted, so it cannot be stopped.** Its push is limited to the momentum needed to close the gap with the cluster
  of items it is touching (`mass of cluster × (1.25 × closing speed + 0.3)`); the immovable things are solved last. In an impossible
  squeeze the diary therefore overlaps the squeezed item a little; the desk, laptop, plant, organizer and mug are never overlapped.
  For a sheet the overlap is a ride-over: past 0.06 units of pressing the sheet stops resisting and the part under the cover is drawn
  flat on the desk, bent down at the cover's lip (`riddenBy` in `index.html`).
- **Frame stalls are fine.** The engine simulates the whole elapsed time of a frame in sub-steps (up to 400), so a background tab
  or a 1.5 s hitch cannot make the diary jump through things or hit them with a huge velocity.

## Results (whole desk, the real layout)

Measured with an independent geometry library, before → after, at 60 / 30 / 20 / 10 fps:

| | before | after |
|---|---|---|
| deepest overlap into the diary | 1.0 – 2.1 | 0.10 – 0.12 |
| deepest overlap into a fixed object | 1.25 | 0.01 |
| items past the desk edge | up to 0.58 | 0.01 |
| items moving faster than the diary (5.3 u/s) | up to 9.1 | 5.6 – 5.8 (a rotating item's corner) |
| sudden jumps between frames | 1 – 10 | 0 |
| result changes with frame rate | strongly | hardly |

Cost: about 1.3 ms per frame at 60 fps (5.8 ms at 5 fps) for the whole desk.

Scenarios that pass at every frame rate, regular and irregular: an unobstructed pen; a light item (ring); a heavier item (phone)
beside the lock; a light item pushed into a heavy one; three items pushed together; a pen trapped against the organizer; a pen
pushed to the back edge (parallel and at 45°); an eraser against the back edge beside the organizer; a sheet pushed to the edge;
a sheet with items lying on it; two sheets and two notes; the whole desk; the whole desk with frame stalls of 0.8 s and 1.5 s.

## Known limits

- In the full pile the strip between the diary's final position and the back edge (1.15 units deep) is genuinely crowded. A few
  rigid items end up pressed against each other or against the diary's edge by up to about 0.1 (0.18 between two items, and in one
  irregular-frame-time run a transient 0.3 for ~0.2 s). They stay put and stable; nothing is moved to make room.
- A long rigid item pushed **exactly end-on** (perfectly aligned with the push) between the diary and the back edge cannot turn
  sideways with the finite push the diary is allowed; it stays where it is and the diary overlaps it (limit cases `L1`, `L2` in
  the tests report 0.55 and 0.38). A real stick would buckle or the book would ride up; the engine is 2-D and the diary's path is fixed.
- Height is simulated only for **paper** (next section). Everything else stays at its original height; sheets also bend down when ridden over.

## Paper: things rest on it, and it carries them

Measured before the change: pens, the eraser and the sharpener sank up to 0.116 into the loose sheets (sheets lie at y 0.02-0.11, items at 0),
a sheet could slide out from under whatever lay on it, a loaded sheet slid exactly as far as an empty one, and each sheet's collision
outline was 0.05 smaller than its mesh on every side (now 1.25 x 1.75 + radius 0.05 = the 2.6 x 3.6 mesh).

- **Height** (`settle()`): an item's `lift` is the top of the highest sheet under any point of its outline. The sheet edge is a 0.14 ramp, so
  height changes continuously (no steps, no teleporting). A pen lying across an edge tilts (`pitch`). Sheets stacked on sheets are ordered by `y`.
- **Carrying** (`carry()`): the topmost sheet under an item's centre is its support. Between them acts Coulomb friction (item `mc`), solved
  like the other contacts: it sticks while it can and slides when it cannot, and the reaction acts on the sheet (translation and spin).
  An item on paper no longer feels the desk; a loaded sheet grips the desk harder (its load adds to its weight).
- **Not blocking**: a sheet is never an obstacle to items. Real paper slides under a pen or an eraser and lifts it onto its surface, so sheet-item
  contacts stay off. (Fixed objects and the diary still collide with sheets as before.)
- The page flattens a sheet's mesh around what lies on it (`riddenBy` in `index.html`), so curl and ripples never poke through an item.

Limits: sheets have collision thickness (0.006 top face) but no visible edge thickness; a sheet jerked suddenly by the diary leaves items
sliding back relative to it (about 0.6-1.0 over 3.8 of travel in the test), which is the friction limit, not a bug; the stack keeps the
original small y offsets between sheets; physics only runs during the entrance, so there is no interactive pushing.

`node tools/physics-tests/paper-tests.js [path-to-engine]` runs the paper scenarios (run it on the original engine to see the baseline).

## Testing

`tools/physics-tests/` (Node 18+, Python 3 with `shapely`):

```
sh tools/physics-tests/run-tests.sh
```

- `geo_gen.js` + `geo_check.py`: 4000 random shape pairs, contact gap and normal compared with exact distances.
- `run_scen.js` + `check_scen.py`: the scenarios above at 15, 30 and 60 fps and with irregular frame times, checked for overlap with
  the diary, fixed objects, other items and the desk edge, speed limits, sudden jumps, items moving before anything touches them,
  and coming to rest.
- `node_sim.js` runs the real engine on the real scene without a browser (it matches the in-page run to ~2 mm).
- `dump-scene.py` re-captures `scene.json` from the page after the layout changes.

Tuning knobs are constants at the top of `create()` in `desk-physics.js` (`G`, `TRAVEL`, `HMAX`, `MARGIN`, `BETA`, `CORR`, `ITER`,
`RIDE`) and the friction block in `setup()`.
