# Logos

`grok.png`, `claude.png` and `agy.png` are the official vendor marks for **Grok** (xAI), **Claude**
(Anthropic) and **Antigravity** (Google), unmodified copies of the vendors' published logo files. They are used only to
identify which CLI produced a run card (nominative use). This project claims no ownership of,
or affiliation with, these trademarks; all rights belong to their respective owners.

At render time `src/cards/logo.js` decodes the PNG with the built-in decoder
(`src/cards/png.js`), scales it into a rounded tile on the card's left column, and clips the
corners. Tile colour and padding come from `logo` in `src/cards/themes.js`.

To swap a logo, replace the PNG (8-bit greyscale/RGB/RGBA/palette, non-interlaced, square) and
run `npm run preview` to check the result. There's no build step.

`agy.png` is the official full-colour Google Antigravity icon from Google's press assets page
(<https://antigravity.google/press/>), file
<https://antigravity.google/assets/image/brand/antigravity-icon__full-color.png>: a 540 x 540
8-bit RGBA PNG, used byte-for-byte. The tile is white with no extra inset because the file
already has its own clear space.

**Antigravity and its logo are trademarks of Google LLC.** The icon is here only to identify the
tool; it is not an endorsement. Google's press page publishes the icon for download but gives no
separate licence text, and Google's [brand terms](https://about.google/brand-resource-center/brand-terms/)
say to request permission before using Google logos in your own work. Check them before
redistributing, or swap in your own image. See [`NOTICE`](NOTICE).
