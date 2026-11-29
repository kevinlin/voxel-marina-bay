# Texture sources (studied 2026-11-29)

Inputs for the voxel PBR textures ([design](../specs/design_textures-weapons-help.md)). Reference photos are local only (`data/texture-refs/`, gitignored, 2048 px downloads from Wikimedia Commons). Only generated textures ship.

## Landmark reference photos (Wikimedia Commons, dated by EXIF)

Used as `--ref` inputs when generating the landmark swatches. Close-up daytime coverage is thin for ArtScience and the Esplanade sunshades; the swatches lean on the descriptions below as much as the photos.

| Surface | Local file | Taken | Source |
|---|---|---|---|
| mbs-glass | `data/texture-refs/mbs-glass/00.jpg` | 2024-05-13 | [Marina Bay Sands 13-05-2024(10).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_13-05-2024(10).jpg) |
| mbs-glass | `data/texture-refs/mbs-glass/01.jpg` | 2024-05-13 | [Marina Bay Sands 13-05-2024(11).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_13-05-2024(11).jpg) |
| mbs-glass | `data/texture-refs/mbs-glass/02.jpg` | 2025-09-03 | [Marina Bay Sands 20250903 (1).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_20250903_(1).jpg) |
| mbs-glass | `data/texture-refs/mbs-glass/03.jpg` | 2025-09-03 | [Marina Bay Sands 20250903 (2).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_20250903_(2).jpg) |
| mbs-glass | `data/texture-refs/mbs-glass/04.jpg` | 2025-02-18 | [Marina Bay Sands (2025, Gardens by the Bay view).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_(2025,_Gardens_by_the_Bay_view).jpg) |
| mbs-skypark | `data/texture-refs/mbs-skypark/00.jpg` | 2024-05-13 | [Marina Bay Sands 13-05-2024(10).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_13-05-2024(10).jpg) |
| mbs-skypark | `data/texture-refs/mbs-skypark/01.jpg` | 2024-05-13 | [Marina Bay Sands 13-05-2024(11).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_13-05-2024(11).jpg) |
| mbs-skypark | `data/texture-refs/mbs-skypark/02.jpg` | 2025-09-03 | [Marina Bay Sands 20250903 (2).jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_20250903_(2).jpg) |
| mbs-skypark | `data/texture-refs/mbs-skypark/03.jpg` | 2026-01-10 | [Marina Bay Sands Singapore 2026 2.jpg](https://commons.wikimedia.org/wiki/File:Marina_Bay_Sands_Singapore_2026_2.jpg) |
| artscience-skin | `data/texture-refs/artscience-skin/00.jpg` | 2024-01-09 | [Singapore Skyline and ArtScience Museum.jpg](https://commons.wikimedia.org/wiki/File:Singapore_Skyline_and_ArtScience_Museum.jpg) |
| artscience-skin | `data/texture-refs/artscience-skin/01.jpg` | 2024-11-01 | [Downtown Singapore, 1 November 2024 (54212697906).jpg](https://commons.wikimedia.org/wiki/File:Downtown_Singapore,_1_November_2024_(54212697906).jpg) |
| esplanade-fin | `data/texture-refs/esplanade-fin/00.jpg` | 2024-05-12 | [Esplanade 12-05-2024(2).jpg](https://commons.wikimedia.org/wiki/File:Esplanade_12-05-2024(2).jpg) |
| esplanade-fin | `data/texture-refs/esplanade-fin/01.jpg` | 2024-05-12 | [Esplanade 12-05-2024.jpg](https://commons.wikimedia.org/wiki/File:Esplanade_12-05-2024.jpg) |
| esplanade-fin | `data/texture-refs/esplanade-fin/02.jpg` | 2024-02-05 | [Esplanade - Theatres on the Bay at night, Singapore, 20240205 1933 6000.jpg](https://commons.wikimedia.org/wiki/File:Esplanade_-_Theatres_on_the_Bay_at_night,_Singapore,_20240205_1933_6000.jpg) |
| esplanade-fin | `data/texture-refs/esplanade-fin/03.jpg` | 2024-02-05 | [Esplanade - Theatres on the Bay at night, Singapore, 20240205 1935 6012.jpg](https://commons.wikimedia.org/wiki/File:Esplanade_-_Theatres_on_the_Bay_at_night,_Singapore,_20240205_1935_6012.jpg) |
| helix-steel | `data/texture-refs/helix-steel/00.jpg` | 2024-11-01 | [Downtown Singapore, 1 November 2024 (54212697906).jpg](https://commons.wikimedia.org/wiki/File:Downtown_Singapore,_1_November_2024_(54212697906).jpg) |
| helix-steel | `data/texture-refs/helix-steel/01.jpg` | 2024-01-21 | [Helix Bridge at night, Singapore, 20240121 2041 2875.jpg](https://commons.wikimedia.org/wiki/File:Helix_Bridge_at_night,_Singapore,_20240121_2041_2875.jpg) |
| supertree | `data/texture-refs/supertree/00.jpg` | 2024-05-16 | [Gardens by the Bay 16-05-2024(218).jpg](https://commons.wikimedia.org/wiki/File:Gardens_by_the_Bay_16-05-2024(218).jpg) |
| supertree | `data/texture-refs/supertree/01.jpg` | 2024-05-16 | [Gardens by the Bay 16-05-2024(220).jpg](https://commons.wikimedia.org/wiki/File:Gardens_by_the_Bay_16-05-2024(220).jpg) |
| supertree | `data/texture-refs/supertree/02.jpg` | 2024-05-16 | [Gardens by the Bay 16-05-2024(223).jpg](https://commons.wikimedia.org/wiki/File:Gardens_by_the_Bay_16-05-2024(223).jpg) |
| cbd-glass | `data/texture-refs/cbd-glass/00.jpg` | 2025-03-02 | [Cropped to Guoco Tower, SG (2025) - img 01.jpg](https://commons.wikimedia.org/wiki/File:Cropped_to_Guoco_Tower,_SG_(2025)_-_img_01.jpg) |
| cbd-glass | `data/texture-refs/cbd-glass/01.jpg` | 2025-03-02 | [Cropped to Guoco Tower, SG (2025) - img 02.jpg](https://commons.wikimedia.org/wiki/File:Cropped_to_Guoco_Tower,_SG_(2025)_-_img_02.jpg) |

What each surface should show (from the photos):

- **mbs-glass:** blue-green reflective glass in tall vertical strips, thin light-grey horizontal spandrel bands every floor (about 3.2 m), slim vertical mullions about 1.5 m apart.
- **mbs-skypark:** smooth white-grey metal cladding on the SkyPark underside and edge, long panels running along the deck, faint seams.
- **artscience-skin:** white fibre-reinforced polymer skin, large smooth curved panels with fine seams, slight off-white mottling.
- **esplanade-fin:** silver-grey aluminium sunshades in a triangular lattice over glass, each fin a folded triangle, gold-tinted where lit.
- **helix-steel:** brushed stainless steel tubes and struts, small bolted joints, light grey with soft highlights.
- **supertree:** dense vertical garden on a dark steel frame: ferns, bromeliads, creepers, purple-green leaves over a lattice of dark trunks.
- **cbd-glass:** dark blue-grey curtain wall (Guoco Tower style), square panes about 1.5 m with thin dark mullions and floor bands.

## Generic materials: CC0 scanned PBR sets (ambientCG)

Picked from previews for a modern tropical city. All CC0. Download the 1K-JPG zip: Color, NormalGL, Roughness.

| Material | ambientCG asset | URL |
|---|---|---|
| concrete | Concrete042A | https://ambientcg.com/view?id=Concrete042A |
| steel | MetalPlates004 | https://ambientcg.com/view?id=MetalPlates004 |
| frame | Metal028 | https://ambientcg.com/view?id=Metal028 |
| stone | Granite002A | https://ambientcg.com/view?id=Granite002A |
| white | Plaster001 | https://ambientcg.com/view?id=Plaster001 |
| paving | PavingStones128 | https://ambientcg.com/view?id=PavingStones128 |
| roof | Gravel043 | https://ambientcg.com/view?id=Gravel043 |
| foliage | Grass004 | https://ambientcg.com/view?id=Grass004 |
| trunk | Bark014 | https://ambientcg.com/view?id=Bark014 |
| soil | Ground103 | https://ambientcg.com/view?id=Ground103 |
| anchor | Concrete030 | https://ambientcg.com/view?id=Concrete030 |

Download URL pattern (ambientCG API v2 `downloadData`): `https://ambientcg.com/get?file=<AssetId>_1K-JPG.zip`.
