# ruff: noqa: E501
"""Couple templates from the "AI couple template pack" (ai_couple_templates.json).

Each entry is a pack template (T01...) turned into the same shape as
`definitions.T`: the reference picture lends the pose and framing, the
description lends the setting, clothing, styling and palette, and the pack's
{{VARIABLES}} become inputs (`var`: a choice, a text, or an optional text).

T07/T08/T23/T24/T26/T28/T29/T30/T31 are already covered by the picture-led
templates in definitions.py; T20-T22 are video templates.
"""

from __future__ import annotations

from typing import Any

from definitions import LEFT_RIGHT

CHIBI = " Around the main portrait add small chibi cartoon stickers of the same two people in matching outfits, with white scrapbook doodles and handwritten words."

# fmt: off
P: list[dict[str, Any]] = [
    dict(id="pk-emerald-ruby", name="Emerald & ruby fairytale", src="india_wedding:8", where=LEFT_RIGHT, tags=["weddings", "illustration-art"], pack="T01",
         desc="A palace wedding portrait in emerald and ruby, framed by chibi stickers of the two of you.",
         scene="In a palace-like room with warm fairy lights, candle glow and blurred luxury decor, in an emerald and deep red palette, an 85mm portrait with shallow depth of field. The person in the lehenga looks down shyly; the person in the tuxedo gazes at them admiringly." + CHIBI[:-1] + ": hugging, dancing, holding hearts, flying with wings, drinking coffee, blushing, waving and laughing; the doodles are hearts, sparkles, stars, butterflies, arrows and swirls, and the words are 'forever', 'love story', 'dreamy', 'you & me' and 'happiness'.",
         outfits=("an emerald velvet tuxedo with black satin lapels, a black turtleneck and a luxury watch", "a wine-red and gold zari lehenga with the dupatta over one shoulder, a kundan choker, maang tikka, bangles, and jasmine and red roses in a braided bun"),
         pick=(("the tuxedo", "Tuxedo"), ("the lehenga", "Lehenga"))),
    dict(id="pk-temple-festival", name="Temple festival couple", src="india_wedding:19", where=LEFT_RIGHT, tags=["festive", "illustration-art"], pack="T02",
         desc="A glowing South Indian temple portrait with diyas, marigolds and festive corner stickers.",
         scene="Seated side by side inside a glowing South Indian temple with brass lamps, diyas, marigold garlands, golden pillars and bokeh, with diyas and a flower rangoli in the foreground. Deep gold and amber palette, high contrast, warm volumetric light, an 85mm portrait. Add four small corner stickers of the same two people: holding a sweets basket, feeding each other sweets, dancing, and hugging with eyes closed, with white doodles of stars, hearts, lotus flowers and diya icons, the cursive words 'festival vibes' at top centre and 'soulmate' on the right.",
         outfits=("a mustard-gold Kanchipuram saree with a maroon border, heavy gold jewellery, jhumka earrings, jasmine in a braided hair, a red bindi and mehndi", "a cream silk kurta with a white veshti"),
         pick=(("the saree", "Kanchipuram saree"), ("the kurta and veshti", "Kurta & veshti"))),
    dict(id="pk-mughal-royal", name="Mughal royal love", src="india_wedding:6", where=LEFT_RIGHT, tags=["weddings", "illustration-art"], pack="T03",
         desc="A dreamy Mughal-palace portrait with lanterns, sparkles and prince-and-princess stickers.",
         scene="In a Mughal-inspired palace with hanging lanterns, floating sparkles and a dreamy haze, close together with a soft romantic gaze, in glossy cinematic lighting with a luxury wedding look. Around the main portrait add small chibi stickers of the same two people as a prince and a princess: holding roses, drinking chai, flying on clouds and blushing together, with white doodles of crowns, moons and stars and the handwritten words 'royal love' and 'forever mine'.",
         outfits=("an ivory sherwani with gold embroidery and layered pearl necklaces", "a deep maroon velvet lehenga with a sheer embroidered dupatta, antique gold jewellery and regal bridal makeup"),
         pick=(("the sherwani", "Sherwani"), ("the lehenga", "Lehenga"))),
    dict(id="pk-black-gold", name="Black & gold luxury", src="insp:13", where=LEFT_RIGHT, tags=["fashion-beauty", "illustration-art"], pack="T04",
         desc="A Vogue-style black and gold portrait under glowing chandeliers, with chibi stickers.",
         scene="Standing close in an editorial pose in a luxury interior with glowing chandeliers and cinematic shadows, in a black and gold palette with ultra-realistic skin and glossy highlights, Vogue-style. Around the main portrait add small chibi stickers of the same two people in matching outfits: dancing, holding champagne glasses, sitting on stars and blowing flying kisses, with white doodles of stars, sparkles and swirls and the handwritten words 'luxury love', 'shine bright' and 'together forever'.",
         outfits=("a black saree or gown with golden sequins and statement jewellery", "a black tuxedo with gold detailing"),
         pick=(("the black and gold gown", "Black & gold gown"), ("the tuxedo", "Tuxedo"))),
    dict(id="pk-golden-beach", name="Golden hour on the beach", src="us_engagement:8", where=LEFT_RIGHT, tags=["street-lifestyle", "illustration-art"], pack="T05",
         desc="A sunset shoreline romance in pastel and warm tones, with chibi beach stickers.",
         scene="Embracing at the shoreline at sunset, with ocean waves and dreamy bokeh, in pastel and warm sunset tones, cinematic beach photography with a fantasy-romance feel. Around the main portrait add small chibi stickers of the same two people in matching outfits: building sand hearts, sitting on the moon, holding balloons and hugging under stars, with white doodles of shells, waves and hearts and the handwritten words 'golden hour'.",
         outfits=("a flowing peach-pink sundress with floral jewellery, loose curls and soft natural makeup", "a white linen shirt with rolled sleeves and beige trousers"),
         pick=(("the sundress", "Sundress"), ("the linen shirt", "Linen shirt"))),
    dict(id="pk-rain-romance", name="Cinematic rain romance", src="insp:24", crop=True, where=LEFT_RIGHT, tags=["cinematic-moody"], pack="T06",
         desc="A neon-lit city street in light rain, sharing one umbrella, in a teal and orange grade.",
         scene="On a neon-lit city street at night in light rain with wet reflections, in a close embrace under a shared umbrella with their foreheads nearly touching. Cinematic teal and orange colour grade, 50mm f/1.4, bokeh street lights, a little film grain, natural dewy skin and a few wet hair strands.",
         dress="One wears a dark trench coat or jacket and the other a light coat or dress."),
    dict(id="pk-luxury-travel", name="Luxury travel couple", src="europe_oldmoney:24", where=LEFT_RIGHT, tags=["street-lifestyle", "fashion-beauty"], pack="T09",
         desc="A bright travel-magazine photo of the two of you at a destination you choose.",
         scene="Candid, walking or toasting on a terrace, in a bright travel-magazine photo with golden light, shot on 35mm, with sunglasses and an optional hat.",
         dress="One wears a smart-casual linen or tailored look and the other an elegant resort dress or travel outfit.",
         var=dict(kind="choice", key="destination", label="DESTINATION", placeholder="Paris", before=" They are in ", after=", with its best-known landmark clearly recognisable behind them and believable crowds, replacing the reference's setting.",
                  options=["Paris", "Santorini", "Amalfi Coast", "Maldives", "Dubai"])),
    dict(id="pk-bollywood-80s", name="Retro Bollywood 1980s", src="insp:8", where=LEFT_RIGHT, tags=["vintage"], pack="T10",
         desc="A 1980s Bollywood film-poster portrait on a painted studio set under tungsten light.",
         scene="On a 1980s Bollywood studio set with a painted backdrop under warm tungsten light, in a film-poster romantic pose, with period makeup, bold lips and eyeliner, warm Kodak-like film colour and slight grain.",
         dress="One wears high-waist flared trousers with a printed shirt or safari suit and the other a chiffon saree or period salwar with bold earrings and big hair."),
    dict(id="pk-indian-wedding", name="Indian wedding portrait", src="india_wedding:9", where=LEFT_RIGHT, tags=["weddings", "festive"], pack="T11",
         desc="A realistic Indian wedding portrait in the traditional style of the culture you choose.",
         scene="At a mandap or decorated venue with marigold and rose decor in warm event lighting, seated or standing together in a traditional composition, in realistic 85mm wedding photography with warm colour and full bridal styling and mehndi.",
         var=dict(kind="choice", key="culture", label="WEDDING STYLE", placeholder="North Indian", before=" Dress them in traditional ", after=" wedding attire: a bridal lehenga or saree with full jewellery and a maang tikka, and a sherwani or bandhgala, with a turban if it suits the culture.",
                  options=["North Indian", "South Indian", "Bengali", "Gujarati", "Punjabi"])),
    dict(id="pk-sunset-embrace", name="Romantic sunset", src="europe_paris:17", where=LEFT_RIGHT, tags=["cinematic-moody", "street-lifestyle"], pack="T12",
         desc="A tender embrace in an open field at sunset, backlit with a warm rim light.",
         scene="At sunset with warm backlight and rim light, in a tender forehead-touch embrace with natural wind-blown hair, with cinematic warm flare, 50mm and a soft haze.",
         dress="One wears a casual shirt or jacket and the other a flowy dress."),
    dict(id="pk-wedding-candid", name="Wedding album moment", src="wedding:6", where=LEFT_RIGHT, tags=["weddings"], pack="T13",
         desc="A candid documentary wedding moment: laughing, a first look, a tearful smile.",
         scene="At a wedding venue with guests blurred behind them, in a spontaneous emotional moment, laughing together with a tearful smile, in documentary wedding photography with natural light.",
         outfits=("a bridal gown or lehenga with bridal styling", "a groom's suit or sherwani"),
         pick=(("the bridal outfit", "Bridal outfit"), ("the groom's suit", "Groom's suit"))),
    dict(id="pk-engagement-golden", name="Engagement portrait", src="us_engagement:13", where=LEFT_RIGHT, tags=["weddings", "street-lifestyle"], pack="T14",
         desc="A golden-hour engagement portrait in a park or vineyard, in the season you choose.",
         scene="Walking hand in hand in warm golden light in a park or vineyard, with natural glam and the engagement ring visible, in an 85mm shot with a soft background.",
         dress="One wears smart casual with a sweater or blazer and the other a midi dress or knit.",
         var=dict(kind="choice", key="season", label="SEASON", placeholder="fall", before=" It is ", after=": the leaves, flowers and clothing match the season.",
                  options=["Fall", "Spring", "Winter"])),
    dict(id="pk-polaroid", name="Polaroid couple photo", src="europe_oldmoney:15", where=LEFT_RIGHT, tags=["street-lifestyle"], pack="T15",
         desc="A cheek-to-cheek flash snapshot printed as a Polaroid, with your own handwritten caption.",
         scene="Redo it as a close, cheek-to-cheek selfie-style snapshot of the two of you exactly as in your own photos in an everyday setting (street, home or cafe) taken with on-camera flash, with faded colours and imperfect framing, printed as a Polaroid photo with a white border.",
         dress="Both wear casual clothes, with natural styling.",
         var=dict(kind="optional", key="caption", label="CAPTION", placeholder="us, always", maxLength=30, before=" Handwrite the caption \"", after="\" on the white border.")),
    dict(id="pk-travel-local", name="Travel couple, any city", src="europe_paris:25", where=LEFT_RIGHT, tags=["street-lifestyle"], pack="T16",
         desc="A candid mid-walk travel photo in any city you type, with its local architecture.",
         scene="A candid mid-walk tourist moment in natural light, in a travel photo with natural styling.",
         dress="Both wear weather-appropriate travel outfits.",
         var=dict(kind="text", key="city", label="DESTINATION", placeholder="Lisbon", maxLength=30, examples=["Lisbon", "Kyoto", "Istanbul", "Marrakech"], before=" They are in ", after=", with its local architecture and believable crowds around them, replacing the reference's setting.")),
    dict(id="pk-anniversary", name="Anniversary evening", src="europe_oldmoney:12", where=LEFT_RIGHT, tags=["weddings", "cinematic-moody"], pack="T17",
         desc="An elegant candlelit anniversary portrait, with an optional line about your years together.",
         scene="In an elegant indoor room or restaurant lit by candles and warm lamps, in a toast, slow dance or tender hold, warm and intimate with a shallow depth of field and sophisticated styling.",
         dress="One wears a dark suit or tuxedo and the other an evening dress.",
         var=dict(kind="optional", key="years", label="YEARS TOGETHER", placeholder="10", maxLength=3, before=" Add small elegant text reading \"", after=" years together\".")),
    dict(id="pk-vintage-wedding", name="Vintage wedding, pick a decade", src="insp:38", where=LEFT_RIGHT, tags=["vintage", "weddings"], pack="T18",
         desc="A classic posed wedding portrait from the decade you choose, 1920s to 1990s.",
         scene="A classic posed wedding portrait with period hair and makeup.",
         outfits=("a period groom's outfit", "a period wedding dress"),
         pick=(("the groom's outfit", "Groom's outfit"), ("the wedding dress", "Wedding dress")),
         var=dict(kind="choice", key="decade", label="DECADE", placeholder="1950s", before=" Make the whole photograph a wedding photo from the ", after=", with film stock, colour and clothing matching that decade.",
                  options=["1920s", "1930s", "1940s", "1950s", "1960s", "1970s", "1980s", "1990s"])),
    dict(id="pk-casual-snapshot", name="Casual relationship snapshot", src="europe_oldmoney:3", where=LEFT_RIGHT, tags=["street-lifestyle"], pack="T19",
         desc="A candid laughing snapshot at an everyday place, as if a friend took it on a phone.",
         scene="At an everyday location photographed by a friend, candid and laughing, slightly off-centre, with smartphone-photo realism in natural light and natural styling.",
         dress="Both wear everyday outfits."),
    dict(id="pk-anime-style", name="Anime couple, your style", src="anime_cartoon:20", where=LEFT_RIGHT, tags=["illustration-art"], pack="T25",
         desc="The two of you hugging in a soft anime world, drawn in the art style you choose.",
         scene="Redraw it as an illustration, not a photograph: hugging or holding hands against a soft background of sky, cherry blossom or a city sunset, with large expressive eyes while each person's hair and features stay recognisable, painterly shading and a pastel palette.",
         dress="Both wear casual or street-style clothes.",
         var=dict(kind="choice", key="style", label="ART STYLE", placeholder="soft hand-painted anime", before=" Draw it in the style of ", after=".",
                  options=["soft hand-painted anime", "a 3D animated movie", "a comic book"])),
    dict(id="pk-halloween-costume", name="Halloween costume couple", src="us_halloween:7", where=LEFT_RIGHT, tags=["festive", "fantasy-characters"], pack="T27",
         desc="A dramatic Halloween couple portrait in matching costumes you choose, with fog and orange light.",
         scene="In a dramatic couple pose in a spooky street with pumpkins and fog, with theatrical makeup, dark and moody with orange rim light.",
         var=dict(kind="choice", key="costume", label="COSTUMES", placeholder="vampire and bride", before=" They wear matching costumes: ", after=".",
                  options=["a vampire and vampire bride", "skeletons", "a witch and wizard", "Frankenstein and his bride"])),
]
# fmt: on
