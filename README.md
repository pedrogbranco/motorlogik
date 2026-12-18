# Motorlogik

Map editors for Bosch engine computers in VW, Audi, Seat, Skoda and Porsche cars, one desktop app per
ECU family. Each one is an Electron app with a command line (`motorlogik-me7`, `motorlogik-edc15`,
`motorlogik-m38`, `motorlogik-edc16`, `motorlogik-med9`) and an MCP server for Claude.

| App | ECUs | Folder |
|---|---|---|
| Motorlogik ME7 (red) | ME7.5 petrol | `apps/me7` |
| Motorlogik EDC15 (blue) | EDC15 TDI | `apps/edc15` |
| Motorlogik M3.8 (grey) | M3.8.x and M5.x petrol | `apps/motronic` |
| Motorlogik EDC16 (green) | EDC16 TDI | `apps/edc16` |
| Motorlogik MED9 (orange) | MED9.1 TFSI petrol | `apps/med9` |

Downloads: [Releases](https://github.com/pedrogbranco/motorlogik/releases) and https://motorlogik.pedrobranco.pt.
Questions, like whether your ECU works, go in [Discussions](https://github.com/pedrogbranco/motorlogik/discussions); bugs in [Issues](https://github.com/pedrogbranco/motorlogik/issues).

## Layout

- `core/` holds the code every app shares: the TypeScript (command line, MCP server, map engine,
  K-line diagnosis, desktop app), the editor page, fonts, tests and build scripts. Names and texts
  that differ per family are written as `@@KEY@@`.
- `core/data/` holds the sourced car and gearbox figures the virtual dyno (`core/ui/parts/dyno.js`, the
  `dyno` feature, in Motorlogik ME7 for now) estimates from; see `docs/ideas/virtual-dyno.md`.
- `apps/<family>/` holds only what differs: `family.json` (the value of every key, the family's
  features and bundled tools), how it identifies a read and finds maps (`ui/parts`), its own tests,
  icon and installer settings. Motorlogik ME7 also keeps its built-in maps, logging, flash reading and mods
  here (`src`, `ui`).
- Code only some families have sits in the core between `@@if me7@@` and `@@end@@` (or `@@else@@`),
  kept for the families whose `features` list it. Most of ME7's differences are still in such
  blocks; moving them into shared code or named features is ongoing.

`core/scripts/build.mjs`, run in an app's folder, keeps the family's blocks and fills in its keys
(`.gen/`), builds the page and puts the installer pieces in place; `tsc` then compiles `.gen` to
`build/`.

## Building

```
pnpm install
pnpm fonts                 # once: fonts for the offline page, into core/ui/fonts
cd apps/motronic
pnpm tools                 # once: the free tools the app bundles (xdfkit, ME7Sum, me7-logger)
pnpm test                  # build, then run the app's and the core's tests
pnpm start                 # the desktop app
pnpm dist                  # the Windows installer
pnpm dist:mac              # a Mac .dmg (unsigned) in the app's dist/
```

On a Mac, use Node 22 or newer. `pnpm tools` fetches the tools for the computer it runs on (`pnpm tools win` or
`pnpm tools mac` to choose). ME7Sum's macOS build needs GMP from Homebrew (`brew install gmp`) and
is arm64 only. From a terminal, the command line runs as
`ELECTRON_RUN_AS_NODE=1 "/Applications/Motorlogik ME7.app/Contents/MacOS/Motorlogik ME7" "/Applications/Motorlogik ME7.app/Contents/Resources/app.asar/build/cli/motorlogik-me7.js" help`.

`pnpm build` and `pnpm test` at the top run every app.

Tune files, definitions and logs are never committed (see `.gitignore`).

## Licence

GPL-3.0-only. See LICENSE.
