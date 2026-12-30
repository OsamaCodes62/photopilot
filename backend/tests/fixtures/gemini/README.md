# Gemini response fixtures

`model_output_response.json` is a **real** `gemini-3.1-flash-image` Interactions
API response, captured 2026-09-17 while verifying PhotoPilot's production
deployment against a real API key. It settles the open question in
`plan/06-milestone-2-backend.md` §13 ("is the `steps[]` image fallback in
`_extract_image` real?"): the answer is yes, but not in the shape that had been
guessed. See `app/providers/gemini.py::_extract_image` for the fix.

Two fields are redacted, structure preserved:

- `steps[0].signature` (a "thought" step's signature) — the real value is
  several megabytes; the fixture carries a placeholder string in its place.
- `steps[1].content[0].data` — the real value is the base64-encoded generated
  photograph; the fixture carries an 8×8 solid-color JPEG instead so the file
  stays small and diffable, while every key and the nesting are exactly what
  the live API returned.

Nothing else is altered. `usage`, `status`, `service_tier`, `object` and
`model` are copied verbatim.
