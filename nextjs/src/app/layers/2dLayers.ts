import { BitmapLayer, TileLayer } from "deck.gl";
import { Layer as LayerType } from "@/reducers/state";
import { _TerrainExtension as TerrainExtension } from "@deck.gl/extensions";
import { LayoutRouter } from "next/dist/build/templates/app-page";

export const createTileLayer = (layer: LayerType, threeDimensions: boolean) => {
  return new TileLayer({
    id: layer.id,
    data: layer.url,
    maxZoom: layer.meta.maxNativeZoom || layer.meta.maxZoom,
    minZoom: layer.meta.minNativeZoom || layer.meta.minZoom,
    opacity: layer.meta.opacity === 1 ? 1 : 0.2,
    pickable: false,
    tileSize: layer.tileSize || 512,
    zoomOffset: 0,
    extensions: threeDimensions ? [new TerrainExtension()] : [],
    updateTriggers: {
      renderSubLayers: [threeDimensions], // Forces sublayer props (extensions) to update
    },
    renderSubLayers: (props) => {
      const { boundingBox } = props.tile;

      return new BitmapLayer(props, {
        id: `${props.id}-${threeDimensions ? '3d' : '2d'}`, // Forces fresh BitmapLayer instance using cached props.data
        data: undefined,
        image: props.data,
        bounds: [
          boundingBox[0][0],
          boundingBox[0][1],
          boundingBox[1][0],
          boundingBox[1][1],
        ],
      });
    },
  });
};
