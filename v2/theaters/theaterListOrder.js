// Public Census Gazetteer 2025 ZCTA representative point for 98122.
// This is a ZIP-area reference point, not a street address.
export const THEATER_SORT_ZIP = '98122';
const ZIP_REFERENCE = [47.609503, -122.295593];

// Fallbacks for venues without registry coordinates. Address points are from
// the Census Geocoder; Southcenter Mall uses King County's AMC venue point.
const VENUE_POINTS = Object.freeze({
  'amc-pacific-place-11': [47.61221, -122.33535], // 600 PINE ST
  'amc-oak-tree-6': [47.70159, -122.34450], // 10006 AURORA AVE N
  'amc-factoria-8': [47.57945, -122.16902], // 3505 FACTORIA BLVD SE
  'amc-alderwood-mall-16': [47.82908, -122.27765], // 18733 33RD AVE W
  'amc-southcenter-16': [47.45911, -122.25804], // 3600 SOUTHCENTER MALL
  'amc-kent-station-14': [47.38458, -122.23473], // 426 RAMSAY WAY
  'amc-woodinville-12': [47.75493, -122.15512], // 17640 GARDEN WAY NE
  'siff-cinema-downtown': [47.61391, -122.34134], // 2100 4TH AVE
  'siff-cinema-uptown': [47.62345, -122.35681], // 511 QUEEN ANNE AVE N
  'siff-film-center': [47.62321, -122.35457], // 167 REPUBLICAN ST
  'the-egyptian': [47.61517, -122.32200], // 805 E PINE ST
  'grand-illusion-varsity': [47.66060, -122.31323], // 4329 UNIVERSITY WAY NE, Census Geocoder
  'the-beacon': [47.56403, -122.28826], // 4405 RAINIER AVE S
  'northwest-film-forum': [47.61431, -122.31693], // 1515 12TH AVE
  'central-cinema': [47.61309, -122.30503], // 1411 21ST AVE
  'tasveer-film-center': [47.55920, -122.28569], // 4816 RAINIER AVE S
  'anderson-school-theater': [47.76260, -122.20759], // 18607 BOTHELL WAY NE
  'majestic-bay': [47.66873, -122.38341], // 2044 NW MARKET ST
  'paramount-theatre': [47.61354, -122.33185], // 911 PINE ST
  'the-moore-theatre': [47.61127, -122.34084], // 1932 2ND AVE
  'the-5th-avenue-theatre': [47.60884, -122.33380], // 1308 5TH AVE
});

function validPoint(lat, lng) {
  return Number.isFinite(lat) && Math.abs(lat) <= 90
    && Number.isFinite(lng) && Math.abs(lng) <= 180;
}

const radians = (degrees) => degrees * Math.PI / 180;

export function theaterDistanceFrom98122(theaterId, registryRecord) {
  const registryLat = registryRecord?.latitude;
  const registryLng = registryRecord?.longitude;
  const point = validPoint(registryLat, registryLng)
    ? [registryLat, registryLng]
    : VENUE_POINTS[theaterId];
  if (!Array.isArray(point)) return Infinity;
  const [lat, lng] = point;
  const [originLat, originLng] = ZIP_REFERENCE;
  // Great-circle (straight-line) miles, not driving distance.
  const a = Math.sin(radians(lat - originLat) / 2) ** 2
    + Math.cos(radians(originLat)) * Math.cos(radians(lat))
    * Math.sin(radians(lng - originLng) / 2) ** 2;
  return 3958.76 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function sortTheatersByFavoriteAndDistance(theaters, favoriteIds, theatersById) {
  return theaters
    .map((theater, index) => ({
      theater,
      index,
      favorite: favoriteIds.has(theater.id),
      distance: theaterDistanceFrom98122(theater.id, theatersById?.[theater.id]),
    }))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite)
      || a.distance - b.distance || a.index - b.index)
    .map(({ theater }) => theater);
}
