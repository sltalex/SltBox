# PixelFX tree effects

Source: https://github.com/patch-gg/pixelfx/tree/5294518ce7c72e48b6100a744596e0acf57f2826

12 RGBA atlases sampled at 15 fps, without preview backgrounds or actors. DeskBox removes the full-sky dusk wash from falling-leaves, cherry-blossoms and fireflies, the base dark air from god-rays, and the storm veil; all particle/motion code is retained. Atlas pixels are copied as straight RGBA.
Regenerate with: node scripts/import-tree-pixelfx.mjs <pinned upstream checkout>

Code and effects are MIT; see LICENSE and NOTICE.md. No gallery fonts are included.
