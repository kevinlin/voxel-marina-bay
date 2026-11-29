# Acceptance gate for the voxel Marina Bay demolition game.
#
# Executable counterpart: e2e/demolition.spec.ts (Playwright). Every scenario below has one test with the same ID in its
# title and as a tag, and its test.step titles repeat the step text below. Human-operator procedure: e2e/QA.md.
#
# Everything is driven through window.__marina (src/types.ts), except MB-12 (the controls panel is DOM) and MB-14 (real
# keyboard, wheel and mouse input under pointer lock). Coordinates: metres, Y up, x east, z south (north is -z).
# Collapse correctness is checked with advance() (fixed 1/60 s steps, no timing). Timing is checked only on real frames.
# Each scenario starts from a fresh page load, so scenarios are independent. Scenarios that load again (MB-12 reloads,
# MB-13 opens a second page, MB-14 loads with ?cam=) say so in their steps.
# Frame-time percentiles are nearest-rank over the newest frames of frameTimes() that cover the 10 s window.
# MB-10 to MB-14 cover the PBR textures, the four new tools of the six-slot belt and the controls panel. Each ID is exactly
# one Playwright test (MB-10 runs its four tools inside that one test), so the gate has 15 IDs: MB-01 to MB-09, MB-04b, MB-10 to MB-14.

@marina-bay
Feature: Players knock down a breakable Marina Bay Sands inside a static Marina Bay skyline

  Background:
    Given a fresh page load of the production build in headed Chrome

  @MB-01
  Scenario: MB-01 Ready within 15 s with zone and backdrop uploaded and no console errors
    When the game reports ready
    Then readyAt is at most 15000 ms
    And the driver's own clock saw ready within 1500 ms of readyAt
    And stats().zoneDrawCalls is greater than 0
    And the backdrop tiles loaded equal the tiles expected, and at least one tile is expected
    And no console errors were logged up to 2 s after ready

  @MB-02
  Scenario: MB-02 Start screen shows the OpenStreetMap credit and the fan-made disclaimer
    Then the start screen shows "© OpenStreetMap contributors"
    And the start screen shows "Fan-made. Not affiliated with Marina Bay Sands."

  @MB-03
  Scenario: MB-03 A rocket at a T1 leg destroys voxels and changes the grid
    Given the game is ready
    And the destroyed count and the grid hash are recorded
    When a rocket is fired at the west leg of T1 from 25 m outside it
    And the simulation advances until stats().destroyed increases (at most 15 s)
    Then stats().destroyed increased
    And gridHash() changed

  @MB-04
  Scenario: MB-04 Cutting both T1 legs with rings of 8 charges drops the tower and separates the SkyPark
    Given the game is ready
    And T1 stands: trackedTop('T1') is above 60 m and deckVoxelsAbove('T1') is greater than 0
    When a ring of 8 charges is placed on each of the west and east legs of T1
    And the charges are detonated and the simulation advances 20 s
    Then trackedTop('T1') is below 60 m
    And trackedTop('T1') is lower than before the detonation
    And deckVoxelsAbove('T1') is 0

  @MB-04b
  Scenario: MB-04b Cutting one T1 leg with a ring of 8 charges topples the tower
    # With one leg cut, the uncut leg's stump may stay standing up to the legs' join (about 84 m), and a fallen chunk
    # may come to rest on it. The tower has toppled when its roof section is down and nothing of T1 stands above the join.
    Given the game is ready
    And T1 stands: trackedTop('T1') is above 60 m
    When a ring of 8 charges is placed on the west leg of T1 only
    And the charges are detonated and the simulation advances 25 s
    Then roofTop('T1') is below 60 m: the roof section has come down
    And standingTop('T1') is below 90 m, the legs' join height: no standing T1 structure remains above the join

  @MB-05
  Scenario: MB-05 T1 falls toward T2 and smashes it with no tool used on T2
    # A tower tips toward the side that loses its support (the notch in tree felling), so the charges facing T2 go first.
    # The tower row is rotated about 24 degrees, so "facing T2" is computed from geometry, never from the sign of normal z:
    # T1->T2 is the horizontal vector between the centroids of the T1 and T2 leg rings (legRing only reads geometry).
    # No charge is placed on and no rocket is fired at T2.
    Given the game is ready
    And the T2 voxel count and stats().impactCarves are recorded
    And the T1->T2 direction is the horizontal vector from the centroid of the T1 leg rings to the centroid of the T2 leg rings (read-only: nothing is placed on or fired at T2)
    And the T1 charges of rings of 8 on both legs are split into those facing T2 (outward normal with a positive horizontal dot product with that direction) and the rest
    When the T1 charges facing T2 are placed and detonated
    And the remaining T1 charges are placed and detonated 1 s of simulated time later
    And the simulation advances until T2 has lost voxels and impactCarves has risen (at most 45 s)
    Then stats().impactCarves is greater than 0
    And towerVoxels('T2') is lower than before

  @MB-06
  Scenario: MB-06 A rocket at the Esplanade hits the static backdrop and leaves the grid untouched
    Given the game is ready
    And the grid hash and the explosion count are recorded
    When a rocket is fired at the Esplanade (lat 1.2897, lon 103.8553)
    And the simulation advances until stats().explosions increases (at most 60 s), then 2 s more
    Then lastHit().backdrop is true
    And the hit point is within 200 m of the Esplanade
    And stats().explosions increased
    And gridHash() is unchanged
    And no console errors were logged

  @MB-07
  Scenario: MB-07 R mid-collapse restores the bay exactly and no stale reply revives state
    Given the game is ready
    And the initial grid hash and tower voxel counts are recorded
    When a ring of 8 charges is placed on each T1 leg and detonated, and the simulation advances until stats().bodies is above 0 (at most 30 s)
    Then the collapse is under way: stats().bodies is above 0 and gridHash() differs from the initial hash
    When reset() is called mid-collapse
    Then gridHash() equals the initial hash
    And stats().bodies is 0
    And every tower has its initial voxel count
    When the simulation advances 2 s
    Then gridHash() still equals the initial hash
    And stats().bodies is still 0
    When rings of 8 charges are placed on each T1 leg again, and detonate() and reset() are called in the same task
    And the simulation advances 2 s
    Then gridHash() equals the initial hash and stats().bodies is 0

  @MB-08 @timing
  Scenario: MB-08 Real-time collapse of T1 holds the frame budget for 10 s
    Given the game is ready
    And the player has clicked "Click to play"
    And the game has idled for 2 s
    And the textures are bound and at least 60 frames have been drawn with them
    And a ring of 8 charges is placed on each of the west and east legs of T1
    When the charges are detonated and real frames are recorded for 10 s
    And the machine and the Chrome version are recorded in the test output
    Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length
    And the detonation destroyed voxels
    And p50 of the window is at most 33.3 ms
    And p95 of the window is at most 50 ms
    And max of the window is at most 250 ms

  @MB-09 @timing
  Scenario: MB-09 Idle in the zone holds 60 fps for 10 s
    Given the game is ready
    And the player has clicked "Click to play"
    And the game has idled for 2 s
    And the textures are bound and at least 60 frames have been drawn with them
    When real frames are recorded for 10 s with the player idle in the zone
    And the machine and the Chrome version are recorded in the test output
    Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length
    And p50 of the window is at most 16.9 ms
    And p95 of the window is at most 20 ms

  @MB-10
  Scenario: MB-10 Satchel, air strike, cannon and meteor each destroy voxels and raise the bill
    # Each tool is used through useTool(tool, from, dir), the hook's entry for a left click with that tool selected, on a bay
    # that has just been reset, so what one tool took out does not count for the next. The steps after the ring are repeated
    # for each tool in this order, all on the one page loaded above: satchel, airstrike, cannon, meteor. The satchel is
    # thrown in an arc, so it starts 6 m from the leg and cannot fall short; the other three start 25 m out like MB-03.
    Given the game is ready
    And the west leg ring of T1 is read: it gives every shot its line, straight at the leg at ring height
    When reset() is called and the destroyed count and the bill are recorded
    And the tool is used through useTool at the west leg of T1 from its standoff (6 m for the satchel, which is thrown in an arc; 25 m for the others)
    And the simulation advances until stats().destroyed and stats().bill have both risen (at most 15 s)
    Then stats().destroyed increased
    And stats().bill increased

  @MB-11
  Scenario: MB-11 A cannon bore through a T1 leg at ring height clears the first and last solid cells on its line without a collapse
    # At ring height a T1 leg is hollow: two skins about 1 m thick, about 12 m apart. One bore of 2.4 m cannot fail it, so any
    # removal beyond the bore, or a body, would mean the leg collapsed. The far face is found from the ring (the ring point
    # whose outward normal runs along the shot), so the scan covers this leg only and not the legs and buildings behind it.
    Given the game is ready
    And the shot line starts 25 m outside the west leg of T1 at ring height and runs straight at the leg, and the far face of the leg is found from the ring
    And the first and last solid cells along the shot line are found with voxelAt, sampled every 0.25 m from the start of the line to just past the leg's far face
    And stats().bodies and towerVoxels('T1') are recorded
    When the cannon is used through useTool along the shot line
    And the simulation advances until the carve reply has been applied and both cells read 0 (at most 5 s)
    Then the first solid cell reads 0
    And the last solid cell reads 0
    And stats().bodies did not increase
    And towerVoxels('T1') dropped by less than 2000

  @MB-12
  Scenario: MB-12 H toggles the controls panel during play, the state survives a reload, and the panel lists the arrow keys and C
    # The panel is the one <details> with a "Controls" <summary>. "During play" means "Click to play" was clicked and the
    # browser granted pointer lock. The state is read from its `open` property. Persistence is checked in both directions,
    # so it does not matter which state is the default: closed survives a reload, then open survives a reload.
    And the player has clicked "Click to play" and holds pointer lock
    When the player presses H
    Then the controls panel has toggled
    When the player presses H again
    Then the controls panel has toggled back
    When the controls panel is open
    Then the panel lists the arrow keys
    And the panel lists C
    When the player closes the panel with H and the page is reloaded and the player clicks "Click to play" again
    Then the controls panel is still closed
    When the player opens the panel with H and the page is reloaded and the player clicks "Click to play" again
    Then the controls panel is still open

  @MB-13
  Scenario: MB-13 Textures bind within 15 s and survive R without GPU growth, and a missing /tex/ leaves a playable game
    # The 15 s are measured on the page's own navigation clock (performance.now() since navigation start), not from ready.
    # The three materials are the zone, the backdrop and the debris. gpuTextures is renderer.info.memory.textures.
    # The second page runs in the same browser; its console errors are its own business (the browser logs each 404 as one).
    When the game reports a final texture state, "bound" or "failed"
    Then textures().state is "bound"
    And that was at most 15000 ms after navigation start
    And the game is ready
    And 60 frames have been drawn with the textures
    And textures().boundMaterials is 3
    And no console errors were logged
    And gpuTextures is recorded as the baseline
    When reset() is called (1 of 3) and 30 frames are drawn
    Then textures().state is "bound" and gpuTextures equals the baseline (after reset 1 of 3)
    When reset() is called (2 of 3) and 30 frames are drawn
    Then textures().state is "bound" and gpuTextures equals the baseline (after reset 2 of 3)
    When reset() is called (3 of 3) and 30 frames are drawn
    Then textures().state is "bound" and gpuTextures equals the baseline (after reset 3 of 3)
    And still no console errors were logged
    Given a second page where every request under /tex/ is answered 404
    When the second page loads
    Then the game reaches ready
    And the game reports a final texture state
    And textures().state is "failed"
    And the 404 route answered at least one request under /tex/
    When the destroyed count is recorded and a rocket is fired at the west leg of T1 from 25 m outside it
    And the simulation advances until stats().destroyed increases (at most 15 s)
    Then stats().destroyed increased

  @MB-14
  Scenario: MB-14 Real keys, wheel and click select a satchel and throw it at the ground ahead under pointer lock
    # Real input only: Playwright's keyboard and mouse, no hook call changes the tool or throws the satchel. One wheel step is
    # 50 px of delta (plan, Task 6), and the page's own record of the wheel delta it received is attached to the test. The
    # pointer is not moved after the lock (a move would turn the camera). The first load only reads the leg ring; the page is
    # then loaded again with ?cam=eyeX,eyeY,eyeZ,targetX,targetY,targetZ: the eye stands 10 m out from the foot of the west leg
    # of T1 at standing height and looks at the land surface at the leg's near face, so the ground is about 10 m ahead.
    Given the game is ready
    And the page is loaded again with ?cam= so the player stands 10 m from the foot of the west leg of T1 and looks at the ground there
    When the player clicks "Click to play" and document.pointerLockElement is the canvas
    And the player presses 3
    Then tool() is "satchel"
    When the player scrolls the mouse wheel down one step (50 px)
    Then tool() is "airstrike"
    When the player presses Q
    Then tool() is "satchel"
    When the destroyed count is recorded and the player left-clicks
    And the simulation advances 8 s
    Then stats().destroyed increased
