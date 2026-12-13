const BASE_URL = "https://tiles.mapterhorn.com";

const MISSING_TILE_TTL = 24 * 60 * 60 * 1000;
const MAX_MISSING_TILES = 50_000;

type TileResult =
  | { status: 200; buffer: Buffer }
  | { status: 404; buffer: null };

const missingTiles = new Map<string, number>();

const inFlight = new Map<string, Promise<TileResult>>();

const stats = {
  upstreamRequests: 0,
  upstream404s: 0,
  negativeCacheHits: 0,
  deduplicatedRequests: 0,
};

export async function fetchElevationTile(
  z: number,
  x: number,
  y: number
): Promise<TileResult> {
  const key = `${z}/${x}/${y}`;

  // Check negative cache.
  const missingUntil = missingTiles.get(key);

  if (missingUntil && missingUntil > Date.now()) {
    stats.negativeCacheHits++;

    return {
      status: 404,
      buffer: null,
    };
  }

  missingTiles.delete(key);

  // Reuse an existing concurrent request.
  const pending = inFlight.get(key);

  if (pending) {
    stats.deduplicatedRequests++;
    return pending;
  }

  const promise = (async (): Promise<TileResult> => {
    stats.upstreamRequests++;

    const response = await fetch(
      `${BASE_URL}/${key}.webp`,
      {
        next: { revalidate: 86400 },
        signal: AbortSignal.timeout(15000),
      }
    );

    if (response.status === 404) {
      stats.upstream404s++;

      missingTiles.set(
        key,
        Date.now() + MISSING_TILE_TTL
      );

      // Prevent unbounded memory growth.
      if (missingTiles.size > MAX_MISSING_TILES) {
        const oldest = missingTiles.keys().next().value;

        if (oldest !== undefined) {
          missingTiles.delete(oldest);
        }
      }

      return {
        status: 404,
        buffer: null,
      };
    }

    if (!response.ok) {
      throw new Error(
        `Mapterhorn ${response.status}: ${key}`
      );
    }

    return {
      status: 200,
      buffer: Buffer.from(await response.arrayBuffer()),
    };
  })();

  inFlight.set(key, promise);

  try {
    return await promise;
  } finally {
    inFlight.delete(key);
  }
}

export function getElevationCacheStats() {
  return {
    ...stats,
    missingTiles: missingTiles.size,
    inFlightRequests: inFlight.size,
    avoidedRequests:
      stats.negativeCacheHits +
      stats.deduplicatedRequests,
  };
}