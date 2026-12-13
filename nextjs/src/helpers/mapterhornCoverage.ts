import manifest from "./mapterhorn-manifest.json";

const GLOBAL_MAX_ZOOM = 12;
const REGION_ZOOM = 6;

const regionalMaxZoom = new Map<string, number>();

for (const archive of manifest.items) {
    const match = archive.name.match(/^6-(\d+)-(\d+)\.pmtiles$/);

    if (!match) continue;

    const [, x, y] = match;

    regionalMaxZoom.set(`${x}/${y}`, archive.max_zoom);
}

export function getMaxAvailableZoom(
    z: number,
    x: number,
    y: number
): number {
    if (z < REGION_ZOOM) {
        return GLOBAL_MAX_ZOOM;
    }

    const scale = 2 ** (z - REGION_ZOOM);

    const regionX = Math.floor(x / scale);
    const regionY = Math.floor(y / scale);

    return regionalMaxZoom.get(`${regionX}/${regionY}`) ?? GLOBAL_MAX_ZOOM;
}
