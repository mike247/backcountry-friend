import { COORDINATE_SYSTEM } from "@deck.gl/core";
import type { TextureSource, UpdateParameters } from "@deck.gl/core";
import {
  TerrainLayer,
  TileLayer,
  _Tile2DHeader as Tile2DHeader,
} from "@deck.gl/geo-layers";
import type { TerrainLayerProps, TileLayerProps } from "@deck.gl/geo-layers";
import {
  SimpleMeshLayer,
} from "@deck.gl/mesh-layers";
import type { SimpleMeshLayerProps } from "@deck.gl/mesh-layers";
import type { ShaderModule, UniformTypes } from "@luma.gl/shadertools";
import type { MeshAttributes } from "@loaders.gl/schema";
import { lngLatToWorld } from "@math.gl/web-mercator";
import { AvalancheLayer, ShaderLayer } from "@/reducers/state";
import {
  avalanceUniformModule,
  AvalancheUniformProps,
} from "../shaders/uniforms";
import { ELEVATION_DECODER, maptilerUrlBuilder } from "@/reducers/utils";
import { PreparedAvalancheRegion } from "./avalancheLayers";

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
  } terrainStyle;
`;

const terrainStyleModule = {
  name: "terrainStyle",
  vs: `${terrainStyleUniforms}\n out float terrainElevation;\n out vec3 terrainCommonPosition;\n out vec2 terrainAbsolutePosition;`,
  fs: `${terrainStyleUniforms}\n in float terrainElevation;\n in vec3 terrainCommonPosition;\n in vec2 terrainAbsolutePosition;\n uniform sampler2D forecastMaskTexture;`,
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
  } as const satisfies UniformTypes<TerrainStyleUniformProps>,
  inject: {
    "vs:#main-end": `
      terrainElevation = positions.z;
      terrainCommonPosition = position_commonspace.xyz;
      terrainAbsolutePosition = position_commonspace.xy + project.commonOrigin.xy;
    `,
    "fs:#decl": `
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
      vec3 terrainNormal = normalize(cross(
        dFdx(terrainCommonPosition),
        dFdy(terrainCommonPosition)
      ));
      float terrainSlope = degrees(acos(clamp(abs(terrainNormal.z), 0.0, 1.0)));

      if (terrainStyle.forecastOnly > 0.5) {
        vec2 maskSize = terrainStyle.maskBounds.zw - terrainStyle.maskBounds.xy;
        vec2 maskUV = (terrainAbsolutePosition - terrainStyle.maskBounds.xy) / maskSize;
        bool insideMask = all(greaterThanEqual(maskUV, vec2(0.0))) && all(lessThanEqual(maskUV, vec2(1.0)));
        if (!insideMask || texture(forecastMaskTexture, maskUV).r < 0.5) discard;

        float terrainAspect = degrees(atan(terrainNormal.x, terrainNormal.y));
        if (terrainAspect < 0.0) terrainAspect += 360.0;
        vec3 forecastColor = terrainAspectColor(terrainElevation, terrainAspect);
        if (!terrainHasData(forecastColor)) discard;
        color = vec4(forecastColor, terrainStyle.forecastOpacity);
      } else {
        vec4 terrainOverlay = vec4(0.0);
        if (terrainStyle.slopeEnabled > 0.5) {
          terrainOverlay = applyTerrainOverlay(terrainOverlay, terrainSlopeColor(terrainSlope, terrainElevation));
        }
        if (terrainStyle.avalancheEnabled > 0.5) {
          terrainOverlay = applyTerrainOverlay(terrainOverlay, terrainAvalancheColor(terrainSlope));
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
    console.log(terrainStyle)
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
  terrainStyle: Omit<
    TerrainStyleUniformProps,
    "forecastOnly" | "maskBounds"
  >;
  forecastRegions: PreparedAvalancheRegion[];
};

class GpuTerrainLayer extends TerrainLayer<GpuTerrainExtraProps> {
  static layerName = "GpuTerrainLayer";

  static defaultProps = {
    ...TerrainLayer.defaultProps,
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
    const [mesh] = props.data;
    if (!mesh) return null;

    const boundingBox = props.tile.boundingBox as [
      [number, number],
      [number, number],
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
    const terrainSurface = new SimpleMeshLayer<unknown>(meshLayerProps, {
      id: `${props.id}-surface`,
      data: [1],
      mesh,
      _instanced: false,
      coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
      getPosition: () => [0, 0, 0],
      getColor: this.props.color,
      material: this.props.material,
      wireframe: this.props.wireframe,
      operation: "terrain+draw",
    });

    const styledTerrain =
      this.props.terrainStyle.slopeEnabled > 0.5 ||
      this.props.terrainStyle.avalancheEnabled > 0.5 ||
      forecastRegions.length > 0
        ? new StyledTerrainMeshLayer(meshLayerProps, {
            id: `${props.id}-style`,
            data: [1],
            mesh,
            _instanced: false,
            coordinateSystem: COORDINATE_SYSTEM.CARTESIAN,
            getPosition: () => [0, 0, 0],
            getColor: this.props.color,
            getPolygonOffset: () => [0, -1000],
            material: this.props.material,
            wireframe: this.props.wireframe,
            operation: "draw",
            parameters: {
              depthCompare: "less-equal",
              depthWriteEnabled: false,
            },
            terrainStyle: {
              ...this.props.terrainStyle,
              forecastOnly: 0,
              maskBounds: [0, 0, 0, 0],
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
  minZoom,
  activeShaders,
  shaderLayers,
  avalancheLayer,
  forecastRegions,
}: {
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

  return new GpuTerrainLayer({
    id: "3d",
    minZoom,
    maxZoom: 14,
    tileSize: 512,
    elevationDecoder: ELEVATION_DECODER,
    elevationData: maptilerUrlBuilder("terrain-rgb-v2", "webp"),
    wireframe: false,
    opacity: 1,
    operation: "terrain",
    pickable: false,
    color: [255, 255, 255],
    terrainStyle,
    forecastRegions: avalancheLayer.active ? forecastRegions : [],
  } as unknown as TerrainLayerProps & GpuTerrainExtraProps);
};
