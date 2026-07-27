# shooterengine

Reskinnable first-person shooter engine. **Data declares, engine executes.**

A game is one `GameData` object; `runGame(GAME)` is the entire public API. Game files
contain no functions — if one is needed, that is an engine gap to fill, not an escape
hatch to add.

```bash
npm install
npm run dev        # dev box on :3040
npm test           # headless sim tests (no browser, no WASM)
npm run gate       # the gate ladder — typecheck+tests+boot, perf, pixel diff
```

- `src/sim/` — headless deterministic simulation. Imports neither three.js nor the DOM.
- `src/render/` — three.js. Lighting/fog/tonemapping are one owned unit, never split.
- `tools/` — capture, pixel diff, perf probe, gate ladder, loop state.

**The perf gate must run on a real GPU.** Headless Chromium falls back to SwiftShader and
software-rasterises: the same scene reads ~10fps there and ~83fps on the GPU. `tools/perf.mjs`
launches headed by default for exactly this reason.

**No elevation in maps.** Steering is navmesh-free by design, which cannot solve multi-level
geometry — enemies slide along a raised platform's face forever instead of finding the ramp.
Keep walkable surfaces within the enemy step offset.

Design docs, status, and the agent loop method live in Notion:
<https://www.notion.so/3aa1f269eaea81a4a1e0fad5f919cc70>
