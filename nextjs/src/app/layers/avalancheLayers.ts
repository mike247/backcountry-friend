import { PolygonLayer } from "deck.gl";
import { _TerrainExtension as TerrainExtension } from "@deck.gl/extensions";
import { Device, Texture } from "@luma.gl/core";
import { AvalancheLayer, AvalancheRegion } from "@/reducers/state";
import { Forecast } from "@/reducers/forecastTypes";
import { AvalancheUniformProps } from "../shaders/uniforms";

export type PreparedAvalancheRegion = {
  region: AvalancheRegion;
  texture: Texture;
  avalancheUniforms: AvalancheUniformProps;
  maximumLikelihood: 0 | 1 | 2 | 3 | 4 | 5;
};

type TextureCacheEntry = {
  promise: Promise<Texture>;
  signal?: AbortSignal;
};

const maskTextureCache = new WeakMap<
  Device,
  Map<string, TextureCacheEntry>
>();

function loadImage(
  src: string,
  signal?: AbortSignal
): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();

    const cleanup = () => signal?.removeEventListener("abort", handleAbort);
    const handleAbort = () => {
      cleanup();
      image.src = "";
      reject(new DOMException("Image load aborted", "AbortError"));
    };

    if (signal?.aborted) {
      handleAbort();
      return;
    }

    image.onload = () => {
      cleanup();
      resolve(image);
    };
    image.onerror = (error) => {
      cleanup();
      reject(error);
    };
    signal?.addEventListener("abort", handleAbort, { once: true });
    image.src = src;
  });
}

function createMaskTexture(
  device: Device,
  src: string,
  signal?: AbortSignal
): Promise<Texture> {
  let deviceTextures = maskTextureCache.get(device);
  if (!deviceTextures) {
    deviceTextures = new Map();
    maskTextureCache.set(device, deviceTextures);
  }

  const cachedTexture = deviceTextures.get(src);
  if (cachedTexture && !cachedTexture.signal?.aborted) {
    return cachedTexture.promise;
  }

  const texturePromise = loadImage(src, signal).then((image) => {
    return device.createTexture({
      data: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
    });
  });

  const cacheEntry = { promise: texturePromise, signal };
  deviceTextures.set(src, cacheEntry);
  texturePromise.then(
    () => {
      cacheEntry.signal = undefined;
    },
    () => {
      if (deviceTextures.get(src) === cacheEntry) deviceTextures.delete(src);
    }
  );
  return texturePromise;
}

function getMetersPerPixel(latitude: number, zoom: number): number {
  const earthCircumference = 40075016.686;
  return (
    (earthCircumference * Math.cos((latitude * Math.PI) / 180)) /
    (Math.pow(2, zoom) * 512)
  );
}


const likelihoodColor: {
  0: [number, number, number];
  1: [number, number, number];
  2: [number, number, number];
  3: [number, number, number];
  4: [number, number, number];
  5: [number, number, number];
} = {
  0: [0.847, 0.847, 0.847],
  1: [0.329, 0.733, 0.318],
  2: [1.0, 0.957, 0.125],
  3: [0.973, 0.592, 0.173],
  4: [0.941, 0.165, 0.165],
  5: [0, 0, 0],
};

const consolidateForecasts = (regionForecast: Forecast | undefined) => {
  const baseAspects = {
    n: 0,
    ne: 0,
    e: 0,
    se: 0,
    s: 0,
    sw: 0,
    w: 0,
    nw: 0,
  };

  const consolidatedForecast: Record<string, Record<string, number>> = {
    ha: { ...baseAspects },
    a: { ...baseAspects },
    sa: { ...baseAspects },
  };

  if (regionForecast) {
    for (const danger of regionForecast.avalancheDangers) {
      if (!danger) continue;
      const likelihood = danger.likelihood ?? 0;

      for (const key of Object.keys(consolidatedForecast)) {
        const aspects = danger.aspects?.[key];
        if (!aspects) continue;

        for (const aspect of Object.keys(baseAspects)) {
          if (aspects[aspect] >= 0) {
            consolidatedForecast[key][aspect] = Math.max(
              consolidatedForecast[key][aspect],
              aspects[aspect] > 0 ? aspects[aspect] : likelihood
            );
          }
        }
      }
    }
  }

  return consolidatedForecast;
};

export const prepareAvalancheRegions = async ({
  device,
  avalancheLayer,
  forecast,
  signal,
}: {
  device: Device;
  avalancheLayer: AvalancheLayer;
  forecast: Forecast[];
  signal?: AbortSignal;
}): Promise<PreparedAvalancheRegion[]> => {
  return Promise.all(
    avalancheLayer.regions.map(async (region) => {
      const regionForecast = forecast.find(
        (item) => item.regionId === region.regionId
      );
      const consolidatedForecast = consolidateForecasts(regionForecast);
      const avalancheUniforms: AvalancheUniformProps = Object.keys(
        consolidatedForecast
      ).reduce(
        (out, altitude) => {
          const aspects = consolidatedForecast[altitude];
          Object.keys(aspects).forEach((aspect) => {
            const key = `${altitude}_${aspect}` as keyof Omit<
              AvalancheUniformProps,
              "ha_min" | "a_min"
            >;
            const likelihood = aspects[aspect] as 0 | 1 | 2 | 3 | 4 | 5;
            const color = likelihoodColor[likelihood];
            out[key] = color;
          });

          return out;
        },
        {
          ha_min: regionForecast?.altitudeDanger[0].altitudeFrom ?? 0,
          a_min: regionForecast?.altitudeDanger[1].altitudeFrom ?? 0,
        } as AvalancheUniformProps
      );

      const max = Math.max(
        ...Object.values(consolidatedForecast).flatMap((aspect) =>
          Object.values(aspect)
        )
      ) as 0 | 1 | 2 | 3 | 4 | 5;

      return {
        region,
        texture: await createMaskTexture(device, region.mask, signal),
        avalancheUniforms,
        maximumLikelihood: max,
      };
    })
  );
};

export const createAvalanchePolygons = (
  preparedRegions: PreparedAvalancheRegion[],
  threeDimensions: boolean
) => {
  const terrainExtensions = threeDimensions ? [new TerrainExtension()] : [];

  return preparedRegions.map(({ region, maximumLikelihood }) => {
    return new PolygonLayer<{
      points: [longitude: number, latitude: number][];
    }>({
      id: region.id + "-polygon" + threeDimensions,
      data: [{ points: region.bounds }],
      getPolygon: (item) => item.points,
      getLineColor: likelihoodColor[maximumLikelihood].map(
        (color) => color * 255
      ) as [number, number, number],
      filled: false,
      getLineWidth: 5,
      stroked: true,
      lineWidthUnits: "pixels",
      extensions: terrainExtensions,
      opacity: 1,
    });
  });
};

