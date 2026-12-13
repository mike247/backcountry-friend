import { NextRequest } from "next/server";

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;

  const url = `https://tiles.mapterhorn.com/${searchParams.get("z")}/${searchParams.get(
    "x"
  )}/${searchParams.get("y")}.webp`

  const response = await fetch(url);
  return response;
}
