import "maplibre-gl/dist/maplibre-gl.css";
import { Layer as LayerType, ShaderLayer } from "@/reducers/state";
import { Layer, MapView } from "deck.gl";
import { createTileLayer } from "../app/layers/2dLayers";
import { generateEffects } from "../app/layers/effects";
import { useEffect, useMemo, useRef, useState } from "react";
import { shaderTilelayer } from "../app/layers/shaderTileLayer";
import shaderLookup from "../app/shaders/shaderLookup";
import { DeckGL, DeckGLRef } from "@deck.gl/react";
import { CompassWidget, ZoomWidget } from "@deck.gl/widgets";
import debounce from "lodash.debounce";
import "@deck.gl/widgets/stylesheet.css";
import { Device } from "@luma.gl/core";
import { useMapContext } from "@/reducers/context";
import generateAvalancheLayers, {
  createAvalanchePolygons,
  prepareAvalancheRegions,
  PreparedAvalancheRegion,
} from "@/app/layers/avalancheLayers";
import LocateMeWidget from "./LocateMeWidget";
import UserLayer from "@/app/layers/UserLayer";
import { createGpuTerrainLayer } from "@/app/layers/gpuTerrainLayer";
// import { computeStuff } from "./MetaData";

const generateBaseLayer = (baseMap: LayerType, threeDimensions: boolean) => {
  return createTileLayer(baseMap, threeDimensions);
};

const generateDataLayers = (
  activeLayers: LayerType[],
  threeDimensions: boolean
) => {
  const allLayers = [
    ...activeLayers
      .filter((layer) => !threeDimensions || !layer.hideOn3d)
      .map((layer) => createTileLayer(layer, threeDimensions)),
  ];

  return allLayers;
};

const generateShaderLayers = (
  activeShaders: string[],
  shaders: ShaderLayer[],
  threeDimensions: boolean
) => {
  return activeShaders.map((id) => {
    const shader = shaders.find((shader) => shader.id === id);
    if (!shader) return undefined;
    const shaderProps: { [key: string]: number } = {};
    Object.keys(shader.sliders).forEach((key) => {
      shaderProps[key] = shader.sliders[key].value;
    });

    return shaderTilelayer({
      threeDimensions,
      id: shader.id,
      minZoom: shader.meta.minZoom,
      maxZoom: shader.meta.maxZoom,
      data: shader.url,
      shaderProps,
      visible: shader.active,
      shader: shaderLookup[shader.id],
    });
  });
};

const MapComponent = () => {
  const { map, dispatch } = useMapContext();
  const deckRef = useRef<DeckGLRef<MapView>>(null);
  const [deckDevice, setDeckDevice] = useState<Device | null>(null);
  const [avalancheState, setAvalancheState] = useState<{
    threeDimensions: boolean;
    layers: Layer[];
    forecastRegions: PreparedAvalancheRegion[];
  }>({
    threeDimensions: false,
    layers: [],
    forecastRegions: [],
  });
  const [viewState, setViewState] = useState(map.viewState); // stable component state
  const latestViewState = useRef(map.viewState); // track all updates

  useEffect(() => {
    latestViewState.current = map.viewState;
  }, [map.viewState]);


  // Only update `viewState` when 3D mode changes
  useEffect(() => {
    setViewState(latestViewState.current);
  }, [map.threeDimensions]);

  const twodController = new MapView({
    controller: {
      doubleClickZoom: true,
      inertia: false,
      touchRotate: false,
      dragMode: "pan",
      dragRotate: false,
    },
  });

  useEffect(() => {
    if (!deckDevice || !map.avalancheLayer.active) {
      return;
    }

    const controller = new AbortController();
    const layers = async () => {
      try {
        if (map.threeDimensions) {
          const forecastRegions = await prepareAvalancheRegions({
            device: deckDevice,
            avalancheLayer: map.avalancheLayer,
            forecast: map.forecast,
            signal: controller.signal,
          });

          if (!controller.signal.aborted) {
            setAvalancheState({
              threeDimensions: true,
              layers: createAvalanchePolygons(forecastRegions, true),
              forecastRegions,
            });
          }
          return;
        }

        const data = await generateAvalancheLayers({
          threeDimensions: false,
          device: deckDevice,
          avalancheLayer: map.avalancheLayer,
          forecast: map.forecast,
          signal: controller.signal,
        });

        if (!controller.signal.aborted) {
          setAvalancheState({
            threeDimensions: false,
            layers: data,
            forecastRegions: [],
          });
        }
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
    };
    layers();

    return () => {
      controller.abort();
    };
  }, [map.threeDimensions, deckDevice, map.avalancheLayer, map.forecast]);

  const threedController = new MapView({
    controller: {
      doubleClickZoom: true,
      inertia: false,
      touchRotate: true,
      dragMode: "rotate",
      dragRotate: true,
    },
  });

  const baseLayers = useMemo(() => {
    return [generateBaseLayer(map.activeBase, map.threeDimensions)];
  }, [map.activeBase, map.threeDimensions]);

  const dataLayers = useMemo(() => {
    return [...generateDataLayers(map.activeLayers, map.threeDimensions)];
  }, [map.activeLayers, map.threeDimensions]);

  const shaderLayers = useMemo(() => {
    if (map.threeDimensions) return [];
    return generateShaderLayers(
      map.activeShaders,
      map.shaderLayers,
      map.threeDimensions
    );
  }, [map.activeShaders, map.shaderLayers, map.threeDimensions]);

  const terrainLayer = useMemo(() => {
    return createGpuTerrainLayer({
      minZoom: map.meta.minZoom,
      activeShaders: map.activeShaders,
      shaderLayers: map.shaderLayers,
      avalancheLayer: map.avalancheLayer,
      forecastRegions: avalancheState.threeDimensions
        ? avalancheState.forecastRegions
        : [],
    });
  }, [
    map.meta.minZoom,
    map.activeShaders,
    map.shaderLayers,
    map.avalancheLayer,
    avalancheState,
  ]);


  // console.log([
  //       ...baseLayers,
  //       ...dataLayers,
  //       ...(map.threeDimensions ? [terrainLayer] : []),
  //       ...shaderLayers,
  //       ...(map.avalancheLayer.active &&
  //       avalancheState.threeDimensions === map.threeDimensions
  //         ? avalancheState.layers
  //         : []),
  //       UserLayer({
  //         lng: map.user.position.longitude,
  //         lat: map.user.position.latitude,
  //       }),
  //     ])

  return (
    <DeckGL
      key="deck-map"
      ref={deckRef}
      id="deckGl"
      _pickable={false}
      // onClick={handleClick}
      onDeviceInitialized={(device) => setDeckDevice(device)}
      initialViewState={
        map.threeDimensions // Dimension specific view conditions
          ? { ...viewState, maxPitch: 80, pitch: 45 }
          : { ...viewState, maxPitch: 0, pitch: 0, bearing: 0 }
      }
      views={map.threeDimensions ? threedController : twodController}
      onViewStateChange={debounce(
        ({ viewState }) =>
          dispatch({ type: "updateViewState", payload: { viewState } }),
        200
      )}
      effects={generateEffects(map)}
      layers={[
        ...baseLayers,
        ...dataLayers,
        ...(map.threeDimensions ? [terrainLayer] : []),
        ...shaderLayers,
        ...(map.avalancheLayer.active &&
        avalancheState.threeDimensions === map.threeDimensions
          ? avalancheState.layers
          : []),
        UserLayer({
          lng: map.user.position.longitude,
          lat: map.user.position.latitude,
        }),
      ]}
       onAfterRender={() => {
        // Turn on to debug layers

        // const allLayers = deckRef.current?.deck?.layerManager?.getLayers() ?? [];
        
        // // Primitive layers (non-composite) that are visible
        // const drawn = allLayers.filter(
        //   (layer) => !layer.isComposite && layer.props.visible
        // );

        // console.log(`Drawn: ${drawn.length} / Total expanded: ${allLayers.length}`);
        // console.table(
        //   drawn.map((l) => ({
        //     id: l.id,
        //     type: l.constructor.layerName,
        //     parent: l.parent?.id ?? 'root',
        //     loaded: l.isLoaded,
        //   }))
        // );
     }}
      widgets={[
        new ZoomWidget({}),
        new CompassWidget({}),
        new LocateMeWidget({ dispatch: dispatch }),
      ]}
    ></DeckGL>
  );
};

export default MapComponent;
