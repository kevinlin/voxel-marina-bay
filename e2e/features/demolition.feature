# Acceptance gate for the voxel Marina Bay demolition game.
#
# Executable counterpart: e2e/demolition.spec.ts (Playwright). Every scenario below has one test with the same ID in its
# title and as a tag, and its test.step titles repeat the step text below. Human-operator procedure: e2e/QA.md.
#
# Everything is driven through window.__marina (src/types.ts). Coordinates: metres, Y up, x east, z south (north is -z).
# Collapse correctness is checked with advance() (fixed 1/60 s steps, no timing). Timing is checked only on real frames.
# Each scenario starts from a fresh page load, so scenarios are independent.
# Frame-time percentiles are nearest-rank over the newest frames of frameTimes() that cover the 10 s window.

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
    When real frames are recorded for 10 s with the player idle in the zone
    And the machine and the Chrome version are recorded in the test output
    Then the frame window is real: frameTimes() holds the frames the browser delivered and its deltas add up to the window length
    And p50 of the window is at most 16.9 ms
    And p95 of the window is at most 20 ms
