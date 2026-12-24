/** Editable city plan. Coordinates in metres, east is +x and south is +z. */
export type Point = readonly [number, number];
export const LAND_EAST = 1480;
export const LAND_NORTH = -1507;

export interface Street {
  at: number;
  width: number;
  name: string;
}

/** North-south streets, by x. */
export const AVENUES: readonly Street[] = [
  { at: -520, width: 24, name: "West Ring" },
  { at: -400, width: 16, name: "Lantern Street" },
  { at: -300, width: 16, name: "Foundry Street" },
  { at: -200, width: 16, name: "Long Drop" },
  { at: -100, width: 16, name: "Mercer Street" },
  { at: 0, width: 24, name: "Central Avenue" },
  { at: 110, width: 16, name: "Exchange Street" },
  { at: 220, width: 16, name: "Garden Street" },
  { at: 370, width: 16, name: "Orchard Street" },
  { at: 520, width: 24, name: "East Ring" },
];

/** East-west streets, by z. */
export const CROSS_STREETS: readonly Street[] = [
  { at: -520, width: 24, name: "North Ring" },
  { at: -420, width: 16, name: "Station Road" },
  { at: -330, width: 16, name: "Theatre Row" },
  { at: -240, width: 24, name: "Grand Street" },
  { at: -150, width: 16, name: "Market Street" },
  { at: -50, width: 18, name: "North Quay" },
  { at: 70, width: 18, name: "South Quay" },
  { at: 190, width: 16, name: "Mill Lane" },
  { at: 310, width: 16, name: "Cooper Road" },
  { at: 410, width: 16, name: "Kiln Road" },
  { at: 520, width: 24, name: "South Ring" },
];

export const CITY_HALF = 548; // limit of the original grid
export const WORLD_HALF = 620; // shadow texture half-width
export const RIVER = { z0: -20, z1: 40, waterY: -5 };
export const KERB_HEIGHT = 0.12;
export const SIDEWALK = 5;

/** Avenue indices that cross the river. Central Avenue is the drawbridge. */
export const BRIDGES: readonly number[] = [0, 2, 5, 7, 9];
export const DRAWBRIDGE = 5;
/** Long Drop has no bridge — it has ramps. */
export const RIVER_JUMP = 3;

export const RIVER_ROW = 5; // cell row between North Quay and South Quay

export interface CellRegion {
  i0: number;
  i1: number;
  j0: number;
  j1: number;
}

// Cell ranges (inclusive) that are merged into one open space.
export const HARBOUR_CELLS: CellRegion = { i0: 0, i1: 1, j0: 7, j1: 9 };
export const PARK_CELLS: CellRegion = { i0: 7, i1: 8, j0: 6, j1: 9 };

/** Runs down the west, along the south and off to the east; the rest is far out of sight. */
export const COAST_POINTS: readonly Point[] = [
  [-1100, -2600], [-1010, -1900], [-960, -1300], [-900, -1040], [-840, -900], [-770, -800], [-800, -690],
  [-745, -590], [-760, -470], [-725, -360], [-765, -250], [-740, -130], [-790, -44], [-600, -26], [-552, -22],
  [-552, 42], [-600, 46], [-770, 72], [-735, 170], [-750, 300], [-790, 410], [-755, 520], [-770, 640],
  [-690, 740], [-540, 735], [-430, 705], [-310, 725], [-210, 800], [-90, 850], [10, 930], [110, 992],
  [195, 955], [225, 850], [330, 745], [470, 715], [590, 765], [730, 835], [880, 855], [1010, 960],
  [1300, 1150], [1800, 1300], [2900, 1500], [2900, -2600],
];

export type RoadKind = "highway" | "street" | "dirt";

export interface RoadPlan {
  name: string;
  kind: RoadKind;
  half: number;
  points: Point[];
  softness: number;
  /** Lowest the road may lie, so it clears the beach. */
  floor?: number;
}

export const TOWER_SITES = [
  { x: -34, z: -304 },
  { x: 165, z: -210 },
  { x: 245, z: -607 },
  { x: 182, z: -606 },
  { x: 309, z: -611 },
  { x: 212, z: -651 },
  { x: 146, z: -594 },
  { x: 341, z: -589 },
];
export const LIGHTHOUSE = { x: 123, z: 942 };
export const TUNNEL = { x0: -120, x1: 140, z: -1080, floor: 12 };
export const TOWER_PLAZA = { x: 244, z: -613, hw: 118, hd: 56, y: 0.12 };
export const CIRCLE = { x: 770, z: -450, radius: 20 };
export const REPAIR_PLOTS = [
  { x: -592, z: -213, hw: 18, hd: 15 },
  { x: 15, z: 632, hw: 18, hd: 14 },
  { x: 635, z: -269, hw: 18, hd: 14 },
];

// First matching area wins. The label also sets the position on the full map.
export const GRID_DISTRICTS = [
  { name: "Hill Park", label: [370, 400], bounds: [220, 60, 548, 548] },
  { name: "Harbour", label: [-410, 350], bounds: [-548, 10, -200, 548] },
  { name: "Riverside", label: [5, 260], bounds: [-548, 10, 548, 548] },
  { name: "Old Town", label: [-350, -285], bounds: [-548, -548, -200, 10] },
  { name: "Eastside", label: [370, -285], bounds: [220, -548, 548, 10] },
  { name: "Downtown", label: [5, -285], bounds: [-548, -548, 548, 10] },
] as const;
export type District = (typeof GRID_DISTRICTS)[number]["name"];

export const OUTER_DISTRICTS = [
  { name: "Pine Ridge", label: [20, -1280], bounds: [-1100, -1600, 1500, -1010] },
  { name: "Highgate", label: [890, -897], bounds: [510, -1010, 1500, -740] },
  { name: "Spire District", label: [225, -666], bounds: [-90, -1010, 510, -548] },
  { name: "North Beach", label: [-600, -760], bounds: [-1100, -1010, -548, -60] },
  { name: "Birch Hollow", label: [-310, -730], bounds: [-548, -1010, -90, -548] },
  { name: "Eastbank Works", label: [1020, -160], bounds: [548, -310, 1500, 10] },
  { name: "Kingswood", label: [798, -490], bounds: [548, -740, 1500, -310] },
  { name: "Port Mason", label: [1150, 525], bounds: [900, 10, 1500, 1300] },
  { name: "The Meadows", label: [710, 470], bounds: [548, 10, 900, 1300] },
  { name: "West Beach", label: [-698, 270], bounds: [-1100, -60, -548, 470] },
  { name: "Harbour Point", label: [-625, 655], bounds: [-1100, 470, -548, 1200] },
  { name: "Lighthouse Point", label: [100, 1010], bounds: [-20, 800, 240, 1100] },
  { name: "South Shore", label: [-248, 666], bounds: [-548, 548, 548, 1200] },
] as const;

export const DISTRICTS = [...GRID_DISTRICTS, ...OUTER_DISTRICTS];

const street = (name: string, points: Point[]): RoadPlan => ({ name, kind: "street", half: 7.5, points, softness: 7 });

// The order matters: a road can only join one that is already there.
export const ROUTES: RoadPlan[] = [
  {
    name: "Coast Highway",
    kind: "highway",
    half: 12,
    softness: 26,
    points: [
      [-665, -250], [-654, -130], [-660, 10], [-652, 140], [-655, 280], [-684, 410], [-668, 530], [-600, 625],
      [-470, 640], [-330, 632], [-200, 690], [-85, 748], [40, 772], [165, 738], [285, 668], [430, 632],
      [590, 672], [715, 655], [795, 560], [800, 440], [810, 330],
    ],
  },
  street("Grand Street West", [[-520, -240], [-590, -237], [-665, -250]]),
  street("Harbour Road", [[-520, 520], [-590, 530], [-668, 530]]),
  street("Shore Road", [[0, 520], [-14, 610], [18, 690], [40, 772]]),
  street("Meadow Road", [[520, 310], [580, 316], [660, 344], [740, 338], [810, 330]]),
  street("Heron Lane", [[-520, -420], [-585, -428], [-640, -370], [-665, -250]]),
  street("Dune Lane", [[-520, 190], [-575, 198], [-604, 262], [-582, 335], [-604, 398], [-684, 410]]),
  street("Willow Lane", [[-300, 520], [-292, 580], [-210, 612], [-100, 596], [-10, 600]]),
  street("Orchard Bend", [[110, 520], [126, 580], [200, 606], [290, 586], [362, 582], [370, 520]]),
  street("Park Lane", [[520, 190], [590, 172], [676, 196], [704, 270], [660, 344]]),
  street("Barley Lane", [[520, 520], [600, 558], [684, 520], [694, 428], [660, 344]]),
  {
    name: "Lighthouse Track", kind: "dirt", half: 5, softness: 8, floor: 2.2,
    points: [[40, 772], [78, 846], [104, 900], [118, 928]],
  },

  // The return leg shares both ends with Coast Highway. Straight through the bore.
  {
    name: "Ridge Highway", kind: "highway", half: 12, softness: 22,
    points: [
      [810, 330], [824, 216], [890, 90], [937, -35], [1010, -170], [1140, -286],
      [1200, -453], [1170, -659], [1050, -773], [850, -781], [664, -842],
      [496, -997], [335, -1070], [220, -1080], [100, -1080], [-100, -1080], [-240, -1080],
      [-420, -1027], [-560, -900], [-696, -805], [-713, -647], [-690, -480], [-665, -250],
    ],
  },
  {
    name: "Pine Ridge Trail", kind: "dirt", half: 5, softness: 11,
    points: [
      [-560, -900], [-594, -990], [-733, -1070], [-724, -1188], [-580, -1282],
      [-422, -1216], [-326, -1268], [-400, -1384], [-215, -1420], [-113, -1310],
      [30, -1236], [194, -1330], [360, -1260], [580, -1120], [496, -997],
    ],
  },

  // Tower plaza and the northern terraces.
  street("Summit Boulevard", [[110, -520], [99, -616], [68, -738], [80, -861], [15, -921], [-144, -914], [-245, -983], [-300, -1068]]),
  street("Crown Way", [[370, -520], [384, -622], [354, -744], [378, -884], [496, -997]]),
  street("Exchange Walk", [[82, -693], [197, -694], [276, -677], [370, -681]]),
  street("Museum Drive", [[67, -788], [163, -824], [270, -813], [354, -744]]),
  street("Glass Lane", [[276, -677], [252, -740], [270, -813]]),
  street("Observatory Road", [[80, -861], [192, -938], [287, -910], [378, -884]]),
  street("Birch Avenue", [[-300, -520], [-282, -624], [-316, -715], [-417, -803], [-449, -915], [-420, -1027]]),
  street("Linden Road", [[-400, -520], [-429, -604], [-554, -650], [-612, -730], [-696, -805]]),
  street("Netmakers Row", [[-520, -520], [-573, -572], [-554, -650]]),
  street("Cove Drive", [[-690, -480], [-651, -585], [-697, -699]]),
  street("Ash Crescent", [[-429, -604], [-459, -726], [-417, -803]]),
  street("Fisher Lane", [[-554, -650], [-533, -753], [-560, -900]]),
  street("Briar Road", [[-429, -604], [-357, -634], [-282, -624]]),
  street("Hollow Road", [[-282, -624], [-164, -675], [-68, -643], [99, -616]]),
  street("Westminster", [[-100, -520], [-119, -590], [-164, -675]]),
  street("Copper Rise", [[-316, -715], [-214, -787], [-85, -758], [68, -738]]),
  street("Millers Way", [[-164, -675], [-160, -780]]),
  street("Chapel Lane", [[-417, -803], [-302, -874], [-144, -914]]),
  street("School Hill", [[-214, -787], [-221, -893]]),
  street("Fern Lane", [[-85, -758], [-61, -835], [-80, -924]]),

  // Four arcs keep the central island clear of through traffic.
  street("King's Circle", [[730, -450], [742, -478], [770, -490]]),
  street("King's Circle", [[770, -490], [798, -478], [810, -450]]),
  street("King's Circle", [[810, -450], [798, -422], [770, -410]]),
  street("King's Circle", [[770, -410], [742, -422], [730, -450]]),
  street("Station Road East", [[520, -420], [612, -408], [665, -430], [730, -450]]),
  street("High Street", [[810, -450], [954, -472], [1072, -435], [1200, -453]]),
  street("Royal Parade", [[770, -490], [750, -610], [770, -708], [850, -781]]),
  street("Kingswood Road", [[384, -622], [525, -593], [627, -620], [750, -610]]),
  street("Wren Close", [[520, -520], [588, -497], [657, -517], [627, -620]]),
  street("Rook Street", [[612, -408], [588, -497]]),
  street("Woodland Road", [[354, -744], [464, -777], [606, -706], [770, -708]]),
  street("Birch Cut", [[525, -593], [493, -674], [464, -777]]),
  street("Kingfisher", [[606, -706], [631, -767], [664, -842]]),
  street("The Downs", [[750, -610], [864, -562], [983, -640], [1170, -659]]),
  street("Pavilion Lane", [[954, -472], [943, -570], [983, -640]]),
  street("Dairy Hill", [[1072, -435], [1080, -552], [1040, -658]]),
  street("Freight Road", [[520, -240], [631, -242], [772, -270], [916, -242], [1010, -170]]),
  street("Depot Street", [[770, -410], [786, -335], [772, -270]]),
  street("Gasworks", [[916, -242], [903, -370], [954, -472]]),
  street("Tramway", [[903, -370], [1020, -341], [1140, -286]]),
  street("Brick Lane", [[631, -242], [672, -326], [665, -430]]),
  street("Canal Road", [[520, -150], [658, -120], [784, -135], [897, -99], [967, -96]]),
  street("Foundry Cut", [[772, -270], [732, -204], [784, -135]]),

  // Highgate and the woods beyond the highway.
  street("Logging Road", [[664, -842], [736, -1010], [932, -1115], [1120, -1037], [1300, -831], [1344, -613], [1200, -453]]),
  street("Highgate Hill", [[850, -781], [900, -927], [1050, -943], [1180, -976]]),
  street("Pines Lane", [[736, -1010], [832, -954], [900, -927]]),
  street("Clock Road", [[1050, -773], [1080, -845], [1050, -943]]),
  street("Abbey Hill", [[900, -927], [846, -1028], [932, -1115]]),
  street("Quarry Road", [[1140, -286], [1280, -224], [1390, -282], [1360, -456], [1344, -613]]),
  {
    name: "Forester Trail", kind: "dirt", half: 5, softness: 9,
    points: [[736, -1010], [645, -1160], [695, -1358], [906, -1306], [1044, -1389], [1277, -1284], [1214, -1152], [1120, -1037]],
  },

  // Port Mason on the far bank.
  street("Port Road", [[810, 330], [944, 338], [1110, 420], [1280, 392], [1367, 274], [1302, 135], [1088, 112], [890, 90]]),
  street("Ship Street", [[944, 338], [1076, 279], [1198, 265], [1280, 392]]),
  street("Seafarer Road", [[1110, 420], [1076, 279]]),
  street("Seafarer Road", [[1076, 279], [1088, 112]]),
  street("Pearl Street", [[1198, 265], [1180, 202], [1230, 128]]),
  street("Marina Drive", [[795, 560], [912, 690], [1111, 760], [1308, 702], [1372, 529], [1280, 392]]),
  street("Customs Road", [[944, 338], [934, 496], [1015, 600], [1111, 760]]),
  street("Salt Lane", [[1110, 420], [1146, 520], [1094, 578], [1015, 600]]),
  street("Ferry Road", [[1146, 520], [1265, 555], [1372, 529]]),
  street("Mariners Bend", [[1094, 578], [1212, 653], [1308, 702]]),
  street("Palm Drive", [[912, 690], [920, 600], [934, 496]]),
  street("Beach Road", [[912, 690], [1025, 828], [1212, 940], [1344, 885], [1308, 702]]),

  // Diagonal links through individual city blocks, joining existing signal nodes.
  street("Lantern Cut", [[-520, -330], [-458, -354], [-400, -420]]),
  street("Foundry Bend", [[-400, -420], [-337, -483], [-300, -520]]),
  street("Malt Street", [[-300, -330], [-240, -372], [-200, -420]]),
  street("Malt Street", [[-200, -420], [-142, -455], [-100, -520]]),
  street("Arcade", [[0, -420], [42, -449], [110, -520]]),
  street("Arcade", [[110, -520], [174, -485], [220, -420]]),
  street("Union Drive", [[370, -520], [433, -448], [520, -420]]),
  street("Union Drive", [[520, -420], [456, -359], [370, -330]]),
  street("Opera Way", [[370, -330], [282, -300], [220, -240]]),
  street("Opera Way", [[220, -240], [272, -174], [370, -150]]),
  street("Quay Approach", [[370, -150], [461, -125], [520, -50]]),
  street("Guild Road", [[-520, -240], [-472, -174], [-400, -150]]),
  street("Guild Road", [[-400, -150], [-355, -91], [-300, -50]]),
  street("Mercer Cut", [[-200, -240], [-132, -210], [-100, -150]]),
  street("Mill Approach", [[-400, 70], [-350, 144], [-300, 190]]),
  street("Cotton Road", [[-300, 190], [-220, 232], [-200, 310]]),
  street("Cotton Road", [[-200, 310], [-164, 383], [-100, 410]]),
  street("Cotton Road", [[-100, 410], [-23, 458], [0, 520]]),
  street("Bank Street", [[0, 310], [38, 228], [110, 190]]),
  street("Bank Street", [[110, 190], [171, 166], [220, 70]]),
  street("Garden Bend", [[110, 520], [149, 456], [220, 410]]),
];
