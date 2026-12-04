# Acceptance gate for the voxel Marina Bay demolition game.
#
# Executable counterpart: e2e/demolition.spec.ts (Playwright). Every scenario below has one test with the same ID in its
# title and as a tag, and its test.step titles repeat the step text below. Human-operator procedure: e2e/QA.md.
#
# Everything is driven through window.__marina (src/types.ts), except MB-12 (the controls panel is DOM) and MB-14 (real
# keyboard input). Coordinates: metres, Y up, x east, z south (north is -z).
# Collapse correctness is checked with advance() (fixed 1/60 s steps, no timing). Timing is checked only on real frames.
# Each scenario starts from a fresh page load, so scenarios are independent. Scenarios that load again (MB-12 reloads,
# MB-13 opens a second page, MB-14 loads with ?cam=) say so in their steps.
# Frame-time percentiles are nearest-rank over the newest frames of frameTimes() that cover the 10 s window. MB-15's 20 s
# window is the exception: frameTimes() keeps only 1,200 frames, so the page records every rAF delta of that window itself.
# MB-10 to MB-14 cover the PBR textures, the four new tools of the six-slot belt and the controls panel. MB-06, MB-15 and
# MB-16 cover the backdrop that breaks on its first hit and the game staying responsive after two towers fall (design:
# docs/specs/design_perf-breakable-bay.md, "Hook and acceptance changes"). Each ID is exactly one Playwright test (MB-10 runs
# its four tools inside that one test), so the gate has 18 IDs: MB-01 to MB-09, MB-04b, MB-10 to MB-17.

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
  Scenario: MB-06 A rocket at the Esplanade makes it breakable
    # A backdrop item is rebuilt as voxels on its first hit, and the hit then carves the rebuilt item. The re-cast only
    # reports a hit on a solid voxel, so the cell at lastHit().p + 0.25 x dir (dir: the rocket's unit direction) was solid when
    # it was found; reading 0 there afterwards means the blast removed it. Before the item is active that cell is air in the
    # grid too, so the control cell guards against a pass without any activation: it is in the other theatre's shell wall, far
    # from the hit, and it is non-zero only if the landmark was built into the grid and still stands. The control is picked
    # from the landmark's own geometry (e2e/support/esplanade.ts builds it at the zone's 0.5 m voxel): the middle of the glass
    # wall, 15 m above land, on the east side of the dome that is not the one nearest to the hit.
    # The 200 m and explosions checks are the old MB-06's, kept.
    Given the game is ready
    And nothing is active, and the grid hash and the explosion count are recorded
    When a rocket is fired at the Esplanade (lat 1.2897, lon 103.8553)
    And the simulation advances until the Esplanade is active and stats().explosions has increased (at most 60 s), then 2 s more
    Then lastHit().backdrop is true
    And lastHit().item is landmark:esplanade
    And the hit point is within 200 m of the Esplanade
    And stats().explosions increased
    And activated() contains landmark:esplanade
    And gridHash() changed
    And the voxel the re-cast hit, at lastHit().p + 0.25 x dir, is now 0
    And a control cell, the centre of the other theatre's shell wall (picked from the landmark's geometry, far from the hit), is non-zero
    And no console errors were logged
    When reset() is called
    Then activated() is empty
    And gridHash() equals the initial hash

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
    # The panel is the one <details> with a "Controls" <summary>; its state is read from its `open` property. "During play"
    # means "Click to play" was clicked. Pointer lock is not required: the panel listens for H on the document, and Chrome
    # grants pointer lock only to a window with macOS focus, which a runner-launched window does not reliably get
    # (user decision 2026-11-29). Persistence is checked in both directions, so the default state does not matter.
    Given the player has clicked "Click to play"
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
  Scenario: MB-14 Real number keys and Q select tools on the belt
    # Real keyboard input only: no hook call changes the tool. The mouse wheel and the left click act only under pointer lock,
    # which a runner-launched Chrome window does not reliably get on macOS, so stepping the belt with the wheel and throwing a
    # satchel with a real click are a manual check (e2e/QA.md, MB-14; user decision 2026-11-29), backed by the Player unit
    # tests. MB-10 covers what each tool destroys.
    Given the game is ready
    And the player has clicked "Click to play"
    When the player presses 3
    Then tool() is "satchel"
    When the player presses 4
    Then tool() is "airstrike"
    When the player presses Q
    Then tool() is "satchel"
    When the player presses 6
    Then tool() is "meteor"

  @MB-15 @timing
  Scenario: MB-15 After two towers fall, the game stays responsive
    # T1 and T2 are cut on both legs with rings of 8 charges. The hook holds 24 live charges at most, so the 32 go in two
    # batches of 16: T1's before the window, T2's inside it, 2 s after T1's detonation. Every placeCharge must return true or
    # the setup fails (a refused charge would leave fewer charges than the scenario claims). The window is 20 s of real frames
    # from the first detonation, recorded in the page (e2e/support/frames.ts): every rAF delta, not the hook's last 1,200. Both
    # roofs are read in the page the moment the window ends, before any advance(), so they show a collapse that progressed
    # in real time. Percentiles of the 20 s window are over all of its frames. After it: simulated time until every debris
    # body sleeps, 5 s with no new impact carve, then 10 s of real idle frames against MB-09's limits.
    Given the game is ready
    And the player has clicked "Click to play"
    And the game has idled for 2 s
    And the textures are bound and at least 60 frames have been drawn with them
    And a ring of 8 charges is read for each of the west and east legs of T1 and of T2 (read-only)
    And the 16 charges of the T1 rings are placed and every placeCharge returns true (the setup fails otherwise)
    When the T1 rings are detonated and every rAF delta is recorded in the page for 20 s, and 2 s after the first detonation the 16 charges of the T2 rings are placed (every placeCharge must return true) and detonated
    And the numbers of the window and every frame delta are recorded in the test output
    Then every placeCharge of the T2 rings returned true and both detonations ran (the setup fails otherwise)
    And the frame window is real: the page's own rAF deltas cover the window and add up to its length
    And roofTop('T1') and roofTop('T2'), read at the end of the window before any advance(), are below 100 m
    And p50 of the whole window is at most 33.3 ms
    And max of the whole window is at most 250 ms
    When the simulation advances until stats().awake is 0 (at most 60 s)
    Then stats().awake is 0
    When stats().impactCarves is recorded and the simulation advances 5 s more
    Then stats().impactCarves is unchanged
    When real frames are recorded for 10 s with the player idle
    And the machine and the Chrome version are recorded in the test output
    Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length
    And p50 of the idle window is at most 16.9 ms
    And p95 of the idle window is at most 20 ms

  @MB-16
  Scenario: MB-16 A meteor on MBFC Tower 2 breaks that tower and nothing else
    # Tower 2 is OSM way/116905042 (245 m), a backdrop building outside the breakable zone (centred near x -763, z 443). The target is the area
    # centroid of its outline in public/data/buildings.json (the data the game was built from). The re-cast cell is the one
    # the meteor's re-cast hit, as in MB-06, and the meteor falls straight down, so dir is (0, -1, 0). The control cell is the
    # facade 30 m above land at the outline's first vertex, stepped 0.25 m inside toward the centroid and snapped to the zone
    # cell the rasteriser fills there (a cell is filled when its centre is inside the outline): non-zero means the tower stands
    # after its roof was hit. The neighbour, Marina Bay Residences (OSM way/116905045, about 150 m from Tower 2), and the
    # Esplanade must not be active: the first hit rebuilds only what it hit.
    Given the game is ready
    And nothing is active
    And the targets are read from public/data/buildings.json: the centroid of way/116905042, its first outline vertex, and the neighbour way/116905045, at least 100 m from that centroid
    When a meteor is called in straight down onto the centroid of Tower 2 (way/116905042) from 400 m
    And the simulation advances until lastHit().item is landmark:mbfc-t2 and it is active (at most 15 s), then 2 s more
    Then lastHit().item is landmark:mbfc-t2
    And activated() contains landmark:mbfc-t2
    And the voxel the re-cast hit, at lastHit().p + 0.25 x (0, -1, 0), is now 0
    And the control cell, the facade 30 m above land at Tower 2's first outline vertex stepped 0.25 m inside, is non-zero: the tower stands
    And landmark:marina-bay-residences (Marina Bay Residences, about 150 m away) is not activated
    And landmark:esplanade is not activated

  @MB-17 @timing
  Scenario: MB-17 A ring of charges through the IR2 tower's base brings it down and holds the frame budget
    # IR2 is the finished 2031 tower with its Skyloop crown (zone landmark ir2, 245 m). ir2Ring(24) is 24 charge sites round
    # the tower's base with outward normals; 24 is the hook's maximum of live charges, and the count the simulation test
    # (tests/sim/ir2-fall.test.ts) brings the tower down with. Every placeCharge must return true or the setup fails.
    # ir2CrownTop() is the height of the Skyloop's highest point. It follows the debris bodies made of Skyloop cells once they
    # detach, so it keeps reporting the crown while it falls. It is read in the page the moment the window ends, before any
    # advance(), so it shows a fall that progressed in real time. The frame thresholds are MB-08's.
    Given the game is ready
    And the player has clicked "Click to play"
    And the game has idled for 2 s
    And the textures are bound and at least 60 frames have been drawn with them
    And IR2 stands: ir2StandingTop() is at least 240 m, and ir2CrownTop() is recorded
    And a ring of 24 charges is placed round the base of IR2 with ir2Ring(24) and every placeCharge returns true (the setup fails otherwise)
    When the charges are detonated and real frames are recorded for 10 s
    And the machine and the Chrome version are recorded in the test output
    Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length
    And p50 of the window is at most 33.3 ms
    And p95 of the window is at most 50 ms
    And max of the window is at most 250 ms
    And ir2CrownTop(), read at the end of the window before any advance(), is at least 30 m below its value before the detonation
    When the simulation advances 20 s
    Then ir2StandingTop() is at most 100 m
    And ir2CrownTop() is at most 60 m
