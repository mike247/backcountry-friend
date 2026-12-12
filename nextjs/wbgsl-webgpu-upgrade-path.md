# WGSL/WebGPU Upgrade Path

## Goal

Create a WebGPU rendering path for the custom terrain, slope, and avalanche layers while retaining a WebGL2 fallback.

The standard deck.gl layers used by the application already have WebGPU implementations. The primary blocker is the custom shader stack, which currently supplies GLSL ES 3.0 fragment shaders only.

## Current rendering path

`CustomBitmapLayer` extends deck.gl's `BitmapLayer` and replaces its fragment shader with GLSL from `shaderLookup.ts`.

For each rendered pixel, the slope and avalanche shaders currently:

1. Sample the terrain RGB texture at the center, left, right, up, and down pixels.
2. Decode MapTiler RGB values into elevation.
3. Calculate elevation gradients.
4. Calculate slope and aspect.
5. Apply slope or avalanche colours.
6. For avalanche forecasts, sample a regional mask and select a colour using altitude and aspect uniforms.

This work is repeated for every frame, visible tile, and active shader layer.

## Why the current shaders cannot use WebGPU

The shaders in `shaderLookup.ts` are explicitly GLSL ES 3.0:

```glsl
#version 300 es

uniform sampler2D bitmapTexture;
uniform sampler2D maskTexture;
```

The custom modules in `uniforms.ts` and `slopeShader.ts` also provide only GLSL through their `vs` and `fs` properties.

Values such as `"vec2<f32>"` in `uniformTypes` describe shader-facing data layouts. They do not translate the GLSL implementation into WGSL.

The underlying `BitmapLayer`, `TileLayer`, `TerrainLayer`, `PolygonLayer`, `TerrainExtension`, and `LightingEffect` can use WebGPU, but replacing `BitmapLayer`'s fragment shader with GLSL-only source prevents the custom layer from creating a WebGPU pipeline.

## Stage 1: Establish a direct WGSL rendering path

Port the custom shader functions to WGSL while retaining their GLSL implementations. A luma.gl shader module can carry both implementations behind the same TypeScript props and uniform definitions.

Conceptually:

```ts
const slopeModule = {
  name: "slope",

  // WebGL2 implementation
  fs: glslSlopeFunctions,

  // WebGPU implementation
  source: wgslSlopeFunctions,

  uniformTypes: {
    pixelSize: "vec2<f32>",
    textureSize: "vec2<f32>",
    cutoffAngle: "f32",
  },
};
```

The following logic needs equivalent GLSL and WGSL implementations:

- `decodeElevation`
- `calculateSlope`
- `computeAspect`
- Slope colour selection
- Avalanche colour selection
- Mask-bound calculations
- Fragment entry points
- Bitmap and mask texture sampling

WGSL separates textures and samplers more explicitly than GLSL's combined `sampler2D`. The mask and terrain bindings will therefore need to provide the required texture and sampler resources, or use exact texel reads where filtering is unnecessary.

The custom `draw()` override must continue forwarding deck.gl's draw and pipeline parameters. This becomes important when the same layer can execute through either WebGL2 or WebGPU.

## Stage 2: Validate backend parity

A direct WGSL port enables WebGPU, but it retains the current five texture samples and per-fragment terrain calculations. Its first purpose should be correctness and backend parity rather than performance.

Compare WebGL2 and WebGPU output using fixed terrain tiles and view states. Important cases include:

- Tile edges and seams
- Northern, eastern, southern, and western aspect boundaries
- The wraparound between northwest and north
- Altitude-band boundaries
- Region-mask edges
- Missing forecast values
- Opacity and cutoff slider extremes
- 2D and terrain-draped 3D modes

Automated image comparisons would make later shader changes considerably safer.

## Stage 3: Precompute terrain analysis

The larger WebGPU opportunity is to move elevation decoding and slope/aspect calculation into a compute pass that runs once per terrain tile.

```text
Terrain RGB tile
      |
      v
WebGPU compute pass
      |
      +-- elevation texture
      +-- slope texture
      +-- aspect texture
             |
             v
      Lightweight display shaders
      +-- slope colouring
      +-- avalanche forecast
      +-- hillshade and effects
```

The current fragment path performs approximately five terrain samples plus elevation, slope, and aspect calculations for each visible pixel on every frame. A cached compute path could reduce display rendering to one derived-data sample plus colour or forecast selection.

This architecture is useful for the application because:

- Slider changes affect colours and thresholds rather than terrain geometry.
- Multiple avalanche regions use the same underlying slope and aspect data.
- Slope, avalanche, hillshade, and future analysis layers can share derived textures.
- Previously visited tiles can reuse cached derived textures.
- Forecast updates do not require recomputing terrain properties.

The cache should be keyed by the source terrain tile identity and invalidated when the elevation source or decoder changes. GPU memory limits and tile eviction need to follow the visible tile lifecycle.

## Stage 4: Replace avalanche uniform branches with lookup data

The forecast shader currently receives individual colour uniforms such as:

```text
ha_n, ha_ne, ha_e, ...
a_n,  a_ne,  a_e,  ...
sa_n, sa_ne, sa_e, ...
```

It then uses a long branch chain to choose a colour. This could become a small lookup buffer or texture:

```text
forecast[altitudeBand][aspectIndex] -> colour
```

The shader can derive an aspect index with logic equivalent to:

```ts
const aspectIndex = Math.floor((aspect + 22.5) / 45) % 8;
```

The altitude band and aspect index then select the forecast colour directly.

Benefits include:

- Fewer shader branches
- Simpler forecast updates
- Easier addition or removal of altitude bands
- One data representation for both GLSL and WGSL
- Separation of forecast changes from terrain computation

## Effects and lighting opportunities

The current `LightingEffect` has a WebGPU implementation. With deck.gl 10 and luma.gl 10, the effect path can also support luma.gl effect definitions, multipass effects, persistent render targets, and improved shadows.

Potential application features include:

- Higher-quality terrain hillshade
- Sun-shadow visualization
- Slope contours
- Avalanche overlay compositing
- Visibility or atmospheric effects

The current `_SunLight` import is a private, underscore-prefixed deck.gl API and should be reviewed during a major-version migration.

## Suggested migration order

1. Upgrade the stable stack to deck.gl and luma.gl 9.4 first.
2. Test the standard layers through WebGPU with custom shader layers disabled.
3. Refactor the custom terrain logic into reusable shader modules.
4. Add matching WGSL implementations while keeping GLSL fallback implementations.
5. Validate WebGL2/WebGPU output parity with captured tiles and image comparisons.
6. Introduce a cached terrain compute pass only after the direct WGSL path is correct.
7. Replace avalanche uniform branches with a small lookup buffer or texture.
8. Profile GPU time, memory use, tile churn, and startup cost before enabling WebGPU by default.

## Expected value

A direct WGSL port provides backend compatibility but does not inherently make the current algorithm faster. The material performance opportunity comes from computing terrain properties once per tile and reusing them across frames and layers.

The upgrade is most valuable if the application intends to add larger raster datasets, more analytical overlays, richer terrain effects, or additional GPU-derived products. If the current layers and data volume remain small, the migration cost may exceed the immediate user-visible benefit.

## Risks and constraints

- deck.gl 10 is currently an early-adopter prerelease and its APIs may still change.
- Custom layer shaders remain one of the less settled parts of deck.gl's WebGPU support.
- WebGPU texture and sampler bindings differ from GLSL conventions.
- Shader output can differ subtly across backends, especially at boundaries and with floating-point calculations.
- GPU compute adds cache lifecycle and memory-management responsibilities.
- A WebGL2 fallback should remain available until browser and device coverage is acceptable.

## References

- [deck.gl WebGPU guide and compatibility matrix](https://deck.gl/next/docs/developer-guide/webgpu)
- [deck.gl v10 overview](https://deck.gl/next/docs/whats-new)
- [deck.gl upgrade guide](https://deck.gl/next/docs/upgrade-guide)
- [luma.gl 10 release highlights](https://luma.gl/docs/whats-new)
- [luma.gl shader modules](https://luma.gl/docs/tutorials/shader-modules)
- [luma.gl ShaderModule API](https://luma.gl/docs/api-reference/shaders/shader-module)
- [luma.gl WGSL support](https://luma.gl/docs/api-reference/shaders/wgsl-support)
