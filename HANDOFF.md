# pezlie — pickup state

## Releasing

**`wall` is published to npm as `pezlie`** by `.github/workflows/release.yml`, on a pushed `v*`
tag or by hand from the Actions tab, through npm trusted publishing (OIDC); no npm token is involved.

**`bakery` is published on PyPI as `pezlie` and imports as `pezlie`**; it uploads with the owner's
token (`uv publish --token …`).

## What is decided that the code does not say

**The name is `pezlie`**, after the first person born tiny in *Solar
Opposites*' wall.

**A fling's landing is prefetched for thumbnails, not tiles.** The tile half was
left unbuilt: over the tiled unicode wall every landing was already complete
when the camera stopped (0 ms, 5 flicks, one-off probe), since a fling's slow
tail gives the tiles time.

## Traps

**Never prove a test can fail by editing a same-length constant on disk.**
Python's bytecode cache keys on mtime and size. Patch in memory.

**Bench numbers on this machine swing by a third or more.** Other sessions keep
the load average anywhere from 10 to 300; the recorded gates were taken at
11–14. Prove a render change with `npm run bench -- --against <ref>` in
`wall/`, and a load-path change with `npx vite-node bench/load.ts --against
<ref>` in `hosts/unicode/`, and a thumbnail-loading change with `node
hosts/emoji/bench/fling.mjs --against <ref> --runs 8`; all three pair their
runs. Two `--out` files from
different minutes disagree about identical code. `browser.mjs` is unpaired: run
before and after interleaved. `--profile` / `--profile-hover` write CPU
profiles of the real page, built unminified.

**`_pw_npm_token: command not found`** after npm commands is shell noise from
the work profile, not a failure.

**Fling numbers in commits before `0d0564c`** came from a flick whose speed
depended on the machine; trust the later ones.

## How the owner wants performance work done

Measure first, then fix, then measure again, one change per commit with the
numbers in its message. Anything the benches cannot reach gets a small
headless measurement before it is built, and is left unbuilt if the number is
small (say so, with the number). Commit to `main` as you go; **do not push or
release until asked** — releases are cut at the end of a batch
(`vX.Y.Z` tag → `.github/workflows/release.yml`; bump the four files the last
`publish wall to npm` commit touched). Launch `onto test` in the background
after each batch of commits.

## Next

1. **Paged sheets**, then font renders, then emoji and Material Symbols — the
   roadmap at the end of the million-item spec.
2. **Pop-in.** Whether what is left after `glyphBlend` and the whole-view level
   crossfade is enough is the owner's call from using it.
