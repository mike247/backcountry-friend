import "maplibre-gl/dist/maplibre-gl.css";
import { Layer as LayerType } from "@/reducers/state";
import { MapView } from "deck.gl";
import { createTileLayer } from "../app/layers/2dLayers";
import { generateEffects } from "../app/layers/effects";
import { useEffect, useMemo, useRef, useState } from "react";
import { DeckGL, DeckGLRef } from "@deck.gl/react";
import { CompassWidget, ZoomWidget } from "@deck.gl/widgets";
import debounce from "lodash.debounce";
import "@deck.gl/widgets/stylesheet.css";
import { Device } from "@luma.gl/core";
import { useMapContext } from "@/reducers/context";
import LocateMeWidget from "./LocateMeWidget";
import UserLayer from "@/app/layers/UserLayer";
import { createGpuTerrainLayer } from "@/app/layers/gpuTerrainLayer";
import { createAvalanchePolygons, prepareAvalancheRegions, PreparedAvalancheRegion } from "@/app/layers/avalancheLayers";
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

const MapComponent = () => {
  const { map, dispatch } = useMapContext();
  const deckRef = useRef<DeckGLRef<MapView>>(null);
  const [deckDevice, setDeckDevice] = useState<Device | null>(null);
  const [forecastRegions, setForecastRegions] = useState<
    PreparedAvalancheRegion[]
  >([]);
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
      setForecastRegions([]);
      return;
    }

    const controller = new AbortController();

    prepareAvalancheRegions({
      device: deckDevice,
      avalancheLayer: map.avalancheLayer,
      forecast: map.forecast,
      signal: controller.signal,
    })
      .then((regions) => {
        if (!controller.signal.aborted) {
          setForecastRegions(regions);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.error(
            "Failed to prepare avalanche regions",
            error
          );
        }
      });

    return () => {
      controller.abort();
    };
  }, [
    deckDevice,
    map.avalancheLayer,
    map.forecast,
  ]);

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

  const avalanchePolygons = useMemo(() => {
    if (!map.avalancheLayer.active) return [];

    return createAvalanchePolygons(
      forecastRegions,
      map.threeDimensions
    );
  }, [
    forecastRegions,
    map.threeDimensions,
    map.avalancheLayer.active,
  ]);

  const terrainLayer = useMemo(() => {
    return createGpuTerrainLayer({
      threeDimensions: map.threeDimensions,
      minZoom: map.meta.minZoom,
      activeShaders: map.activeShaders,
      shaderLayers: map.shaderLayers,
      avalancheLayer: map.avalancheLayer,
      forecastRegions,
    });
  }, [
    map.threeDimensions,
    map.meta.minZoom,
    map.activeShaders,
    map.shaderLayers,
    map.avalancheLayer,
    forecastRegions,
  ]);

  const showGpuTerrain =
    map.threeDimensions ||
    map.activeShaders.includes("gpuSlope") ||
    map.activeShaders.includes("gpuAvalanche") ||
    map.avalancheLayer.active;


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
        ...(showGpuTerrain ? [terrainLayer] : []),
        ...avalanchePolygons,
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
