---
title: Making 2D games for the web view
description: File layout, a working game loop, input, collision, levels as data, testing with web_screenshot, and a polish checklist.
---
## Layout (all inside `web/`, written with `web_write_file`)
`index.html` (a full-window `<canvas id="game">` and the scripts), `style.css`, then small scripts loaded in order with classic tags: `data.js` (levels, story, items as `window.LEVELS = [...]`), `engine.js` (loop, input, drawing helpers), `game.js` (rules), `main.js` (starts everything). No modules, no import/export, nothing from the internet, no external fonts.

## Skeleton that works
```html
<!doctype html><html><head><meta charset="utf-8"><title>Game</title><link rel="stylesheet" href="style.css"></head>
<body><canvas id="game" width="960" height="540"></canvas>
<script src="data.js"></script><script src="engine.js"></script><script src="game.js"></script><script src="main.js"></script></body></html>
```
```js
// engine.js
const canvas = document.getElementById('game'), ctx = canvas.getContext('2d');
const keys = {}; addEventListener('keydown', e => { keys[e.key] = true; e.preventDefault(); }); addEventListener('keyup', e => keys[e.key] = false);
let last = performance.now();
function loop(now) { const dt = Math.min(0.033, (now - last) / 1000); last = now; update(dt); draw(ctx); requestAnimationFrame(loop); }
```
Fixed canvas size, scaled by CSS. Use `dt` for all movement. Keep game state in one object so restart is `state = newState()`.

## Rules for a good game
- A title screen, a clear goal on screen, a win state, a lose state, restart on a key. Responsive controls: acceleration, jump buffering, small invulnerability after a hit.
- Collision with simple rectangles or circles; resolve axis by axis.
- Feedback for everything: particles, screen shake, flashes, floating text. Simple Web Audio oscillator effects are fine (create the AudioContext on the first key press).
- Levels, enemies, items and dialogue are data in `.js` files read by one engine, so adding content costs data, not code.
- Save progress in `localStorage` inside `try/catch`, keys prefixed with the game's title.

## Testing (do this after every feature)
1. `web_check` until clean.
2. `web_screenshot` with `inputs`, for example `[{"type":"key","key":"ArrowRight","ms":800},{"type":"key","key":" ","ms":100}]`, then look at the picture and the console output.
3. Fix errors first, then anything that looks wrong or plays badly. Record what you tested in the task note.

## Art
Draw with canvas code (shapes, gradients), or make sprites with `sprite_save` (SVG): it also puts a copy in `web/assets/<name>.svg`, which the game loads with `img.src = 'assets/<name>.svg'`. One palette, one style, readable at small size.

