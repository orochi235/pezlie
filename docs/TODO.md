# TODO

## The unicode bench's "whole wall" step doesn't check that the whole wall is on screen

`hosts/unicode/bench/browser.mjs` wheels out eight times about the middle of the page, which now reaches the
scale the whole wall fits at but can leave some of it past an edge. Closes when the bench asserts it. (filed
2026-11-19 from weasel's review of pezlie's scaling)
