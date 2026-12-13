import { COORDINATE_SYSTEM } from "@deck.gl/core";
import type { TextureSource, UpdateParameters } from "@deck.gl/core";
import {
  TerrainLayer,
  TileLayer,
  _Tile2DHeader as Tile2DHeader,
} from "@deck.gl/geo-layers";
import type { TerrainLayerProps, TileLayerProps } from "@deck.gl/geo-layers";
import { SimpleMeshLayer } from "@deck.gl/mesh-layers";
import type { SimpleMeshLayerProps } from "@deck.gl/mesh-layers";
import type { ShaderModule, UniformTypes } from "@luma.gl/shadertools";
import type { MeshAttributes } from "@loaders.gl/schema";
import { lngLatToWorld } from "@math.gl/web-mercator";
import { AvalancheLayer, ShaderLayer } from "@/reducers/state";
import {
  avalanceUniformModule,
  AvalancheUniformProps,
} from "../shaders/uniforms";
import { PreparedAvalancheRegion } from "./avalancheLayers";
import { mapterhornUrlBuilder } from "@/reducers/utils";

const MAPTERHORN_ELEVATION_DECODER = {
  rScaler: 256,
  gScaler: 1,
  bScaler: 1 / 256,
  offset: -32768,
};

const DUMMY_DATA = [1];
const EMPTY_FORECAST_REGIONS: PreparedAvalancheRegion[] = [];

type TerrainStyleUniformProps = {
  slopeEnabled: number;
  slopeOpacity: number;
  slopeCutoffAngle: number;
  slopeCutoffElevation: number;
  avalancheEnabled: number;
  avalancheOpacity: number;
  forecastOnly: number;
  forecastOpacity: number;
  maskBounds: [number, number, number, number];
  demTileMeters: number;
  demDecoder: [number, number, number, number];
};

const terrainStyleUniforms = `\
  uniform terrainStyleUniforms {
    float slopeEnabled;
    float slopeOpacity;
    float slopeCutoffAngle;
    float slopeCutoffElevation;
    float avalancheEnabled;
    float avalancheOpacity;
    float forecastOnly;
    float forecastOpacity;
    vec4 maskBounds;
    float demTileMeters;
    vec4 demDecoder;
  } terrainStyle;
`;

const terrainStyleModule = {
  name: "terrainStyle",
  vs: `${terrainStyleUniforms}
    out vec2 terrainAbsolutePosition;
  `,
  fs: `${terrainStyleUniforms}
    in vec2 terrainAbsolutePosition;
    // Declare the base mesh sampler before luma.gl assembles the hook.
    uniform highp sampler2D sampler;
    uniform sampler2D forecastMaskTexture;
  `,
  uniformTypes: {
    slopeEnabled: "f32",
    slopeOpacity: "f32",
    slopeCutoffAngle: "f32",
    slopeCutoffElevation: "f32",
    avalancheEnabled: "f32",
    avalancheOpacity: "f32",
    forecastOnly: "f32",
    forecastOpacity: "f32",
    maskBounds: "vec4<f32>",
    demTileMeters: "f32",
    demDecoder: "vec4<f32>",
  } as const satisfies UniformTypes<TerrainStyleUniformProps>,
  inject: {
    "vs:#main-end": `
      terrainAbsolutePosition = position_commonspace.xy + project.commonOrigin.xy;
    `,
    "fs:#decl": `
      struct TerrainSample {
        float elevation;
        float slope;
        float aspect;
      };

      float decodeTerrainElevation(vec3 rgb) {
        return dot(rgb * 255.0, terrainStyle.demDecoder.xyz)
          + terrainStyle.demDecoder.w;
      }

      float sampleTerrainElevation(highp sampler2D dem, vec2 uv) {
        // Sample the base DEM level regardless of camera pitch or zoom.
        return decodeTerrainElevation(textureLod(dem, uv, 0.0).rgb);
      }

      TerrainSample sampleTerrainDEM(highp sampler2D dem, vec2 uv) {
        vec2 dimensions = vec2(textureSize(dem, 0));
        vec2 texelSize = 1.0 / dimensions;
        vec2 pixelSize = terrainStyle.demTileMeters / dimensions;

        float center = sampleTerrainElevation(dem, uv);
        float left = sampleTerrainElevation(dem, uv - vec2(texelSize.x, 0.0));
        float right = sampleTerrainElevation(dem, uv + vec2(texelSize.x, 0.0));
        float up = sampleTerrainElevation(dem, uv - vec2(0.0, texelSize.y));
        float down = sampleTerrainElevation(dem, uv + vec2(0.0, texelSize.y));

        // Same central-difference calculation as the corrected 2D shader.
        vec2 gradient = vec2(right - left, down - up) / (2.0 * pixelSize);
        float magnitude = length(gradient);
        float slope = degrees(atan(magnitude));

        // Terrain UV coordinates increase eastward and southward.
        // The aspect is the downhill compass bearing, not the uphill gradient.
        float aspect = -1.0;
        if (magnitude > 0.000001) {
          if (gradient.y == 0.0) {
            aspect = gradient.x < 0.0 ? 90.0 : 270.0;
          } else {
            aspect = mod(degrees(atan(-gradient.x, gradient.y)) + 360.0, 360.0);
          }
        }

        return TerrainSample(center, slope, aspect);
      }

      vec4 applyTerrainOverlay(vec4 baseColor, vec4 overlayColor) {
        float alpha = overlayColor.a + baseColor.a * (1.0 - overlayColor.a);
        if (alpha <= 0.0) return vec4(0.0);
        vec3 rgb = (
          overlayColor.rgb * overlayColor.a +
          baseColor.rgb * baseColor.a * (1.0 - overlayColor.a)
        ) / alpha;
        return vec4(rgb, alpha);
      }

      vec4 terrainSlopeColor(float slope, float elevation) {
        if (slope < terrainStyle.slopeCutoffAngle || elevation < terrainStyle.slopeCutoffElevation) {
          return vec4(0.0);
        }

        float t = clamp(slope / 90.0, 0.0, 1.0);
        if (t < 0.33) {
          return vec4(mix(vec3(0.0, 1.0, 0.0), vec3(1.0, 1.0, 0.0), t / 0.4), terrainStyle.slopeOpacity);
        }
        if (t < 0.66) {
          return vec4(mix(vec3(1.0, 1.0, 0.0), vec3(1.0, 0.0, 0.0), (t - 0.4) / 0.26), terrainStyle.slopeOpacity);
        }
        if (t < 1.0) {
          return vec4(mix(vec3(1.0, 0.0, 0.0), vec3(0.0), (t - 0.6) / 0.34), terrainStyle.slopeOpacity);
        }
        return vec4(0.0, 0.0, 0.0, terrainStyle.slopeOpacity);
      }

      vec4 terrainAvalancheColor(float slope) {
        float t = slope / 90.0;
        if (t < 0.33 || t >= 0.55) return vec4(0.0);
        if (t < 0.43) {
          float k = (t - 0.33) / 0.1;
          return mix(
            vec4(1.0, 1.0, 0.0, terrainStyle.avalancheOpacity / 2.0),
            vec4(1.0, 0.0, 0.0, terrainStyle.avalancheOpacity),
            k
          );
        }
        float k = (t - 0.43) / 0.12;
        return mix(
          vec4(1.0, 0.0, 0.0, terrainStyle.avalancheOpacity),
          vec4(1.0, 1.0, 0.0, terrainStyle.avalancheOpacity / 2.0),
          k
        );
      }

      bool terrainHasData(vec3 value) {
        return any(notEqual(value, vec3(0.847)));
      }

      vec3 terrainAspectColor(float elevation, float aspect) {
        bool north = aspect > 337.5 || aspect <= 22.5;
        bool northEast = aspect > 22.5 && aspect <= 67.5;
        bool east = aspect > 67.5 && aspect <= 112.5;
        bool southEast = aspect > 112.5 && aspect <= 157.5;
        bool south = aspect > 157.5 && aspect <= 202.5;
        bool southWest = aspect > 202.5 && aspect <= 247.5;
        bool west = aspect > 247.5 && aspect <= 292.5;
        bool northWest = aspect > 292.5 && aspect <= 337.5;

        vec3 value = vec3(0.847);
        if (elevation >= avalanche.ha_min) {
          if (north) value = avalanche.ha_n;
          else if (northEast) value = avalanche.ha_ne;
          else if (east) value = avalanche.ha_e;
          else if (southEast) value = avalanche.ha_se;
          else if (south) value = avalanche.ha_s;
          else if (southWest) value = avalanche.ha_sw;
          else if (west) value = avalanche.ha_w;
          else if (northWest) value = avalanche.ha_nw;
        } else if (elevation >= avalanche.a_min) {
          if (north) value = avalanche.a_n;
          else if (northEast) value = avalanche.a_ne;
          else if (east) value = avalanche.a_e;
          else if (southEast) value = avalanche.a_se;
          else if (south) value = avalanche.a_s;
          else if (southWest) value = avalanche.a_sw;
          else if (west) value = avalanche.a_w;
          else if (northWest) value = avalanche.a_nw;
        } else {
          if (north) value = avalanche.sa_n;
          else if (northEast) value = avalanche.sa_ne;
          else if (east) value = avalanche.sa_e;
          else if (southEast) value = avalanche.sa_se;
          else if (south) value = avalanche.sa_s;
          else if (southWest) value = avalanche.sa_sw;
          else if (west) value = avalanche.sa_w;
          else if (northWest) value = avalanche.sa_nw;
        }
        return value;
      }
    `,
    "fs:DECKGL_FILTER_COLOR": {
      order: 100,
      injection: `
      if (!simpleMesh.hasTexture) discard;

      // Reject pixels outside the forecast mask before sampling the DEM.
      if (terrainStyle.forecastOnly > 0.5) {
        vec2 maskSize = terrainStyle.maskBounds.zw - terrainStyle.maskBounds.xy;
        if (any(lessThanEqual(maskSize, vec2(0.0)))) discard;

        vec2 maskUV = (terrainAbsolutePosition - terrainStyle.maskBounds.xy) / maskSize;
        bool insideMask = all(greaterThanEqual(maskUV, vec2(0.0))) && all(lessThanEqual(maskUV, vec2(1.0)));
        if (!insideMask || texture(forecastMaskTexture, maskUV).r < 0.5) discard;
      }

      // SimpleMeshLayer supplies the DEM texture and interpolated mesh UVs.
      TerrainSample terrain = sampleTerrainDEM(sampler, geometry.uv);

      if (terrainStyle.forecastOnly > 0.5) {
        if (terrain.aspect < 0.0) discard;
        vec3 forecastColor = terrainAspectColor(terrain.elevation, terrain.aspect);
        if (!terrainHasData(forecastColor)) discard;
        color = vec4(forecastColor, terrainStyle.forecastOpacity);
      } else {
        vec4 terrainOverlay = vec4(0.0);
        if (terrainStyle.slopeEnabled > 0.5) {
          terrainOverlay = applyTerrainOverlay(terrainOverlay, terrainSlopeColor(terrain.slope, terrain.elevation));
        }
        if (terrainStyle.avalancheEnabled > 0.5) {
          terrainOverlay = applyTerrainOverlay(terrainOverlay, terrainAvalancheColor(terrain.slope));
        }
        if (terrainOverlay.a <= 0.0) discard;
        color = terrainOverlay;
      }
    `,
    },
  },
} as const satisfies ShaderModule<TerrainStyleUniformProps>;

const noForecastUniforms: AvalancheUniformProps = {
  ha_min: 0,
  a_min: 0,
  ha_n: [0.847, 0.847, 0.847],
  ha_ne: [0.847, 0.847, 0.847],
  ha_e: [0.847, 0.847, 0.847],
  ha_se: [0.847, 0.847, 0.847],
  ha_s: [0.847, 0.847, 0.847],
  ha_sw: [0.847, 0.847, 0.847],
  ha_w: [0.847, 0.847, 0.847],
  ha_nw: [0.847, 0.847, 0.847],
  a_n: [0.847, 0.847, 0.847],
  a_ne: [0.847, 0.847, 0.847],
  a_e: [0.847, 0.847, 0.847],
  a_se: [0.847, 0.847, 0.847],
  a_s: [0.847, 0.847, 0.847],
  a_sw: [0.847, 0.847, 0.847],
  a_w: [0.847, 0.847, 0.847],
  a_nw: [0.847, 0.847, 0.847],
  sa_n: [0.847, 0.847, 0.847],
  sa_ne: [0.847, 0.847, 0.847],
  sa_e: [0.847, 0.847, 0.847],
  sa_se: [0.847, 0.847, 0.847],
  sa_s: [0.847, 0.847, 0.847],
  sa_sw: [0.847, 0.847, 0.847],
  sa_w: [0.847, 0.847, 0.847],
  sa_nw: [0.847, 0.847, 0.847],
};

type StyledTerrainMeshProps = {
  terrainStyle: TerrainStyleUniformProps;
  forecastRegions: PreparedAvalancheRegion[];
};

class StyledTerrainMeshLayer extends SimpleMeshLayer<
  unknown,
  StyledTerrainMeshProps
> {
  static layerName = "StyledTerrainMeshLayer";
  static defaultProps = {
    ...SimpleMeshLayer.defaultProps,
    terrainStyle: { type: "object", value: null, compare: true },
    forecastRegions: { type: "array", value: [], compare: true },
  };
  getShaders() {
    const shaders = super.getShaders();
    return {
      ...shaders,
      // Move this declaration into terrainStyleModule.fs so it is visible
      // to DECKGL_FILTER_COLOR. Keep the original sampler name and binding.
      fs: shaders.fs.replace(/uniform\s+(?:(?:lowp|mediump|highp)\s+)?sampler2D\s+sampler\s*;/, ""),
      modules: [
        ...(shaders.modules ?? []),
        terrainStyleModule,
        avalanceUniformModule,
      ],
    };
  }

  draw(
    opts: Parameters<SimpleMeshLayer["draw"]>[0] & {
      shaderModuleProps?: { picking?: { isActive?: boolean } };
    }
  ) {
    if (opts.shaderModuleProps?.picking?.isActive) return;

    const { model, emptyTexture } = this.state;
    if (!model) return;

    const { terrainStyle } = this.props;
    if (terrainStyle.slopeEnabled === 1 || terrainStyle.avalancheEnabled === 1) {
      model.shaderInputs.setProps({
        terrainStyle,
        avalanche: noForecastUniforms,
      });
      model.setBindings({
        forecastMaskTexture: emptyTexture,
      });
      super.draw(opts);
    }

    for (const forecastRegion of this.props.forecastRegions) {
      model.shaderInputs.setProps({
        terrainStyle: {
          ...terrainStyle,
          slopeEnabled: 0,
          avalancheEnabled: 0,
          forecastOnly: 1,
          maskBounds: forecastRegion.region.maskBounds,
        },
        avalanche: forecastRegion.avalancheUniforms,
      });
      model.setBindings({ forecastMaskTexture: forecastRegion.texture });
      super.draw(opts);
    }
  }
}

type TerrainTileData = [
  MeshAttributes | null,
  TextureSource | null,
];

type GpuTerrainExtraProps = {
  threeDimensions: boolean;
  terrainStyle: Omit<
    TerrainStyleUniformProps,
    "forecastOnly" | "maskBounds" | "demTileMeters" | "demDecoder"
  >;
  forecastRegions: PreparedAvalancheRegion[];
};

// A flat tile uses the same world-space XY and north-to-south UVs as the
// elevated terrain mesh. Cache it per tile header to avoid recreating buffers
// when only shader settings change.
const flatTileMeshes = new WeakMap<object, MeshAttributes>();

function getFlatTileMesh(
  tile: object,
  bounds: [number, number, number, number]
): MeshAttributes {
  const cached = flatTileMeshes.get(tile);
  if (cached) return cached;

  const [west, south, east, north] = bounds;
  const mesh: MeshAttributes = {
    POSITION: {
      size: 3,
      value: new Float32Array([
        west, north, 0, west, south, 0, east, north, 0,
        east, north, 0, west, south, 0, east, south, 0,
      ]),
    },
    TEXCOORD_0: {
      size: 2,
      value: new Float32Array([
        0, 0, 0, 1, 1, 0,
        1, 0, 0, 1, 1, 1,
      ]),
    },
    NORMAL: {
      size: 3,
      value: new Float32Array([
        0, 0, 1, 0, 0, 1, 0, 0, 1,
        0, 0, 1, 0, 0, 1, 0, 0, 1,
      ]),
    },
  };

  flatTileMeshes.set(tile, mesh);
  return mesh;
}

class GpuTerrainLayer extends TerrainLayer<GpuTerrainExtraProps> {
  static layerName = "GpuTerrainLayer";

  static defaultProps = {
    ...TerrainLayer.defaultProps,
    threeDimensions: true,
    terrainStyle: { type: "object", value: null, compare: true },
    forecastRegions: { type: "array", value: [], compare: true },
  };

  shouldUpdateState({ changeFlags }: UpdateParameters<this>) {
    return changeFlags.somethingChanged;
  }

  override renderLayers() {
    const layer = super.renderLayers();

    if (!(layer instanceof TileLayer)) {
      return layer;
    }

    return layer.clone({
      updateTriggers: {
        ...layer.props.updateTriggers,
        renderSubLayers: {
          ...this.props.terrainStyle,
          threeDimensions: this.props.threeDimensions,
          forecastRegions: this.props.forecastRegions,
        },
      },
    });
  }

  // TerrainLayer's declaration is narrower than TileLayer, which supports a LayersList.
  // @ts-expect-error Multiple mesh sublayers are valid renderSubLayers output.
  renderSubLayers(
    props: TileLayerProps<TerrainTileData> & {
      id: string;
      data: TerrainTileData;
      tile: Tile2DHeader<TerrainTileData>;
    }
  ) {
    if (!props.data) return null;
    const [mesh, demTexture] = props.data;
    const { threeDimensions } = this.props;
    if (threeDimensions && !mesh) return null;

    const boundingBox = props.tile.boundingBox as [
      [number, number],
      [number, number],
    ];
    // Ground width of this source tile at its centre latitude, matching the 2D shader.
    const centerLat = (boundingBox[0][1] + boundingBox[1][1]) / 2;
    const demTileMeters =
      (40075016.686 * Math.cos(centerLat * Math.PI / 180)) /
      Math.pow(2, props.tile.index.z);
    const decoder = this.props.elevationDecoder;
    const demDecoder: [number, number, number, number] = [
      decoder.rScaler,
      decoder.gScaler,
      decoder.bScaler,
      decoder.offset,
    ];

    const tileBounds: [number, number, number, number] = [
      ...lngLatToWorld(boundingBox[0]),
      ...lngLatToWorld(boundingBox[1]),
    ];
    const forecastRegions = this.props.forecastRegions.filter(({ region }) => {
      const bounds = region.maskBounds;
      return (
        tileBounds[0] < bounds[2] &&
        tileBounds[2] > bounds[0] &&
        tileBounds[1] < bounds[3] &&
        tileBounds[3] > bounds[1]
      );
    });

    const meshLayerProps = props as unknown as SimpleMeshLayerProps<unknown>;
    const terrainSurface = threeDimensions && mesh
      ? new SimpleMeshLayer<unknown>(meshLayerProps, {
          id: `${props.id}-surface`,
          data: DUMMY_DATA,
          mesh,
          // The RGB DEM is data, not surface imagery.
          texture: null as unknown as TextureSource,
          _instanced: false,
          coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
          getPosition: () => [0, 0, 0],
          getColor: this.props.color,
          material: this.props.material,
          wireframe: this.props.wireframe,
          operation: "terrain+draw",
        })
      : null;

    const styledTerrain =
      demTexture && (
        this.props.terrainStyle.slopeEnabled > 0.5 ||
        this.props.terrainStyle.avalancheEnabled > 0.5 ||
        forecastRegions.length > 0
      )
        ? new StyledTerrainMeshLayer(meshLayerProps, {
            id: `${props.id}-style`,
            data: DUMMY_DATA,
            mesh: threeDimensions && mesh
              ? mesh
              : getFlatTileMesh(props.tile, tileBounds),
            texture: demTexture,
            textureParameters: {
              minFilter: "linear",
              magFilter: "linear",
              addressModeU: "clamp-to-edge",
              addressModeV: "clamp-to-edge",
            },
            _instanced: false,
            coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
            getPosition: () => [0, 0, 0],
            getColor: this.props.color,
            getPolygonOffset: () => [0, -1000],
            // Analytical colors must not inherit the terrain's flat lighting.
            material: false,
            wireframe: false,
            operation: "draw",
            parameters: {
              depthCompare: "less-equal",
              depthWriteEnabled: false,
            },
            terrainStyle: {
              ...this.props.terrainStyle,
              forecastOnly: 0,
              maskBounds: [0, 0, 0, 0],
              demTileMeters,
              demDecoder,
            },
            forecastRegions,
          })
        : null;

    return [terrainSurface, styledTerrain].filter(Boolean);
  }
}

function getShaderSettings(
  id: string,
  activeShaders: string[],
  shaderLayers: ShaderLayer[]
) {
  const layer = shaderLayers.find((item) => item.id === id);
  return {
    enabled: activeShaders.includes(id),
    opacity: layer?.sliders.opacity.value ?? 0,
    cutoffAngle: layer?.sliders.cutoffAngle.value ?? 0,
    cutoffElevation: layer?.sliders.cutoffElevation.value ?? 0,
  };
}

export const createGpuTerrainLayer = ({
  threeDimensions,
  minZoom,
  activeShaders,
  shaderLayers,
  avalancheLayer,
  forecastRegions,
}: {
  threeDimensions: boolean;
  minZoom: number;
  activeShaders: string[];
  shaderLayers: ShaderLayer[];
  avalancheLayer: AvalancheLayer;
  forecastRegions: PreparedAvalancheRegion[];
}) => {
  const slope = getShaderSettings("gpuSlope", activeShaders, shaderLayers);
  const avalanche = getShaderSettings(
    "gpuAvalanche",
    activeShaders,
    shaderLayers
  );
  const terrainStyle: GpuTerrainExtraProps["terrainStyle"] = {
    slopeEnabled: slope.enabled ? 1 : 0,
    slopeOpacity: slope.opacity,
    slopeCutoffAngle: slope.cutoffAngle,
    slopeCutoffElevation: slope.cutoffElevation,
    avalancheEnabled: avalanche.enabled ? 1 : 0,
    avalancheOpacity: avalanche.opacity,
    forecastOpacity: avalancheLayer.sliders.opacity.value,
  };

  console.log(mapterhornUrlBuilder())

  return new GpuTerrainLayer({
    id: "gpu-terrain",
    threeDimensions,
    minZoom,
    maxZoom: 16,
    tileSize: 512,
    meshMaxError: 4,
    elevationDecoder: MAPTERHORN_ELEVATION_DECODER,
    elevationData: mapterhornUrlBuilder(),
    texture: mapterhornUrlBuilder(),
    wireframe: false,
    opacity: 1,
    operation: threeDimensions ? "terrain" : "draw",
    pickable: false,
    color: [255, 255, 255],
    terrainStyle,
    forecastRegions: avalancheLayer.active ? forecastRegions : EMPTY_FORECAST_REGIONS,
  } as unknown as TerrainLayerProps & GpuTerrainExtraProps);
};
