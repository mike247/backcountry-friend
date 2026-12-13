import { getMaxAvailableZoom } from "@/helpers/mapterhornCoverage";
import {
    fetchElevationTile,
    getElevationCacheStats,
} from "@/helpers/mapterhornCache";
import { NextRequest } from "next/server";
import sharp from "sharp";

export const runtime = "nodejs";

const TILE_SIZE = 512;
const BASE_URL = "https://tiles.mapterhorn.com";

const clamp = (value: number, min: number, max: number) =>
    Math.max(min, Math.min(max, value));

async function resampleParentTile(
    buffer: Buffer,
    zoomDifference: number,
    x: number,
    y: number
) {
    const { data, info } = await sharp(buffer)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

    const { width, height, channels } = info;

    if (channels !== 3) {
        throw new Error("Invalid elevation texture");
    }

    const scale = 2 ** zoomDifference;

    // Position of the requested child within its parent.
    const offsetX = x % scale;
    const offsetY = y % scale;

    const output = Buffer.alloc(TILE_SIZE * TILE_SIZE * 3);

    // Read the packed Terrarium elevation value.
    // Keeping this in fixed-point units avoids unnecessary
    // conversion to metres and back.
    const read = (px: number, py: number) => {
        const index = (py * width + px) * channels;

        return (
            data[index] * 65536 +
            data[index + 1] * 256 +
            data[index + 2]
        );
    };

    for (let row = 0; row < TILE_SIZE; row++) {
        for (let col = 0; col < TILE_SIZE; col++) {
            const sx = clamp(
                ((offsetX + (col + 0.5) / TILE_SIZE) / scale) *
                width - 0.5,
                0,
                width - 1
            );

            const sy = clamp(
                ((offsetY + (row + 0.5) / TILE_SIZE) / scale) *
                height - 0.5,
                0,
                height - 1
            );

            const x0 = Math.floor(sx);
            const y0 = Math.floor(sy);
            const x1 = Math.min(x0 + 1, width - 1);
            const y1 = Math.min(y0 + 1, height - 1);

            const fx = sx - x0;
            const fy = sy - y0;

            // Bilinear interpolation of elevation values.
            const top =
                read(x0, y0) * (1 - fx) +
                read(x1, y0) * fx;

            const bottom =
                read(x0, y1) * (1 - fx) +
                read(x1, y1) * fx;

            const elevation = clamp(
                Math.round(top * (1 - fy) + bottom * fy),
                0,
                16777215
            );

            // Re-encode into Terrarium RGB.
            const index = (row * TILE_SIZE + col) * 3;

            output[index] = (elevation >> 16) & 255;
            output[index + 1] = (elevation >> 8) & 255;
            output[index + 2] = elevation & 255;
        }
    }

    return sharp(output, {
        raw: {
            width: TILE_SIZE,
            height: TILE_SIZE,
            channels: 3,
        },
    })
        .webp({
            lossless: true,
            effort: 2,
        })
        .toBuffer();
}

export async function GET(request: NextRequest) {
    const { searchParams } = request.nextUrl;

    const params = ["z", "x", "y"].map(
        (key) => searchParams.get(key)
    );

    if (params.some((value) => !value || !/^\d+$/.test(value))) {
        return new Response(null, { status: 400 });
    }

    const [z, x, y] = params.map(Number);

    if (
        z > 22 ||
        x >= 2 ** z ||
        y >= 2 ** z
    ) {
        return new Response(null, { status: 400 });
    }

    try {
        const maxAvailableZoom = getMaxAvailableZoom(z, x, y);
        const startingZoom = Math.min(z, maxAvailableZoom);

        for (
            let sourceZoom = startingZoom;
            sourceZoom >= 0;
            sourceZoom--
        ) {
            const zoomDifference = z - sourceZoom;
            const scale = 2 ** zoomDifference;

            const sourceX = Math.floor(x / scale);
            const sourceY = Math.floor(y / scale);

            const result = await fetchElevationTile(
                sourceZoom,
                sourceX,
                sourceY
            );

            if (result.status === 404) {
                continue;
            }

            const headers = {
                "Content-Type": "image/webp",
                "Cache-Control": "public, max-age=86400",
                "X-Requested-Zoom": String(z),
                "X-Source-Zoom": String(sourceZoom),
                "X-Overzoom": String(zoomDifference),
            };

            const tile =
                zoomDifference === 0
                    ? result.buffer
                    : await resampleParentTile(
                        result.buffer,
                        zoomDifference,
                        x,
                        y
                    );
            // console.table(getElevationCacheStats());
            return new Response(new Uint8Array(tile), {
                status: 200,
                headers,
            });
        }

        return new Response(null, { status: 404 });
    } catch (error) {
        console.error("Elevation tile error:", error);

        return new Response(null, {
            status: 502,
        });
    }
}