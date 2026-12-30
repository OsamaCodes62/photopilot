# Brand assets

Cut from the logo artwork (the square icon and the wide banner) by saturation,
so the mark and the wordmark keep their gradients on a transparent ground.

| File | What it is | Used by |
| --- | --- | --- |
| `logo-mark.png` | The P mark, full resolution, transparent | source |
| `logo-lockup.png` | Mark + "PhotoPilot", 900px wide, transparent | source; backend watermark is its white silhouette |
| `logo-lockup-header.png` | Lockup at 3x of 22pt | Home header (`design/components/BrandLogo.tsx`) |
| `logo-mark-small.png` | Mark at 3x of 56pt | Sign-in chooser |
| `banner.webp` | Wide banner on the peach ground | repo README |
| `play-icon-512.png` | 512×512 store icon | Google Play listing |
| `play-feature-graphic.png` | 1024×500 feature graphic | Google Play listing |

App icons and the splash mark live one level up (`../icon.png`,
`../android-icon-*.png`, `../splash-icon.png`, `../favicon.png`) because
`app.json` points at them there. The Android adaptive foreground and the
themed (monochrome) layer are scaled into the 66dp safe zone; the background
is the artwork with the P filled in from its surroundings.

Only the two in-app sizes are `require`d, so only they are bundled.
