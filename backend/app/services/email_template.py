"""The branded HTML for auth emails (`services/auth_email.py`).

Built from the app's own tokens (mobile `src/design/colors.ts`, `type.ts`):
paper ground, ink type, the ember call to action with its `#FFF7F2` label,
Instrument Serif for the headline, Instrument Sans for body copy and the
IBM Plex Mono `PHOTOPILOT` wordmark. Clients that load web fonts get the real
faces from Google Fonts; the rest fall back to Georgia / system sans /
Courier, which keep the same hierarchy.

Email HTML, not web HTML: table layout, inline styles and a "bulletproof"
table-cell button, because Outlook and Gmail strip or ignore most of the rest.
`color-scheme: light` stops clients auto-inverting the palette into something
off-brand; the ember button reads on both anyway.
"""

# Email markup is inline-styled by necessity, so its lines run long; wrapping
# them inside the HTML strings would only add whitespace to every message.
# ruff: noqa: E501

from __future__ import annotations

from html import escape

#: What the emails promise. The expiry itself is the Supabase project's
#: "Email OTP Expiration" (Authentication → Providers → Email), which must be
#: set to match: 600 seconds. It covers the code and the link alike.
CODE_VALID_MINUTES = 10

PAPER = "#F5F2ED"
CARD = "#FFFFFF"
INK = "#1A1815"
INK_SECONDARY = "#6E6A64"  # ink at 0.56 on paper, flattened: email has no alpha
INK_TERTIARY = "#8C8983"  # ink at 0.42
HAIRLINE = "#E4E0DA"  # ink at 0.1
EMBER = "#C25A2E"
EMBER_INK = "#FFF7F2"

_FONTS = (
    "https://fonts.googleapis.com/css2?family=Instrument+Sans:wght@400;600"
    "&family=Instrument+Serif&family=IBM+Plex+Mono:wght@400;500&display=swap"
)
_SERIF = "'Instrument Serif',Georgia,'Times New Roman',serif"
_SANS = "'Instrument Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif"
_MONO = "'IBM Plex Mono',SFMono-Regular,Menlo,Consolas,'Courier New',monospace"


def render(*, heading: str, explanation: str, code: str, link: str | None) -> str:
    """One complete email document. Every argument is escaped here."""
    preheader = f"Your PhotoPilot code is {code}" if code else heading
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>{escape(heading)}</title>
<link href="{_FONTS}" rel="stylesheet">
</head>
<body style="margin:0;padding:0;background:{PAPER};-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:{PAPER}">{escape(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:{PAPER}">
<tr><td align="center" style="padding:40px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px">
<tr><td style="padding:0 4px 20px;font-family:{_MONO};font-size:11px;letter-spacing:0.2em;color:{INK_TERTIARY}">PHOTOPILOT</td></tr>
<tr><td style="background:{CARD};border:1px solid {HAIRLINE};border-radius:20px;padding:36px 32px">
<h1 style="margin:0 0 12px;font-family:{_SERIF};font-weight:400;font-size:36px;line-height:1.05;color:{INK}">{escape(heading)}</h1>
<p style="margin:0;font-family:{_SANS};font-size:16px;line-height:1.5;color:{INK_SECONDARY}">{escape(explanation)}</p>
{_code_block(code)}{_button(link)}
</td></tr>
<tr><td style="padding:22px 4px 0;font-family:{_SANS};font-size:13px;line-height:1.5;color:{INK_TERTIARY}">
If you didn't ask for this, you can ignore this email &mdash; nothing changes until the code is used.
</td></tr>
<tr><td style="padding:14px 4px 0;font-family:{_MONO};font-size:11px;letter-spacing:0.12em;color:{INK_TERTIARY}">
<a href="https://www.photopilot.art" style="color:{INK_TERTIARY};text-decoration:none">PHOTOPILOT.ART</a>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>"""


def _code_block(code: str) -> str:
    if not code:
        return ""
    return f"""<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:28px">
<tr><td align="center" style="background:{PAPER};border-radius:14px;padding:18px 12px 20px">
<div style="font-family:{_MONO};font-size:11px;letter-spacing:0.2em;color:{INK_TERTIARY};padding-bottom:8px">YOUR CODE</div>
<div style="font-family:{_MONO};font-weight:500;font-size:34px;letter-spacing:0.28em;color:{INK};padding-left:0.28em">{escape(code)}</div>
<div style="font-family:{_SANS};font-size:13px;color:{INK_TERTIARY};padding-top:10px">Expires in {CODE_VALID_MINUTES} minutes</div>
</td></tr>
</table>
"""


def _button(link: str | None) -> str:
    if not link:
        return ""
    return f"""<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px">
<tr><td style="background:{EMBER};border-radius:16px">
<a href="{escape(link)}" style="display:inline-block;padding:15px 26px;font-family:{_SANS};font-size:16px;font-weight:600;color:{EMBER_INK};text-decoration:none;border-radius:16px">Open in PhotoPilot</a>
</td></tr>
</table>
<p style="margin:14px 0 0;font-family:{_SANS};font-size:13px;line-height:1.5;color:{INK_TERTIARY}">The button works on the phone you used PhotoPilot on. Anywhere else, type the code into the app.</p>
"""
