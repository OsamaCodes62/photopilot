# PhotoPilot Privacy Policy

> **Interim policy — accurate as of the date below, published for closed
> testing. Not yet reviewed by a lawyer.** Get it reviewed before any public,
> monetized launch — see `OPEN-ITEMS.md`. It is not, however, the false
> document it replaces: that version said photos are never uploaded, that no
> account is involved, and pointed support at an unrelated third party's
> repository. Every claim below is written from what the code actually does.

**Last updated:** 2026-09-20
**Provided by:** Muhammad Osama Ehsaan (operating as Ramo Labs), Signature 1
Business Square, Block C, Gullberg Greens, Islamabad, 44022, Pakistan.
**Contact:** privacy@photopilot.art

---

## The short version

PhotoPilot edits your photographs using an AI model that runs on a server, not
on your phone. To do that, **the photograph you choose leaves your device.**
Everything else — cropping, rotating, the brightness and colour adjustments,
saving and sharing — happens entirely on your device and needs no network.

## What we collect, and why

| What | Why | Where it goes |
|---|---|---|
| The photograph you choose to edit, and the words you type describing the edit | To produce the edited image you asked for | Uploaded to PhotoPilot's servers, then sent to our third-party AI model provider |
| The edited images produced from it | So your edit history survives closing the app | Stored in PhotoPilot's own cloud storage |
| A device identifier, created by your device's own attestation hardware | To confirm requests come from a genuine copy of the app, and to count your free edits so the service isn't abused | PhotoPilot's servers only |
| Approximate technical request data (time, outcome, duration, error category) | To operate and debug the service | PhotoPilot's servers only |
| A report category and the identifier of an AI-edited version you flag | To investigate offensive, deceptive, or otherwise unsafe generated results | PhotoPilot's servers only |

**We do not collect:** your name, email address, contacts, or location.
PhotoPilot never reads the GPS coordinates stored inside a photo. We do not use
advertising identifiers and we do not track you across other apps or websites.

## The photographs, specifically

This is the part that matters most, so it is stated plainly:

- **Your original is never modified.** Every edit creates a new version.
- **The photograph is transmitted to a third-party AI model provider** in order
  to be edited. That provider processes it to generate the result and returns
  it to us.
- The provider is **Google's Gemini API**. We configure every request to opt
  out of extended retention (Google's `store` option is set to `false`), so
  the interaction is not kept for multi-turn context after it completes, and
  the provider does not use your photograph to train its models.
- **Every AI-edited image carries an invisible watermark** applied by the model
  provider (an industry standard called SynthID). It is not visible, it is not
  removable, and it survives resizing, cropping and re-compression. It is
  present on *all* AI-edited images, including any exported without PhotoPilot's
  own visible mark. It exists so AI-generated imagery can be identified as such.
- Images are stored in our cloud storage and served to your device over links
  that expire after a short time.

## Retention

The timings below are the *automatic* schedule — what happens if you do
nothing. **In this closed-testing build, the background job that enforces it
is not yet running on a schedule**, so until it is, do not rely on data
disappearing on its own by these timelines. Deleting something yourself (see
"Your choices and rights" below) is unaffected by this and takes effect
immediately, on every plan.

| Data | Target retention |
|---|---|
| Uploads that never completed | Up to 24 hours |
| Originals and edited versions — free tier | 24 hours from creation |
| Originals and edited versions — Pro subscriber | While your subscription is active, plus 30 days after it lapses |
| Expired sign-in challenges | Up to 24 hours |

A version you discard by editing over it isn't a separate case — it follows
the same target as any other version tied to your device.

## Your choices and rights

- **You can delete an individual project or a single version of it** from
  inside the app at any time. This removes it immediately — it does not wait
  on the schedule above.
- **You can delete your entire account and every photograph, edit, and record
  associated with your device**, from Profile inside the app. This is
  immediate, has no grace period, and cannot be undone or reversed by
  contacting us. It does not cancel an active subscription — cancel that
  separately in the App Store or Google Play.
- Depending on where you live you may have rights to access, correct, export or
  delete your data, and to object to processing, beyond what the in-app
  deletion already provides. Contact us to exercise these.

## Children

PhotoPilot is intended for a general audience and is not directed at children.
We do not knowingly collect data from children under 13 (or the relevant age
in your jurisdiction). If you believe a child has used PhotoPilot and provided
data to us, contact us and we will delete it.

## Analytics, advertising and tracking

PhotoPilot contains no analytics SDK and no crash-reporting SDK. It does use
the **Google Mobile Ads SDK** to show optional rewarded advertisements to free
users. We do not send your photographs or edit prompts to the ad network.

The Google Mobile Ads SDK may collect device or advertising identifiers and
technical signals in order to serve, measure, and protect ads. Purchases
(credit packs and Pro subscriptions) are processed through Apple, Google, and
our subscription-management provider RevenueCat, which sees your purchase
transaction but not your photographs or prompts. This policy will be updated
whenever an SDK or its configuration changes.

## Reporting AI-generated results

You can flag an AI-edited result from its **More options** menu without leaving
the app. Choose whether it is offensive, deceptive, or another concern. We
record that category and the result's identifier so we can investigate and
improve our safeguards; we do not create another copy of your photograph or
prompt for the report.

## Security

Data is encrypted in transit. Photographs are stored privately and are never
publicly readable. Requests are authenticated using your device's attestation
hardware. Our infrastructure providers (Railway, Supabase, Cloudflare R2) are
based in North America and Europe; if that changes in a way that affects your
rights, we will update this policy.

## Changes

We will update the date above whenever this policy changes, and for a
material change we will show a notice inside the app.

## Contact

privacy@photopilot.art
