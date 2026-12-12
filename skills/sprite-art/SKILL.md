---
title: Drawing 2D art as SVG
description: Producing clean, professional sprites, icons and illustrations as inline SVG, with a worked example.
---
## Rules the studio enforces
Start with `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">`. No scripts, `foreignObject`, event attributes, `@import` or external links; draw everything inline. Save with `sprite_save`: the studio draws it and returns the picture.

## Method
1. Decide the canvas (512 x 512 for a sprite or icon, 1024 x 576 for a background), the palette (5 to 8 colours plus 2 shades each), the light direction (top left) and the outline weight.
2. Block the silhouette with large shapes first. Make it readable as a solid black shape.
3. Layer: base colour, shadow shapes, highlight shapes, details. Use `<defs>` with `linearGradient` and `radialGradient`, `<clipPath>` to keep shading inside shapes, `filter` with `feGaussianBlur` for soft shadows.
4. Group parts with `<g id="…">` so sheets and animation frames stay organised. Use `transform` for repeats.
5. Look at the returned picture. Fix: weak silhouette, flat shading, inconsistent outline, muddy colour. Save again under the same name.

## Example: a gem icon
```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7cf0c8"/><stop offset="1" stop-color="#0c7a58"/></linearGradient>
    <filter id="s" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="8"/></filter>
  </defs>
  <ellipse cx="256" cy="452" rx="130" ry="18" fill="#000" opacity=".35" filter="url(#s)"/>
  <path d="M120 150 L392 150 L470 250 L256 470 L42 250 Z" fill="url(#g)" stroke="#06382a" stroke-width="10" stroke-linejoin="round"/>
  <path d="M42 250 H470 M120 150 L170 250 L256 470 L342 250 L392 150 M170 250 L256 150 L342 250" fill="none" stroke="#06382a" stroke-opacity=".5" stroke-width="6" stroke-linejoin="round"/>
  <path d="M150 170 L240 170 L196 240 Z" fill="#fff" opacity=".35"/>
</svg>
```
