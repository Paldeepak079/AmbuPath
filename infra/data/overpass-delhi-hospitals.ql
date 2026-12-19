[out:json][timeout:60];
// NCT of Delhi bounding box (matches wider Delhi region)
// Output can be imported directly via:
//   pnpm exec tsx infra/data/import-hospitals.ts --format overpass --file delhi-hospitals.json
(
  node["amenity"="hospital"](28.40,76.84,28.88,77.35);
  way["amenity"="hospital"](28.40,76.84,28.88,77.35);
  relation["amenity"="hospital"](28.40,76.84,28.88,77.35);
);
out center tags;
