import { NextRequest } from "next/server";

function parseCoordinate(value: string | null): number | null {
  if (!value || !/^\d+$/.test(value)) return null;
  return Number(value);
}

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;

  const x = parseCoordinate(searchParams.get("x"));
  const y = parseCoordinate(searchParams.get("y"));
  const z = parseCoordinate(searchParams.get("z"));
  if (x === null || y === null || z === null) {
    return new Response("Invalid tile coordinates", { status: 400 });
  }

  const subdomains = ["a", "b", "c", "d"];
  const subdomain = subdomains[(x + y + z) % subdomains.length];

  const url = `http://tiles-${subdomain}.tiles-cdn.koordinates.com/services;key=${
    process.env.LINZ_API_KEY
  }/tiles/v4/layer=${searchParams.get("layerId")}/EPSG:3857/${z}/${x}/${y}.png`;

  const response = await fetch(url);
  return response;
}
