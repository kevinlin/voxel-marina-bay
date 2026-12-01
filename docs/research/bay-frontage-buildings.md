# Bay frontage buildings: voxel fact sheet (as of 2026-12-01)

Fact base for hand-modelling the towers and hotels seen from the Marina Bay promenade. Companion to [marina-bay-landmarks.md](marina-bay-landmarks.md); the 16 landmarks already built in `src/landmarks/` are not repeated here (only their signage, section 4).

Conventions: [S] = sourced. [~] = approximate or estimate, verify. [?] = not found. Heights are roof height in metres. "Photo" sources are dated Wikimedia Commons pictures; logo presence taken from a photo is [S] with that photo as the source, while logo sizes and positions read off photos are always [~]. OSM ids are from `data/osm/raw.json` (`w` = way, `r` = relation); OSM heights there are often wrong (several MBFC towers are all tagged 245), so use the [S] heights below.

Main photo evidence (each one is in the photo table, section 5):

- **P1** [Skyline of Singapore Central Business District 20250903](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg), 2025-09-03, taken from the MBS promenade looking west at the whole CBD frontage.
- **P2** [Singapore (2026) - 610](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_610.jpg) and **P3** [Singapore (2026) - 616](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_616.jpg), Nov 2026, taken from the MBS SkyPark looking west at dusk.
- **P4** [Singapore (2026) - 607](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_607.jpg), Nov 2026, taken from the SkyPark looking north at the Marina Centre hotels.
- **P5** [Marina Bay Financial Centre (2025)](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_(2025).jpg) and **P6** [Marina Bay Waterfront Skyline (2025)](https://commons.wikimedia.org/wiki/File:Marina_Bay_Waterfront_Skyline_(2025).jpg), both 2025-02-18.
- **N1** [Marina Bay at night, June 2026](https://commons.wikimedia.org/wiki/File:Marina_Bay_at_night,_June_2026.jpg), 2026-06-26, taken from the Merlion side at night. This is the evidence for which logos are lit.

## 1. Hero set

Picked by what you see from the promenade (first row on the water, second row standing above it) plus every tower carrying a bank or hotel logo. All 25 are inside `WORLD_BOX`.

### CBD side (west and south-west shore)

| # | Building | Row | Why it is in | Height / floors [S] | Logo on the building (2025-26) |
|---|---|---|---|---|---|
| 1 | Marina Bay Residences | 1 | MBFC corner on the bay | 227 / 61 (list) | none seen |
| 2 | MBFC Tower 3 | 1 | Tallest MBFC office face from the promenade | 239 / 46 | DBS |
| 3 | MBFC Tower 2 | 1-2 | Tallest MBFC tower | 245 / 45 (list; HSBC says 50 storeys) | HSBC |
| 4 | MBFC Tower 1 | 1 | Front of MBFC towards Collyer Quay | 192 / 33 | Standard Chartered |
| 5 | Marina Bay Suites | 2 | Residential tower behind MBFC | 227 / 66 | none seen |
| 6 | The Sail @ Marina Bay | 2 | Two pointed glass towers in the middle of the skyline | 245 / 70 and 215 / 63 | none seen |
| 7 | Asia Square (Tower 1, Tower 2 / Westin) | 2 | Behind The Sail; Citi signage right; Westin hotel | 228.95 / 43 and 221.48 / 46 | Citi and Westin not confirmed [?] |
| 8 | One Raffles Quay | 2 | Tall blue slab behind Marina Boulevard | North 245 / 50, South 139.9 / 29 | Deutsche Bank |
| 9 | OUE Bayfront (+ OUE Tower, OUE Link) | 1 | Dark block right on Collyer Quay | 18 storeys, about 100 m [~] | OUE |
| 10 | Ocean Financial Centre | 1-2 | Curved glass "bullet" next to OUE Bayfront | 245 / 43 | Keppel |
| 11 | Collyer Quay low-rise: Fullerton Bay Hotel, Clifford Pier, Customs House | 1 | Sits on the water's edge | FBH 6 storeys; Customs House 2 storeys + 23 m tower | small signs only [?] |
| 12 | 16 Collyer Quay / Collyer Quay Centre (ex Hitachi Tower) | 2 | White-banded tower with round prow behind Clifford Pier | 166 / 37 (Wikipedia article) | Revolut (new in 2026) |
| 13 | One Raffles Place (Tower 1, Tower 2) | 2 | One of the three 280 m towers | T1 280 / 63, T2 209 / 38 | "onerafflesplace" wordmark |
| 14 | UOB Plaza One and Two | 2 | 280 m tower by the river mouth | 280 / 62 and 162 / 38 | UOB |
| 15 | Maybank Tower | 2 | Stands right behind the Fullerton Hotel | 175 / 32 | Maybank |
| 16 | OCBC Centre | 2-3 | Seen over Boat Quay from the Merlion side | 197.7 / 52 | OCBC [~] |
| 17 | CapitaSpring | 3 | Tall dark tower with an open garden crown, carries a bank logo | 280 / 51 | J.P. Morgan |

### Marina Centre side (north shore)

| # | Building | Row | Why it is in | Height / floors [S] | Logo on the building (2025-26) |
|---|---|---|---|---|---|
| 18 | Mandarin Oriental | 1 | First hotel behind the Esplanade waterfront | 24 floors (Wikipedia infobox), height [?] | Mandarin Oriental fan + wordmark |
| 19 | Parkroyal Collection Marina Bay + Marina Square mall | 1 | West end of the Marina Square block; mall is the podium for #18-20 | about 21 storeys (OSM parts) [~] | [?] |
| 20 | Pan Pacific Singapore | 1-2 | Tall white hotel with a disc crown | 37 floors + 1 below (some sources 38) | Pan Pacific crest + wordmark |
| 21 | The Ritz-Carlton Millenia | 1 | Large white slab on Raffles Avenue | 32 floors | none seen [?] |
| 22 | Conrad Singapore Marina Bay (ex Conrad Centennial) | 2 | Hotel tower of the Millenia group | 31 floors [~] (OSM parts 33 levels) | CONRAD (red) |
| 23 | Millenia Tower | 2 | 218-223 m tower with a big pyramid roof, a skyline marker | 223 / 41 (list); Wikipedia article 218 | none seen |
| 24 | Raffles City: Swissôtel The Stamford, Fairmont Singapore, Raffles City Tower | 2 | Swissôtel is the tall cylinder behind the Esplanade | Swissôtel 226 / 73, Raffles City Tower 158 / 42, Fairmont 26 floors (OSM) [~] | [?] |
| 25 | South Beach (JW Marriott) | 2 | Two dark towers with steel frames on top, behind the Esplanade | 218 / 35 and 218 / 45 (list) | JW Marriott [?] |

Dropped. Each of these is visible but carries no bank or hotel logo, or stands behind the hero set:

- Republic Plaza: 280 m, but OFC and One Raffles Place hide it from most of the promenade.
- One Marina Boulevard / NTUC Centre: first row by OUE Bayfront, red "ntuc" logo.
- Singapore Land Tower ("SINGAPORELAND", lit), Six Battery Road (CapitaLand), MYP Centre (MYP), 20 Collyer Quay (GuocoLand).
- 21 Collyer Quay: the old HSBC building, now shows "wework".
- Bank of China Building: BOC logo, behind Maybank Tower.
- CapitaGreen: red wind-scoop crown, third row.
- Marina One and IOI Central Boulevard: behind MBFC and Asia Square.
- Guoco Tower (far back), Centennial Tower, Suntec City, Esplanade Mall (part of the Esplanade landmark).

Add Republic Plaza and One Marina Boulevard back first if there is time.

## 2. CBD side: shape, facade, colours

Facade notes come from the dated photos above unless marked otherwise. "Floor band" means the visible horizontal line per storey.

### 1-5. Marina Bay Financial Centre (MBFC) and its two residential towers

- **OSM:** T1 w116905040, T2 w116905042, T3 w116905041 (parts w509003526-w509003529, 218-239), Marina Bay Residences w116905045, site outline w728243729 (3.55 ha [S]). There is also an unnamed 2013 tower block, w116905047, between T1 and MBR [?]. And w393092728 (unnamed, tagged 66 levels / 227 m) matches the published Marina Bay Suites figures but stands west of the MBFC block, beside The Sail. Check it on a map before you use it [?].
- **Architect:** Kohn Pedersen Fox with DCA Architects [S]. Phase 1 is T1, T2 and MBR (2010); phase 2 is T3 and Marina Bay Suites (2012-13) [S].
- **Shape:** each office tower is a near-square prism whose faces are cut by tall angled planes and set-back slices, so the edges never quite line up [~, photo P1/P5]. Crowns:
  - T2: the top edge of the bay face rises in a shallow arc [~].
  - T3: flat top, with a short recessed slot near the crown [~].
  - T1: a lower block with a slanted glass "prow" crown that stands proud of the roof on the bay side [~].
- **Residential towers:** taller and slimmer. One has an open steel-and-glass frame (lantern) on its roof; one has wavy, layered balcony bands with planting [~, P1]. Which of these is MBR and which is Marina Bay Suites is [?].
- **Podium:** Marina Bay Link Mall is "largely subterranean" [S]. At grade there is a low podium and the Ground Plaza between T1 and MBR [S].
- **Facade:** blue reflective glass curtain wall with a tight grid: thin light mullions about 1.5 m apart and a floor band every storey (office storey about 4.2 m [~]). No fins. The residential towers show more horizontal banding from the balconies [~].
- **Colours:** mid to deep sky blue glass (#2c4f86 to #4a78b8 in sun [~]), grey-blue in shade, light grey mullions.

### 6. The Sail @ Marina Bay

- **OSM:** Marina Bay Tower w325793771 (245, 70 levels), Central Park Tower w325793747 (215, 63 levels), the 2-3 m node polygon w1201220123 is a label only.
- **Architect:** NBBJ [S], completed 2008-09 [S].
- **Shape:** two slim towers. Each has a curved, sail-like face that sweeps up into a sharp, slanted tip, so the roofline reads as a knife edge from the bay [~, P1/P5]. Plan is a narrow rounded parallelogram [~].
- **Facade:** glass curtain wall [S] in pale blue-grey with white horizontal floor bands and recessed balconies on the residential floors [~].
- **Colours:** light grey-blue glass, white bands.

### 7. Asia Square

- **OSM:** complex r21584413, Tower 1 w407941850, Tower 2 w407941851, parts w407941832-w407941848 (173-228) including parts tagged "Westin" w407941842 and "Mizuho" w407941844.
- **Architect:** Denton Corker Marshall [S]. Opened 2011 (T1) and 2013 (T2) [S].
- **Shape:** two square-plan towers linked by "The Cube" plaza (about 9,300 m2) [S]. T1 has Singapore's largest rooftop solar array [S].
- **Facade:** dense vertical glass fins over a dark glass curtain wall, which gives a pin-striped look [~]. Not checked close up [?].
- **Ownership:** T2 was bought by IOI Properties in April 2026 [S](https://www.bakermckenzie.com/en/newsroom/2026/04/ioi-properties-acquires-asia-square-tower-2).
- **Signage:** Citi is the T1 anchor tenant with "the right to external signage" [S](https://en.wikipedia.org/wiki/Asia_Square). No Citi or Westin crown logo was found in the 2023-26 photos checked [?].

### 8. One Raffles Quay

- **OSM:** North Tower w172915345, South Tower w172915347, podium w47345006.
- **Architect:** KPF with Architects 61 [S].
- **Shape:** North Tower is a plain rectangular slab with a flat top and a recessed plant floor below the roof [~, P1].
- **Facade:** teal-blue glass with strong vertical mullion lines and faint floor bands [~].
- **Tenants:** Deutsche Bank is a major tenant [S](https://www.dbs.com/newsroom/One_Raffles_Quay_secures_landmark_SGD_1_13_billion_sustainability_linked_loan_with_DBS_as_anchor_lender_and_sole_sustainability_coordinator).

### 9. OUE Bayfront, OUE Tower, OUE Link

- **OSM:** OUE Bayfront w679032154 (tagged 100 m), OUE Tower w986973996, OUE Link bridge w407951337.
- **History:** OUE Bayfront is an 18-storey office block converted from the old Overseas Union House, completed 2010-11 [S](https://www.edgeprop.sg/property-news/oue-bayfront-spend-43-mil-unlock-22604-sq-ft-prime-office-space).
- **Shape:** a squat box with a flat top. The top storey is an open loggia frame with a roof terrace. The building lifts on slender columns over the ground-level walkway on the Collyer Quay side [~, P2/P6].
- **OUE Tower:** a short round shaft with a wider drum on top (the waterfront revolving restaurant) [S/~].
- **OUE Link:** a covered bridge over Collyer Quay [S].
- **Facade:** very dark grey-black glass with bright white horizontal floor bands. The bands are lit as white lines at night [S, N1].
- **Colours:** near-black glass, white bands.

### 10. Ocean Financial Centre (OFC)

- **OSM:** w172915346 (242); part w46595387 (245, 43 levels, skillion roof); 7 parts in total.
- **Architect:** Pelli Clarke Pelli [S]. Completed 2011 [S]. Owned by Keppel REIT (79.9 %) [S](https://edgeprop.sg/property-news/allianz-pays-5373-million-20-stake-ocean-financial-centre).
- **Shape:** the bay face is a smooth curve that rounds over at the top like a bullet tip. The flat sides step back in narrow slices [~, P1].
- **Base:** a tall colonnade of polished steel columns along Collyer Quay [S, photo 11Jul2026].
- **Facade:** clear blue-green glass with horizontal spandrel bands on every floor and silver mullions. At night blue LED lines trace the curved edges [S, N1].
- **Colours:** pale aqua glass, silver.

### 11. Collyer Quay low-rise (Fullerton Bay Hotel, Clifford Pier, Customs House)

- **OSM:** Fullerton Bay Hotel r13262095 (outline w184297025, parts w406900561, w986973997), Clifford Pier r13262097 (outline w99348745), Customs House w395113920, Clifford Pier lighthouse w406900756.
- **Fullerton Bay Hotel:** 6 storeys [S]. A low glass-and-steel box over the water with a rooftop bar terrace [~].
- **Clifford Pier:** the 1933 pier hall [S], a white hall with a red-tiled pitched roof and arched concrete trusses, open arched sides [~, P2/P6].
- **Customs House:** 2 storeys with a 23 m tower [S], a white 1960s block [~].

### 12. 16 Collyer Quay (ex Hitachi Tower, "Collyer Quay Centre")

- **OSM:** w407926393 ("Hitachi Tower"), parts w172915353 (179, 33 levels, white metal), w172915363, w407926397.
- **Height:** 166 m / 37 storeys [S](https://en.wikipedia.org/wiki/16_Collyer_Quay). Also called Collyer Quay Centre; formerly Caltex House and Hitachi Tower [S]. It is joined to the 33-storey Chevron House by a 4-storey glass galleria [S]. The OSM part w172915353 (179 m, 33 levels) may belong to Chevron House, so check it [?].
- **Shape:** a slab with a full-height round prow (half cylinder) on its bay corner. The prow is topped by a ring-shaped plant drum and a tall mast [~, P3/P6].
- **Facade:** white metal frames (vertical and horizontal) over blue glass, so it reads as a white grid [~].
- **Colours:** white grid, mid-blue glass.

### 13. One Raffles Place

- **OSM:** Tower 1 w325793773 (283, 63 levels) and w325793737, Tower 2 w407705559 / w407705505 / w852006883, podium w171999293.
- **Architect:** Kenzo Tange Associates [S]. Tower 1 (ex OUB Centre) 1986, Tower 2 2012 [S].
- **Tower 1 shape:** two tall prisms side by side, with the taller one set slightly forward. Flat roofs [~, P3].
- **Tower 1 facade:** silver-grey aluminium panels with small square punched windows in a strict grid [~].
- **Colours:** light silver-grey.

### 14. UOB Plaza One and Two

- **OSM:** complex w106193385, Plaza One w335167827, Plaza Two w171999282, many parts (128-280; parts w1566728325, w1566728327, w1566728328 are the 280 m tops).
- **Architect:** Kenzo Tange [S].
- **Shape:** Plaza One is a stack of octagonal prisms that are slightly rotated against each other and get narrower as they rise [~, P1/P3]. The crown is a two-storey open frame with big square openings.
- **Podium:** a 45 m podium on four columns joins the two towers and holds the banking hall [S].
- **Facade:** light silver-grey granite and aluminium with punched square windows [~]. Plaza Two was re-clad to match in 1995 [S].
- **Colours:** silver-grey.

### 15. Maybank Tower

- **OSM:** w106193386 (Maybank), parts w325793730 (175, 32 levels), w1075240988, w1075553558.
- **Height:** 175.26 / 32 + 1 basement, architect SYL Architects, 2001 [S](https://en.wikipedia.org/wiki/Maybank_Tower_(Singapore)).
- **Shape:** a prism with chamfered corners and a sloping top band [~, P1].
- **Facade:** alternating horizontal bands of blue glass and grey cladding, so it reads striped [~].
- **Colours:** blue and grey stripes.

### 16. OCBC Centre

- **OSM:** w171999325 plus parts: lower w325793729 / w335167802 (76), middle w460431823 / w460431824 (136), upper w460431821 / w460431822 (188), and w335167787 (198, 50 levels).
- **Height:** 197.7 / 52, I. M. Pei, 1976 [S](https://en.wikipedia.org/wiki/OCBC_Centre).
- **Shape:** a slab with full-height half-cylinder ends (nicknamed "the calculator"), in three stacked sections [~].
- **Facade:** pale concrete with continuous horizontal window strips [~].

### 17. CapitaSpring

- **OSM:** w694047464, part w1157548672 (280, 51 levels from level 8, teal glass, grass roof).
- **Height:** 280 / 51, completed 2021 [S].
- **Shape:** a slim square tower lifted over a podium. It has a "green oasis" break part way up and an open steel mesh crown with a roof garden [~, P3].
- **Facade:** dark glass behind vertical terracotta-red fins (from below), which read near-black from the bay [~].
- **Colours:** dark grey glass, red-brown fins, green crown planting.

## 3. Marina Centre side: shape, facade, colours

### 18. Mandarin Oriental Singapore

- **OSM:** w46594816 (outline), tower parts w741934151, w741934152, w741934153, w741934166, w393090402 (18-23 levels).
- **Basics:** opened 1987 as The Oriental, by John Portman [S]. The exterior "resembles a fan, a nod to the Mandarin Oriental logo" [S](https://en.wikipedia.org/wiki/Mandarin_Oriental,_Singapore).
- **Shape:** a fan-shaped (triangular) plan. The bay face is a long flat slab, and a full-height green stripe marks the west corner [~, photo Meqqal 2023, P4].
- **Facade:** white with dark horizontal window bands. The top storey is a pale green band carrying the wordmark [~].
- **Colours:** white, mint green stripe and top band (#8fc7b0 [~]).

### 19. Parkroyal Collection Marina Bay and Marina Square mall

- **OSM:** hotel w742205653 (old_name "Marina Mandarin Singapore"), parts w742205647, w742205648, w742205656, w742205657, w742205665 (19-23 levels). Marina Square mall w303311927 (podium, 52 parts up to 33 m).
- **Basics:** another Portman atrium hotel on the Marina Square podium [~]. The Marina Mandarin was rebranded Parkroyal Collection Marina Bay [S, OSM tags]. Rebrand year [?].
- **Shape:** a white tower whose bay face curves out in a shallow bow, with stepped ends [~, P4].
- **Facade:** white with horizontal window bands [~]. The mall podium is low, buff and white, with a big glazed space-frame roof over the central atrium [~, P4].

### 20. Pan Pacific Singapore

- **OSM:** building relation r5901695 (outline w155987124, parts w393090482, w393090400, w393090488, w172373822, w741940347; the crown part has building:min_level 40).
- **Basics:** John Portman and DP Architects, completed 1986, 790 rooms around a 35-storey atrium, external glass bubble lifts [S](https://en.wikipedia.org/wiki/Pan_Pacific_Singapore).
- **Shape:** a tall white slab, with a second, darker and stepped volume behind it. The roof carries a cantilevered round disc (the former top-floor restaurant) [S photo 2026-09-13, P4].
- **Facade:** white concrete with tight vertical pilaster strips (balcony columns) running full height [~].
- **Colours:** white, with grey-brown for the rear volume.

### 21. The Ritz-Carlton Millenia

- **OSM:** w326926564 (part, 140 m tagged, 32 levels from level 3, colour #c1ccd3), 5 parts in its outline.
- **Basics:** 32 floors + 2 basements, Kevin Roche John Dinkeloo with DP Architects, 1996, 608 rooms [S](https://en.wikipedia.org/wiki/The_Ritz-Carlton_Millenia_Singapore).
- **Shape:** a wide, plain rectangular slab with a flat roof [S photo 2023-08-20].
- **Facade:** white with a very regular grid of small, deep windows (octagonal bathroom windows are the brand story; from afar it reads as dots) [~]. It looks pink at sunset in P4.
- **Colours:** white / off-white.

### 22. Conrad Singapore Marina Bay

- **OSM:** w46595138 (tagged 24 m, podium), tower parts w172373821, w460264270 (31-33 levels).
- **Name:** renamed from Conrad Centennial Singapore on 15 April 2025 [S](https://www.ttgasia.com/2025/04/17/conrad-centennial-singapore-gets-a-new-name/).
- **Shape:** a stepped tower made of overlapping beige stone slabs [S photo 2023-08-17].
- **Facade:** each slab has small square punched windows, and green glass curtain-wall strips run between and beside the slabs [S photo 2023-08-17].
- **Colours:** warm beige stone (OSM #ada490), sea-green glass.

### 23. Millenia Tower

- **OSM:** w48035153 (223, 41 levels, colour #9d8e8b, roof colour #cfc0a1, roof shape mansard).
- **Basics:** 218 m roof and 41 floors, Kevin Roche, 1996 [S](https://en.wikipedia.org/wiki/Millenia_Tower). The tallest-buildings list gives 223 m, probably including the roof [~].
- **Shape:** square plan resting on four illuminated cylinders that frame a 5-storey glass lobby [S]. On top sits a "massive pyramidal roof" [S]. The pyramid is a tall, steep, four-sided spire over a short glazed attic, about 35-45 m high [~, Meqqal photo].
- **Facade:** taupe granite piers with square windows and glass corner bands [~].
- **Colours:** taupe and pinkish grey, with a light grey metal pyramid.

### 24. Raffles City (Swissôtel The Stamford, Fairmont Singapore, Raffles City Tower)

- **OSM:** Swissôtel w172364975 (226, 73 levels, min_height 30), Fairmont w172364973 (88, 26 levels), Raffles City Tower w172364974 (158, 42 levels), Raffles City Shopping Centre w39487263 (podium, 30 m).
- **Basics:** all by I. M. Pei, 1986 [S]. Swissôtel was the world's tallest hotel until 1997; the smaller Westin Plaza became Fairmont Singapore in 2007 [S](https://en.wikipedia.org/wiki/Swiss%C3%B4tel_The_Stamford).
- **Swissôtel shape:** a slim near-cylindrical tower (rounded polygon plan). Its whole surface is scalloped by recessed window bays in vertical columns, with a flat top [S photo 2023-06-04, P4].
- **Fairmont shape:** twin towers with rounded half-cylinder ends and the same scalloped pattern [~, P4].
- **Raffles City Tower:** a dark grey glass office prism [~].
- **Colours:** off-white concrete (OSM #c8ccd4) for both hotels.

### 25. South Beach (JW Marriott Singapore South Beach)

- **OSM:** w427064883 (South Beach Residences outline), parts w1078526000, w1078526001, w1078526002, w1078526003 (22-45 levels).
- **Basics:** Foster + Partners [S], 2015. Two towers of 45 and 42 (or 35) storeys, sources differ [S/~]. JW Marriott runs the hotel tower [S](https://en.wikipedia.org/wiki/South_Beach_Tower).
- **Shape:** slanted facades meant to catch the wind [S]. Each tower top carries an open steel frame that steps out like a lattice crown [~, P4]. A large wave-shaped steel canopy covers the ground between the towers and the conserved buildings [S].
- **Facade:** dark glass behind steel sun-shading set in diagonal patterns, so it reads as zebra stripes from the bay [~]. Photovoltaic cells are built into the facade [S].
- **Colours:** dark grey-blue glass, silver steel.

## 4. Logos and signage (state at 2025-26)

Sizes and heights are read off photos against the tower width, so all are [~]. "Bay face" means the face you see from the promenade.

| Building | Logo | Face(s) | Height on building | Size (w x h, m) | Colours | Lit at night | Evidence |
|---|---|---|---|---|---|---|---|
| MBFC Tower 3 | DBS (red X-mark + "DBS") | bay face (east), right of centre | top 2-3 floors below roof | about 18 x 5 | red mark, white letters | [?] | P1, P5 [S] |
| MBFC Tower 2 | HSBC (hexagon + "HSBC") | bay face (east) | just below the arched top edge | about 25 x 4 | red/white hexagon, white letters | [?] | P1, P5 [S]; HSBC got signage rights with its 2018 move [S](https://www.about.hsbc.com.sg/news-and-media/hsbc-singapore-to-relocate-its-headquarters-to-mbfc) |
| MBFC Tower 1 | Standard Chartered (2021 ribbon mark + lowercase "standard chartered" in two lines) | bay face of the slanted glass crown | crown, top of the tower | about 22 x 8 | blue/green mark, white letters | [?] | P1, P5 [S]; SC is anchor tenant (21 floors) [S](https://en.wikipedia.org/wiki/Marina_Bay_Financial_Centre) |
| One Raffles Quay North | Deutsche Bank ("Deutsche Bank" + slash square) | bay face (east) | top floor | about 30 x 3 | white | yes, white | P1, P2, N1 [S] |
| OUE Bayfront | OUE | bay face, on the top loggia band | roof level | about 12 x 4 | white | yes, white | P1, P2, N1 [S] |
| Ocean Financial Centre | Keppel | two upper facets of the curved bay face | about 8 floors below the tip | about 9 x 2.5 | white letters, lit blue-white | yes | P1, P3 [S] |
| 16 Collyer Quay | Revolut | bay face top band (a second logo facing the Esplanade was announced) | top floor | about 20 x 3.5 | white letters on blue-grey band | yes [~] | P3 (Nov 2026) [S]; not on P6 (Feb 2025); Revolut office opens early 2027 [S](https://technode.global/2026/10/08/revolut-350m-singapore-collyer-quay-office/), two facade logos [S](https://www.humanresourcesonline.net/revolut-to-invest-nearly-s-350mn-in-singapore-with-new-collyer-quay-office) |
| One Raffles Place Tower 1 | "onerafflesplace" wordmark with a leaf mark | east face top band | top floor | about 25 x 3 | lime green | yes, green | P3 [S] |
| UOB Plaza One | UOB (red block mark + "UOB") | on the crown frame, at least the east and north faces | crown, top 2 floors | mark about 5 x 6 plus text | red mark, white text | yes, red | P1, P3, N1 [S] |
| UOB Plaza Two | UOB | top, east face | top floor | about 4 x 4 | red | yes | N1 [S] |
| Maybank Tower | Maybank (tiger-head mark + "Maybank" on a yellow panel) | east face; a second, narrower panel on the north face | about 3 floors below roof | about 22 x 4 | black text on yellow | yes, backlit yellow | P1, N1 [S] |
| OCBC Centre | OCBC (red) | top of the rounded end | roof level | [?] | red | [?] | photo "OCBC Center building Singapore 2026" (date doubtful) [~] |
| CapitaSpring | J.P. Morgan | east face, below the mesh crown | about 10 floors below roof | about 24 x 3 | white | [?] | P1, P2 [S]; JPMorgan's Singapore office at 88 Market Street [~] |
| Mandarin Oriental | fan mark on the green stripe + "MANDARIN ORIENTAL" in serif caps | wordmark on the bay face and the south face top band; fan on the green corner stripe | top storey | wordmark about 30 x 2.5; fan about 5 x 3 | dark green letters on mint band, white fan on green | [?] | photo Meqqal 2023, P4 [S] |
| Pan Pacific | crest + "PAN PACIFIC" serif caps | south face (towards MBS) top band; also on the narrow end | top storey under the crown | about 18 x 3 | brown/gold on white | [?] | P4, photo 2026-09-13 [S] |
| Conrad | "CONRAD" vertical red letters | upper corner of the tower | top quarter | about 3 x 15 | red | [?] | photo 2023-08-17 [S]; whether it changed after the 2025 rename is [?] |
| Parkroyal Collection Marina Bay | [?] | | | | | | not seen in P4 |
| Ritz-Carlton Millenia | none seen [?] | | | | | | P4, photo 2023 |
| Swissôtel The Stamford | none seen at the crown [?] | | | | | | P4 |
| Fairmont Singapore | [?] | | | | | | |
| JW Marriott (South Beach) | [?] | | | | | | not seen in P4 |
| Westin (Asia Square T2) | [?] | | | | | | |
| Citi (Asia Square T1) | [?]: signage right exists [S], logo not seen | | | | | | |

Signage on landmarks that are already built:

- **The Fullerton Hotel:** "THE FULLERTON HOTEL" in gilt capital letters on the frieze above the central portico columns, front (bay) face [S, photo Singapore (2026) - 155]. Letters about 1 m high, line about 20 m long [~]. Lit warm gold at night [S, N1]. In N1 the facade was also flood-lit green (event lighting, not permanent [~]).
- **Marina Bay Sands:** no logo on the hotel towers or SkyPark edge in 2025-26 daytime photos from the bay or the Gardens side [S, photos in docs/research/texture-sources.md]. Signage at podium entrances [?].
- **Tenancy changes to watch:**
  - HSBC left 21 Collyer Quay for MBFC Tower 2 (moved 2020, opened Nov 2022) [S](https://sg.finance.yahoo.com/news/pandemic-delay-hsbc-singapore-officially-025315681.html). 21 Collyer Quay now shows "wework" [S, N1].
  - ANZ is consolidating at Marina One as its OFC lease ends (Jan 2026 report) [S](https://www.freemalaysiatoday.com/category/business/2026/01/28/anz-to-consolidate-singapore-staff-in-one-office). It has no logo on OFC.
  - Revolut is new on 16 Collyer Quay in late 2026.
  - Asia Square T2 changed owner in 2026.

Banks of interest with no logo found on a hero tower: Mizuho (an OSM part of Asia Square T2 is tagged "Mizuho", no sign seen) [?], Citi [?]. Bank of China is on the dropped BOC Building.

## 5. Reference photos

70 files (35 distinct photos) in `data/texture-refs/<slug>/` (gitignored), 1920-2048 px wide. Wikimedia now rate-limits thumbnail widths outside its standard list (1920 is on it, 2048 is not), so request 1920 next time. Dates come from the Commons EXIF field. Shared skyline photos are copied into each building folder they show. Photos marked "not checked by eye" were picked by category and title only.

| Building | Local file | Taken | Shows | Source |
|---|---|---|---|---|
| marina-bay-residences | `data/texture-refs/marina-bay-residences/00.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| marina-bay-residences | `data/texture-refs/marina-bay-residences/01.jpg` | 2025-02-18 | MBFC, Sail, ORQ, OUE from Bayfront Ave | [Marina Bay Financial Centre (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_(2025).jpg) |
| marina-bay-residences | `data/texture-refs/marina-bay-residences/02.jpg` | 2025-09-03 | MBFC towers | [Marina Bay Financial Centre 20250903.jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_20250903.jpg) |
| mbfc-tower-3 | `data/texture-refs/mbfc-tower-3/00.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| mbfc-tower-3 | `data/texture-refs/mbfc-tower-3/01.jpg` | 2025-02-18 | MBFC, Sail, ORQ, OUE from Bayfront Ave | [Marina Bay Financial Centre (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_(2025).jpg) |
| mbfc-tower-3 | `data/texture-refs/mbfc-tower-3/02.jpg` | 2025-09-03 | MBFC towers | [Marina Bay Financial Centre 20250903.jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_20250903.jpg) |
| mbfc-tower-3 | `data/texture-refs/mbfc-tower-3/03.jpg` | 2023-03-21 | MBFC towers | [Marina Bay Financial Centre 2023-03-21.jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_2023-03-21.jpg) |
| mbfc-tower-2 | `data/texture-refs/mbfc-tower-2/00.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| mbfc-tower-2 | `data/texture-refs/mbfc-tower-2/01.jpg` | 2025-02-18 | MBFC, Sail, ORQ, OUE from Bayfront Ave | [Marina Bay Financial Centre (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_(2025).jpg) |
| mbfc-tower-2 | `data/texture-refs/mbfc-tower-2/02.jpg` | 2025-09-03 | MBFC towers | [Marina Bay Financial Centre 20250903.jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_20250903.jpg) |
| mbfc-tower-1 | `data/texture-refs/mbfc-tower-1/00.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| mbfc-tower-1 | `data/texture-refs/mbfc-tower-1/01.jpg` | 2025-02-18 | MBFC, Sail, ORQ, OUE from Bayfront Ave | [Marina Bay Financial Centre (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_(2025).jpg) |
| mbfc-tower-1 | `data/texture-refs/mbfc-tower-1/02.jpg` | 2023-03-21 | MBFC towers | [Marina Bay Financial Centre 2023-03-21.jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_2023-03-21.jpg) |
| marina-bay-suites | `data/texture-refs/marina-bay-suites/00.jpg` | 2024-05-17 | tower | [Marina Bay Suites 17-05-2024.jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Suites_17-05-2024.jpg) |
| marina-bay-suites | `data/texture-refs/marina-bay-suites/01.jpg` | 2024-12-04 | tower | [Marina Bay Suites 04-12-2024.jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Suites_04-12-2024.jpg) |
| marina-bay-suites | `data/texture-refs/marina-bay-suites/02.jpg` | 2025-02-18 | MBFC, Sail, ORQ, OUE from Bayfront Ave | [Marina Bay Financial Centre (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_(2025).jpg) |
| the-sail | `data/texture-refs/the-sail/00.jpg` | 2025-02-18 | MBFC, Sail, ORQ, OUE from Bayfront Ave | [Marina Bay Financial Centre (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_(2025).jpg) |
| the-sail | `data/texture-refs/the-sail/01.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| the-sail | `data/texture-refs/the-sail/02.jpg` | 2026-11 | CBD from the MBS SkyPark (Lavo), dusk | [Singapore (2026) - 610.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_610.jpg) |
| asia-square | `data/texture-refs/asia-square/00.jpg` | 2025-02-18 | MBFC, Sail, ORQ, OUE from Bayfront Ave | [Marina Bay Financial Centre (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Financial_Centre_(2025).jpg) |
| asia-square | `data/texture-refs/asia-square/01.jpg` | 2023-08-17 | MBFC and Asia Square | [Skyline, Marina Bay Financial Centre, Singapore, 2023-08-17, DD 28.jpg](https://commons.wikimedia.org/wiki/File:Skyline,_Marina_Bay_Financial_Centre,_Singapore,_2023-08-17,_DD_28.jpg) |
| asia-square | `data/texture-refs/asia-square/02.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| one-raffles-quay | `data/texture-refs/one-raffles-quay/00.jpg` | 2026-07-11 | ORQ close-up | [One Raffles Quay 11Jul2026.jpg](https://commons.wikimedia.org/wiki/File:One_Raffles_Quay_11Jul2026.jpg) |
| one-raffles-quay | `data/texture-refs/one-raffles-quay/01.jpg` | 2026-11 | CBD from the MBS SkyPark (Lavo), dusk | [Singapore (2026) - 610.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_610.jpg) |
| one-raffles-quay | `data/texture-refs/one-raffles-quay/02.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| oue-bayfront | `data/texture-refs/oue-bayfront/00.jpg` | 2025-02-18 | Collyer Quay waterfront from the promenade | [Marina Bay Waterfront Skyline (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Waterfront_Skyline_(2025).jpg) |
| oue-bayfront | `data/texture-refs/oue-bayfront/01.jpg` | 2026-11 | Collyer Quay and Raffles Place crowns from the SkyPark, dusk | [Singapore (2026) - 616.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_616.jpg) |
| oue-bayfront | `data/texture-refs/oue-bayfront/02.jpg` | 2026-11 | CBD from the MBS SkyPark (Lavo), dusk | [Singapore (2026) - 610.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_610.jpg) |
| ocean-financial-centre | `data/texture-refs/ocean-financial-centre/00.jpg` | 2025-09-03 | whole tower | [Ocean Financial Centre 20250903.jpg](https://commons.wikimedia.org/wiki/File:Ocean_Financial_Centre_20250903.jpg) |
| ocean-financial-centre | `data/texture-refs/ocean-financial-centre/01.jpg` | 2026-07-11 | base and colonnade close-up | [Ocean Financial Centre 11Jul2026.jpg](https://commons.wikimedia.org/wiki/File:Ocean_Financial_Centre_11Jul2026.jpg) |
| ocean-financial-centre | `data/texture-refs/ocean-financial-centre/02.jpg` | 2025-02-18 | Collyer Quay waterfront from the promenade | [Marina Bay Waterfront Skyline (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Waterfront_Skyline_(2025).jpg) |
| collyer-quay-waterfront | `data/texture-refs/collyer-quay-waterfront/00.jpg` | 2024-05-12 | Fullerton Bay Hotel | [The Fullerton Bay Hotel 12-05-2024(1).jpg](https://commons.wikimedia.org/wiki/File:The_Fullerton_Bay_Hotel_12-05-2024(1).jpg) |
| collyer-quay-waterfront | `data/texture-refs/collyer-quay-waterfront/01.jpg` | 2024-05-12 | Fullerton Bay Hotel | [The Fullerton Bay Hotel 12-05-2024(3).jpg](https://commons.wikimedia.org/wiki/File:The_Fullerton_Bay_Hotel_12-05-2024(3).jpg) |
| collyer-quay-waterfront | `data/texture-refs/collyer-quay-waterfront/02.jpg` | 2023-11-09 | Customs House | [Customs House, Singapore 09-11-2023.jpg](https://commons.wikimedia.org/wiki/File:Customs_House,_Singapore_09-11-2023.jpg) |
| collyer-quay-waterfront | `data/texture-refs/collyer-quay-waterfront/03.jpg` | 2026-11 | CBD from the MBS SkyPark (Lavo), dusk | [Singapore (2026) - 610.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_610.jpg) |
| 16-collyer-quay | `data/texture-refs/16-collyer-quay/00.jpg` | 2026-11 | Collyer Quay and Raffles Place crowns from the SkyPark, dusk | [Singapore (2026) - 616.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_616.jpg) |
| 16-collyer-quay | `data/texture-refs/16-collyer-quay/01.jpg` | 2025-02-18 | Collyer Quay waterfront from the promenade | [Marina Bay Waterfront Skyline (2025).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Waterfront_Skyline_(2025).jpg) |
| one-raffles-place | `data/texture-refs/one-raffles-place/00.jpg` | 2025-09-03 | whole tower | [One Raffles Place 20250903 (1).jpg](https://commons.wikimedia.org/wiki/File:One_Raffles_Place_20250903_(1).jpg) |
| one-raffles-place | `data/texture-refs/one-raffles-place/01.jpg` | 2025-09-03 | whole tower | [One Raffles Place 20250903 (2).jpg](https://commons.wikimedia.org/wiki/File:One_Raffles_Place_20250903_(2).jpg) |
| one-raffles-place | `data/texture-refs/one-raffles-place/02.jpg` | 2026-11 | Collyer Quay and Raffles Place crowns from the SkyPark, dusk | [Singapore (2026) - 616.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_616.jpg) |
| uob-plaza | `data/texture-refs/uob-plaza/00.jpg` | 2025-09-03 | whole tower | [UOB Plaza 20250903.jpg](https://commons.wikimedia.org/wiki/File:UOB_Plaza_20250903.jpg) |
| uob-plaza | `data/texture-refs/uob-plaza/01.jpg` | 2026-11 | Collyer Quay and Raffles Place crowns from the SkyPark, dusk | [Singapore (2026) - 616.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_616.jpg) |
| uob-plaza | `data/texture-refs/uob-plaza/02.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| maybank-tower | `data/texture-refs/maybank-tower/00.jpg` | 2025-09-03 | CBD skyline from the MBS promenade, all MBFC logos | [Skyline of Singapore Central Business District 20250903.jpg](https://commons.wikimedia.org/wiki/File:Skyline_of_Singapore_Central_Business_District_20250903.jpg) |
| maybank-tower | `data/texture-refs/maybank-tower/01.jpg` | 2026-11 | Collyer Quay and Raffles Place crowns from the SkyPark, dusk | [Singapore (2026) - 616.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_616.jpg) |
| maybank-tower | `data/texture-refs/maybank-tower/02.jpg` | 2025-09-03 | BOC with Maybank Tower beside (check) | [Bank of China Building, Singapore 20250903.jpg](https://commons.wikimedia.org/wiki/File:Bank_of_China_Building,_Singapore_20250903.jpg) |
| ocbc-centre | `data/texture-refs/ocbc-centre/00.jpg` | 2026-08-14 [~] | rounded end and logo (looks older than its date) | [OCBC Center building Singapore 2026.jpg](https://commons.wikimedia.org/wiki/File:OCBC_Center_building_Singapore_2026.jpg) |
| ocbc-centre | `data/texture-refs/ocbc-centre/01.jpg` | 2023-08-12 | OCBC Centre category (not checked by eye) | [At Singapore 2023 109.jpg](https://commons.wikimedia.org/wiki/File:At_Singapore_2023_109.jpg) |
| capitaspring | `data/texture-refs/capitaspring/00.jpg` | 2024-11-01 | whole tower | [The CapitaSpring Building, Singapore (54410104486).jpg](https://commons.wikimedia.org/wiki/File:The_CapitaSpring_Building,_Singapore_(54410104486).jpg) |
| capitaspring | `data/texture-refs/capitaspring/01.jpg` | 2026-11 | Collyer Quay and Raffles Place crowns from the SkyPark, dusk | [Singapore (2026) - 616.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_616.jpg) |
| mandarin-oriental | `data/texture-refs/mandarin-oriental/00.jpg` | 2023-08-18 | bay face with logo, Millenia Tower behind | [Mandarin Oriental Building Singapore Meqqal.jpg](https://commons.wikimedia.org/wiki/File:Mandarin_Oriental_Building_Singapore_Meqqal.jpg) |
| mandarin-oriental | `data/texture-refs/mandarin-oriental/01.jpg` | 2026-11 | Marina Centre hotels from the SkyPark | [Singapore (2026) - 607.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_607.jpg) |
| parkroyal-marina-square | `data/texture-refs/parkroyal-marina-square/00.jpg` | 2023-08-19 | mall (not checked by eye) | [Marina Square, Singapore, August 2023.jpg](https://commons.wikimedia.org/wiki/File:Marina_Square,_Singapore,_August_2023.jpg) |
| parkroyal-marina-square | `data/texture-refs/parkroyal-marina-square/01.jpg` | 2026-11 | Marina Centre hotels from the SkyPark | [Singapore (2026) - 607.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_607.jpg) |
| pan-pacific | `data/texture-refs/pan-pacific/00.jpg` | 2026-09-13 | whole tower, crown disc and logo | [Pan Pacific Singapore Hotel.jpg](https://commons.wikimedia.org/wiki/File:Pan_Pacific_Singapore_Hotel.jpg) |
| pan-pacific | `data/texture-refs/pan-pacific/01.jpg` | 2026-11 | Pan Pacific | [Singapore (2026) - 580.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_580.jpg) |
| pan-pacific | `data/texture-refs/pan-pacific/02.jpg` | 2026-11 | Marina Centre hotels from the SkyPark | [Singapore (2026) - 607.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_607.jpg) |
| ritz-carlton-millenia | `data/texture-refs/ritz-carlton-millenia/00.jpg` | 2023-08-20 | whole slab | [Ritz Carlton Singapore from Millenia Walk driveway.jpg](https://commons.wikimedia.org/wiki/File:Ritz_Carlton_Singapore_from_Millenia_Walk_driveway.jpg) |
| ritz-carlton-millenia | `data/texture-refs/ritz-carlton-millenia/01.jpg` | 2026-11 | Marina Centre hotels from the SkyPark | [Singapore (2026) - 607.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_607.jpg) |
| conrad-marina-bay | `data/texture-refs/conrad-marina-bay/00.jpg` | 2023-08-17 | tower with red CONRAD lettering | [Conrad Marina Bay Singapore from across Temasek Avenue.jpg](https://commons.wikimedia.org/wiki/File:Conrad_Marina_Bay_Singapore_from_across_Temasek_Avenue.jpg) |
| conrad-marina-bay | `data/texture-refs/conrad-marina-bay/01.jpg` | 2023-08-20 | Millenia group | [Conrad Centennial, Centennial Tower and Millenia Tower, Singapore, in daytime.jpg](https://commons.wikimedia.org/wiki/File:Conrad_Centennial,_Centennial_Tower_and_Millenia_Tower,_Singapore,_in_daytime.jpg) |
| millenia-tower | `data/texture-refs/millenia-tower/00.jpg` | 2023-08-20 | Millenia group | [Conrad Centennial, Centennial Tower and Millenia Tower, Singapore, in daytime.jpg](https://commons.wikimedia.org/wiki/File:Conrad_Centennial,_Centennial_Tower_and_Millenia_Tower,_Singapore,_in_daytime.jpg) |
| millenia-tower | `data/texture-refs/millenia-tower/01.jpg` | 2023-08-18 | bay face with logo, Millenia Tower behind | [Mandarin Oriental Building Singapore Meqqal.jpg](https://commons.wikimedia.org/wiki/File:Mandarin_Oriental_Building_Singapore_Meqqal.jpg) |
| millenia-tower | `data/texture-refs/millenia-tower/02.jpg` | 2026-11 | Marina Centre hotels from the SkyPark | [Singapore (2026) - 607.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_607.jpg) |
| raffles-city | `data/texture-refs/raffles-city/00.jpg` | 2023-06-04 | facade close-up from below | [2023 Singapore - Swissotel The Stamford - img 01.jpg](https://commons.wikimedia.org/wiki/File:2023_Singapore_-_Swissotel_The_Stamford_-_img_01.jpg) |
| raffles-city | `data/texture-refs/raffles-city/01.jpg` | 2023-06-04 | facade close-up | [2023 Singapore - Swissotel The Stamford - img 02.jpg](https://commons.wikimedia.org/wiki/File:2023_Singapore_-_Swissotel_The_Stamford_-_img_02.jpg) |
| raffles-city | `data/texture-refs/raffles-city/02.jpg` | 2026-11 | Marina Centre hotels from the SkyPark | [Singapore (2026) - 607.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_607.jpg) |
| south-beach | `data/texture-refs/south-beach/00.jpg` | 2023-08-18 | towers and canopy | [South Beach Avenue — JW Marriott Hotel and South Beach Tower.jpg](https://commons.wikimedia.org/wiki/File:South_Beach_Avenue_—_JW_Marriott_Hotel_and_South_Beach_Tower.jpg) |
| south-beach | `data/texture-refs/south-beach/01.jpg` | 2023-08-20 | tower facade | [JW Marriott Singapore South Beach from Raffles Hotel driveway, Singapore.jpg](https://commons.wikimedia.org/wiki/File:JW_Marriott_Singapore_South_Beach_from_Raffles_Hotel_driveway,_Singapore.jpg) |
| south-beach | `data/texture-refs/south-beach/02.jpg` | 2026-11 | Marina Centre hotels from the SkyPark | [Singapore (2026) - 607.jpg](https://commons.wikimedia.org/wiki/File:Singapore_(2026)_-_607.jpg) |

Gaps: no recent close-up found for Asia Square, The Sail, Fairmont, Parkroyal or the MBFC residential towers. MBFC residential identity needs a map check. "Marina Bay Residences.jpg" (2026) on Commons shows only an anonymous glass top and was not used.

## 6. Logo inventory (v4 T5, 2026-12-01)

A logo goes on a face only where a photo dated 2025-26 shows it (design §3). The "as on the building" files are in `data/texture-refs/logos/building/<layer>.svg` (gitignored): the brand artwork recoloured to how it appears on the tower. Aspect is width / height of that file. Source pages were traced by matching each saved file's SHA-1 against Wikimedia; "not traced" means the lookup found no match before Wikimedia rate-limited it.

| Layer | Config id | Face | Dated evidence | Source | Aspect |
|---|---|---|---|---|---|
| `logo-hsbc` | `mbfc-t2` | bay face (east), just below the arched top | 2025-09-03, `mbfc-tower-2/00.jpg` | [HSBC logo (2018).svg](https://commons.wikimedia.org/wiki/File:HSBC_logo_(2018).svg), letters white | 3.718 |
| `logo-dbs` | `mbfc-t3` | bay face (east), right of centre, top floors | 2025-09-03, `mbfc-tower-3/00.jpg` | [DBS Bank Logo (alternative).svg](https://en.wikipedia.org/wiki/File:DBS_Bank_Logo_(alternative).svg) (en), letters white | 3.357 |
| `logo-standard-chartered` | `mbfc-t1` | bay face of the slanted crown | 2025-09-03, `mbfc-tower-1/00.jpg` | not traced; letters white | 2.544 |
| `logo-deutsche-bank` | `one-raffles-quay-north` | bay face (east), top floor | 2025-09-03, `one-raffles-quay/02.jpg` | [Deutsche Bank logo.svg](https://commons.wikimedia.org/wiki/File:Deutsche_Bank_logo.svg), white | 4.802 |
| `logo-oue` | `oue-bayfront` | bay face, top loggia band | 2025-09-03 and 2026-11, `oue-bayfront/01.jpg` | redrawn: "OUE" in Futura, white | 2.221 |
| `logo-keppel` | `ocean-financial-centre` | upper facet of the curved bay face | 2026-11, `ocean-financial-centre` via `uob-plaza/01.jpg` | [Keppel Ltd logo.svg](https://commons.wikimedia.org/wiki/File:Keppel_Ltd_logo.svg), letters white, red accent kept | 2.988 |
| `logo-revolut` | `16-collyer-quay` | bay face top band | 2026-11, `16-collyer-quay/00.jpg` | [Revolut logo.svg](https://commons.wikimedia.org/wiki/File:Revolut_logo.svg), white | 4.541 |
| `logo-onerafflesplace` | `one-raffles-place-t1` | east face top band | 2026-11, `one-raffles-place/02.jpg` | redrawn: "onerafflesplace" in Avenir Next, lime #a6ce39; leaf mark omitted | 6.508 |
| `logo-uob` | `uob-plaza-one` (east, north), `uob-plaza-two` (east) | crown | 2025-09-03, `uob-plaza/00.jpg`; 2026-11, `uob-plaza/01.jpg` | not traced; red mark, letters white | 3.568 |
| `logo-maybank` | `maybank-tower` | east face about 3 floors below the roof (a narrower panel on the north face) | 2025-09-03 and 2026-11 | [Maybank logo.svg](https://en.wikipedia.org/wiki/File:Maybank_logo.svg) (en), on a #ffc83d panel | 4.239 |
| `logo-ocbc` | `ocbc-centre` | top of the rounded end | 2026-08-14 per Commons metadata, `ocbc-centre/00.jpg`. **Doubtful:** the photo looks much older. Kept for the user's call at sign-off. | [Logo-ocbc.svg](https://commons.wikimedia.org/wiki/File:Logo-ocbc.svg), red | 3.701 |
| `logo-jp-morgan` | `capitaspring` | east face below the crown | 2025-09-03 and 2026-11, `capitaspring/01.jpg` | [J P Morgan Logo 2008 1.svg](https://commons.wikimedia.org/wiki/File:J_P_Morgan_Logo_2008_1.svg), white | 4.636 |
| `logo-mandarin-oriental` | `mandarin-oriental` | top band, bay face (and south face) | 2026-11, `mandarin-oriental/01.jpg` | [Mandarin Oriental Hotel Group logo.svg](https://commons.wikimedia.org/wiki/File:Mandarin_Oriental_Hotel_Group_logo.svg), wordmark crop, dark green #2f5d4a | 14.578 |
| `logo-mandarin-oriental-fan` | `mandarin-oriental` | top of the green corner stripe | 2026-11, `mandarin-oriental/01.jpg` (small) | same file, fan crop, white | 1.981 |
| `logo-pan-pacific` | `pan-pacific` | south face top band (towards MBS) | 2026-09-13, `pan-pacific/00.jpg`; 2026-11, `pan-pacific/02.jpg` | [Pan Pacific Hotels and Resorts logo.svg](https://en.wikipedia.org/wiki/File:Pan_Pacific_Hotels_and_Resorts_logo.svg) (en), crest + "PAN PACIFIC" only | 4.827 |
| `logo-fullerton-hotel` | `fullerton` (landmark) | bay-facing portico frieze | 2026, photo "Singapore (2026) - 155" (section 4) | set in Baskerville caps, gilt #c9a14a | 11.830 |

Dropped for lack of a 2025-26 photo of the face: **CONRAD** (newest photo 2023-08-17; the hotel was renamed in April 2025, so the sign may have changed), and the logos never seen on these towers (Citi, Westin, JW Marriott, Ritz-Carlton, Swissôtel, Parkroyal, Fairmont).

Other saved files and their sources: [Bank of China.svg](https://en.wikipedia.org/wiki/File:Bank_of_China.svg) (en), [Citi logo March 2023.svg](https://commons.wikimedia.org/wiki/File:Citi_logo_March_2023.svg), [ConradHotelsLogo.svg](https://commons.wikimedia.org/wiki/File:ConradHotelsLogo.svg), [Marina Bay Sands logo.svg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_logo.svg); jw-marriott, ritz-carlton, swissotel (+ 2016 png) and the MBS lockup png were not traced.

## 7. Open questions

- Which OSM ways are Marina Bay Residences, Marina Bay Suites and the unnamed 2013 block w116905047 in the MBFC block.
- Whether DBS, HSBC, Standard Chartered, J.P. Morgan and the hotel logos are lit at night (N1 does not show them).
- Hotel crown logos not seen: Parkroyal, Ritz-Carlton, Swissôtel, Fairmont, JW Marriott, Westin. Also Citi on Asia Square T1.
- Heights of the Marina Centre hotels (Mandarin Oriental, Parkroyal, Pan Pacific, Conrad, Ritz-Carlton, Fairmont): only floor counts are sourced. Use about 3.3 m per hotel floor plus the podium [~].
- MBFC tower heights: the Wikipedia list (T1 192, T2 245, T3 239) and the MBFC infobox (a list of five heights with no mapping) disagree with OSM (all 245).

- Outside `WORLD_BOX` (n 1.295) but seen behind Marina Centre from the bay: Suntec City Towers 1-3 (Tower 3 is OSM w46595148 at lat 1.2952; Towers 1-2 are not in `raw.json`), The Gateway (two knife-edge towers by I. M. Pei on Beach Road, about lat 1.299 [~]) and DUO (about lat 1.299 [~]). Without them the skyline north of Millenia Tower looks empty.

## Sources

- [Wikipedia list of tallest buildings in Singapore](https://en.wikipedia.org/wiki/List_of_tallest_buildings_in_Singapore) (heights and floors marked "list")
- [Marina Bay Financial Centre](https://en.wikipedia.org/wiki/Marina_Bay_Financial_Centre), [One Raffles Quay](https://en.wikipedia.org/wiki/One_Raffles_Quay), [Ocean Financial Centre](https://en.wikipedia.org/wiki/Ocean_Financial_Centre), [The Sail @ Marina Bay](https://en.wikipedia.org/wiki/The_Sail_@_Marina_Bay), [Asia Square](https://en.wikipedia.org/wiki/Asia_Square), [Marina Bay Suites](https://en.wikipedia.org/wiki/Marina_Bay_Suites)
- [UOB Plaza](https://en.wikipedia.org/wiki/UOB_Plaza), [One Raffles Place](https://en.wikipedia.org/wiki/One_Raffles_Place), [OCBC Centre](https://en.wikipedia.org/wiki/OCBC_Centre), [Maybank Tower (Singapore)](https://en.wikipedia.org/wiki/Maybank_Tower_(Singapore))
- [Mandarin Oriental, Singapore](https://en.wikipedia.org/wiki/Mandarin_Oriental,_Singapore), [Pan Pacific Singapore](https://en.wikipedia.org/wiki/Pan_Pacific_Singapore), [The Ritz-Carlton Millenia Singapore](https://en.wikipedia.org/wiki/The_Ritz-Carlton_Millenia_Singapore), [Millenia Tower](https://en.wikipedia.org/wiki/Millenia_Tower), [Swissôtel The Stamford](https://en.wikipedia.org/wiki/Swiss%C3%B4tel_The_Stamford), [South Beach Tower](https://en.wikipedia.org/wiki/South_Beach_Tower)
- [HSBC relocates HQ to MBFC with signage rights (2018)](https://www.about.hsbc.com.sg/news-and-media/hsbc-singapore-to-relocate-its-headquarters-to-mbfc), [HSBC opens MBFC head office (2022)](https://sg.finance.yahoo.com/news/pandemic-delay-hsbc-singapore-officially-025315681.html)
- [Conrad Centennial renamed (TTG Asia, 2025)](https://www.ttgasia.com/2025/04/17/conrad-centennial-singapore-gets-a-new-name/)
- [Revolut Collyer Quay office (TechNode, Oct 2026)](https://technode.global/2026/10/08/revolut-350m-singapore-collyer-quay-office/), [two facade logos (HRO, 2026)](https://www.humanresourcesonline.net/revolut-to-invest-nearly-s-350mn-in-singapore-with-new-collyer-quay-office)
- [ANZ consolidating at Marina One (Jan 2026)](https://www.freemalaysiatoday.com/category/business/2026/01/28/anz-to-consolidate-singapore-staff-in-one-office), [Keppel REIT / Allianz OFC stake](https://edgeprop.sg/property-news/allianz-pays-5373-million-20-stake-ocean-financial-centre)
- [IOI Properties buys Asia Square Tower 2 (2026)](https://www.bakermckenzie.com/en/newsroom/2026/04/ioi-properties-acquires-asia-square-tower-2)
- [OUE Bayfront (EdgeProp)](https://www.edgeprop.sg/property-news/oue-bayfront-spend-43-mil-unlock-22604-sq-ft-prime-office-space)
