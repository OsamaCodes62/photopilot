# Bundled asset specs

Everything here ships **inside the app binary** (`mobile/assets/`), not from the
backend. Nothing on this list is required for the app to run — every slot has a
defined empty state — so these can land one at a time.

Videos live in `mobile/assets/video/` and play through
`src/design/components/LoopingVideo.tsx` (muted, looping, paused when off
screen, a still under Reduce Motion). **MP4 / H.264 only**: it is the one
format Android and iOS both decode, so every clip ships once. WebM does not
play on iOS; animated WebP was tried and came out 5 MB+ for the paywall clip.

---

## 1. Paywall promo clip

Source of truth: `Design/design_handoff_paywall_rn/README.md` § "Promo clip".
Full-bleed from the top edge, **430pt tall** in layout 5a, sitting *behind* the
header and headline with a 260pt gradient fading to solid `#0B0B0C`.

### Size

You specified **1080 × 1180** — that is the handoff's exact-fit render for 5a,
so it needs no extra cropping. (Its alternative is one 1080 × 1920 9:16 master
shared with 5b; either works, 1080 × 1180 is tighter.)

| | Value |
|---|---|
| **Dimensions** | **1080 × 1180 px** |
| **Top 165 px** | Keep clear — status bar, close button and quota pill sit over it |
| **Subject band** | Roughly y 165–900 px |
| **Below ~900 px** | Fades out under the gradient; nothing there survives |
| **Colour** | Warm, to sit with `#C95A22` |
| **No baked-in text** | The headline is live text on top |

### Format (shipped 2026-10-24)

`assets/video/paywall-promo.mp4`: 1080 × 1180, 24 fps, H.264 High, CRF 28,
no audio, faststart, 12 s loop, **3.6 MB** (from a 22 MB master). Wired as
`CLIP_VIDEO` in `src/screens/PaywallScreen.tsx`.

Re-encode a new master the same way:

```bash
ffmpeg -i master.mp4 -an -vf "fps=24,format=yuv420p" -c:v libx264 -profile:v high -level 4.1 -crf 28 -preset veryslow -movflags +faststart assets/video/paywall-promo.mp4
```

## 1b. Editor tour clips

The editor's first-run tour (`src/features/editor-tour/`) shows one clip per
tip, in a 190pt-tall rounded box (cover-cropped):

| File | Tip | Encode |
|---|---|---|
| `tip-relight.mp4` | Describe any change | 500 × 500, 24 fps, CRF 24, no audio (~120 KB) |
| `tip-inpaint.mp4` | Change just one part | 600 × 600, 30 fps, CRF 26, no audio (~100 KB) |

Square or near-square, short (2–4 s) seamless loops, the subject centred.

### Until it lands

`PaywallPromoClip` renders the handoff's own striped placeholder over the flat
`#111113` fill (never a spinner, per the spec). Nothing is blocked on the asset.

## 2. Already covered — no asset needed

| Slot | Why |
|---|---|
| Paywall, before the clip lands | The striped placeholder from the handoff, over the flat `#111113` fill |
| Projects empty state | Drawn in code (striped card), per the original design |
| Project cards | User's own photos |
| App icon / splash | Already in `mobile/assets/` |

---

## 3. Interim option

`design_handoff_photopilot/design/uploads/` holds four `.avif` photos from the
original design, and `photos-1788496546193-fdze.avif` is the exact image the
prototype used as this hero. Say the word and I'll wire that in as a placeholder
so the screen isn't flat while you produce the real asset.
