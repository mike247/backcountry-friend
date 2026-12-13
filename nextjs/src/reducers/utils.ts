export const linzUrlBuilder = (layerId: string) => {
  return `/api/maps/topo?x={x}&y={y}&z={z}&layerId=${layerId}`;
};

export const mapterhornUrlBuilder = () => {
  return `/api/maps/terrain?z={z}&y={y}&x={x}`;
};

export const maptilerUrlBuilder = (
  layerId: string,
  format: string,
  type = "tiles"
) => {
  return `/api/maps/data?x={x}&y={y}&z={z}&layerId=${layerId}&format=${format}&type=${type}`;
};
