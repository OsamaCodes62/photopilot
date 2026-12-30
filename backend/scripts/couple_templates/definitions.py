# ruff: noqa: E501
"""The couple templates: for each, the picture it recreates, where the two
people stand, what the scene looks like, and which categories it is tagged into.

A couple template takes two photos (yours and your partner's). Poses are given by
POSITION in the picture ("on the left", "in front"), never by gender, and a
Left/Right (or Front/Behind) choice says where you stand. Outfits that are
gendered in the picture (a gown and a suit) are listed APART from the positions,
so the model gives each outfit to the person it suits rather than to whoever
stands on a given side; outfits that suit anyone stay with the position.

`src` is "<folder>:<number>" under Couple_photos ("insp" is the inspiration
folder). `crop` trims the corner where the source picture carries a small
generator watermark. Every scene is written from the picture itself.
"""

from __future__ import annotations

from typing import Any

#: Where you stand, as (words in the sentence, label in the app) pairs.
LEFT_RIGHT = (("on the left", "Left"), ("on the right", "Right"))
FRONT_BEHIND = (("in front", "In front"), ("behind", "Behind"))
TOP_BOTTOM = (("at the top", "Top"), ("at the bottom", "Bottom"))

NEW_CATEGORIES = [
    {"id": "couples", "name": "Couples", "layout": "scroller"},
    {"id": "weddings", "name": "Weddings & engagements", "layout": "scroller"},
    {"id": "vintage", "name": "Vintage & retro", "layout": "scroller"},
    {"id": "festive", "name": "Festivals & holidays", "layout": "scroller"},
]

SUFFIX = (
    " The two people shown in the reference are stand-ins: replace them completely, face and hair included, "
    "so nothing of their faces remains. Both people must stay clearly recognisable as themselves: keep each "
    "person's own face, skin tone, hair colour and style, age and build exactly as in their own photo, and "
    "never swap, blend or average their faces. Keep the reference's camera angle, composition, lighting and "
    "colour grade."
)
#: Said when a template lists its outfits apart from the positions.
ASSIGN = (
    " Give each outfit to the person it suits, whichever side they stand on: a gown, dress or skirt goes to "
    "the person who would naturally wear it and a suit or shirt to the other; if the two would dress alike, "
    "dress them in matching styles. Tailor each outfit naturally to the person wearing it."
)
#: Said when the outfits are the same kind for both, so position is enough.
BY_POSITION = (
    " Dress each person in the outfit given for their position, tailored naturally to them."
)
NO_TEXT = " Add no watermark, logo or caption."

# fmt: off
T: list[dict[str, Any]] = [
    # ------------------------------------------------------------------ weddings
    dict(id="cw-garden-lights", name="Garden of fairy lights", src="wedding:3", where=LEFT_RIGHT, tags=["weddings"],
         desc="A garden wedding portrait of white flowers and hanging fairy lights.",
         scene="A garden wedding of white flowers and hanging fairy lights in a warm evening glow with soft depth of field. They stand close, arm in arm: the person on the left gazes at the other and holds their arm; the person on the right looks up at them and smiles.",
         outfits=("a navy three-piece suit with a cream tie and a small white boutonnière", "an ivory beaded lace bridal gown with a long veil, holding a white rose bouquet")),
    dict(id="cw-lace-gown", name="Lace gown & black suit", src="wedding:9", where=LEFT_RIGHT, tags=["weddings"],
         desc="A classic outdoor wedding portrait: lace gown, long veil, black suit.",
         scene="Outdoors beside a stone wall in soft natural daylight. The person on the left glances over one shoulder at the camera; the person on the right looks to the camera with one hand in a pocket and an arm around the other's waist.",
         outfits=("a long-sleeved lace bridal gown with a buttoned open back and a cathedral veil", "a black three-piece suit with a white pocket square")),
    dict(id="cw-ballroom-aisle", name="Ballroom aisle", src="wedding:11", where=LEFT_RIGHT, tags=["weddings"],
         desc="Hand in hand through a glittering ballroom, chandeliers glowing behind you.",
         scene="Walking hand in hand and smiling at each other through a grand ballroom, warm golden chandelier lights softly out of focus behind them.",
         outfits=("a black tuxedo with a bow tie and white pocket square", "an off-shoulder sparkling beaded bridal gown with a veil, holding a bouquet of cream roses")),
    dict(id="cw-palace-lehenga", name="Palace wedding", src="india_wedding:3", where=LEFT_RIGHT, tags=["weddings"],
         desc="A royal Indian wedding portrait in a carved marble palace.",
         scene="Standing close, holding hands, in the carved marble arches of a palace with flower arrangements and warm light, the person on the left looking toward the other.",
         outfits=("a cream embroidered sherwani with matching churidar, a jewelled turban with a brooch and mojari shoes", "a deep red heavily embroidered bridal lehenga with a red veil dupatta, layered gold jewellery and a gold kaleera on the wrist")),
    dict(id="cw-lakeside-lehenga", name="Lakeside lehenga", src="india_wedding:12", where=LEFT_RIGHT, tags=["weddings"],
         desc="A full-length wedding portrait on a terrace above a calm misty lake.",
         scene="Standing close together on a red-sandstone terrace above a calm misty lake with hazy hills, a tree branch framing the top, soft morning light. Frame them a little closer than the reference so both faces are clearly recognisable.",
         outfits=("a white embroidered sherwani with a pocket square and white shoes", "a magenta lehenga with gold embroidery, a heavy gold necklace and a matching dupatta")),
    dict(id="cw-sacred-fire", name="Around the sacred fire", src="india_wedding:18", where=LEFT_RIGHT, tags=["weddings", "festive"],
         desc="The wedding rounds beside the sacred fire in a flower-covered mandap.",
         scene="Holding hands and walking around a small sacred fire in a flower-covered mandap with hanging brass bells, golden lights and scattered petals, in rich warm firelight, thick flower garlands around both necks.",
         outfits=("a cream and gold sherwani with a turban", "a red and gold bridal lehenga with a veil")),
    dict(id="cw-seaside-garlands", name="Seaside garlands", src="india_wedding:23", where=LEFT_RIGHT, tags=["weddings"],
         desc="Smiling at each other with flower garlands by a calm sea at dusk.",
         scene="Facing each other, smiling, holding hands, flower garlands around both necks, a calm sea behind them under a soft lilac dusk sky.",
         outfits=("a red embroidered bridal lehenga with a cream and gold veil dupatta and red bangles", "an ivory sherwani with a pearl-draped turban with a feather")),
    # --------------------------------------------------------------- engagements
    dict(id="ce-rose-arch", name="Rose arch garden", src="us_engagement:14", where=LEFT_RIGHT, tags=["weddings"],
         desc="A golden-hour engagement portrait under an arch of blooming roses.",
         scene="Standing close beneath a green arch covered in cream and pink roses, foreheads almost touching, on a petal-strewn garden path in warm golden-hour light. Frame them a little closer than the reference so both faces are clearly recognisable.",
         outfits=("a white linen shirt and beige trousers", "a long cream sundress with a tiny floral print")),
    dict(id="ce-bw-garden", name="Black & white closeness", src="us_engagement:17", where=LEFT_RIGHT, tags=["weddings"],
         desc="A tender black-and-white engagement portrait, sitting close in a garden.",
         scene="Sitting close and relaxed in a garden, shown in black and white with dark foliage behind. The person on the left glances sideways with a gentle smile; the person on the right leans in behind and looks at them with a warm smile.",
         outfits=("a white V-neck puff-sleeve summer dress with a thin necklace", "a white short-sleeved shirt")),
    # ---------------------------------------------------------------- festivals
    dict(id="cf-moonlit-ritual", name="Moonlit rooftop", src="india_festival:5", where=LEFT_RIGHT, tags=["festive"], crop=True,
         desc="A glowing full moon over a rooftop of oil lamps, in festive red and gold.",
         scene="Standing facing each other on a lamp-lit rooftop terrace in the evening with a huge glowing full moon behind them, rows of oil lamps, a brass lamp stand and fairy lights, deep blue sky. One holds a brass plate with a lit diya; the other gently pours water from a small brass vessel.",
         outfits=("a red and gold silk saree with the pallu over one shoulder", "a cream embroidered sherwani with white churidar")),
    dict(id="cf-sieve-glance", name="Glance through the sieve", src="india_festival:15", where=LEFT_RIGHT, tags=["festive"], crop=True,
         desc="A joyful festival night portrait under a carved arch and a crescent moon.",
         scene="Laughing together under a carved sandstone arch on a balcony at night with a crescent moon behind. The person in the saree holds a decorated brass sieve and a plate with a lit diya and smiles at the other, who laughs back.",
         outfits=("a cream kurta", "a red silk saree with a gold border, red bangles, mehendi on the hands and jasmine flowers in the hair")),
    dict(id="cx-matching-sweaters", name="Matching sweaters", src="us_christmas:1", where=LEFT_RIGHT, tags=["festive"],
         desc="Matching festive sweaters on the rug in front of a glowing Christmas tree.",
         scene="Sitting cross-legged on a cream rug in front of a decorated Christmas tree with warm gold lights and gold baubles, leaning against each other, hands folded. The person on the left rests their head on the other's shoulder; the person on the right laughs. On the left: a red Nordic snowflake sweater with red-and-green plaid pyjama trousers. On the right: a red sweater with a snowman in a top hat and the same plaid trousers."),
    dict(id="cx-tree-embrace", name="Snowy tree embrace", src="us_christmas:7", where=FRONT_BEHIND, tags=["festive"], crop=True,
         desc="A cosy embrace in front of a white flocked Christmas tree with gold baubles.",
         scene="Standing in front of a flocked white Christmas tree with gold and champagne baubles, both looking calmly at the camera in warm indoor light. The person in front wears an oversized cream knit sweater and holds the other's arms. The person behind wears a grey cable-knit sweater and wraps both arms around them."),
    dict(id="cx-cocoa-fireside", name="Cocoa by the fire", src="us_christmas:16", where=LEFT_RIGHT, tags=["festive"],
         desc="Cheek to cheek with hot chocolate in front of a crackling Christmas fireplace.",
         scene="Cuddled together on a sofa, cheek to cheek, smiling at the camera, each holding a mug of hot chocolate with marshmallows, in front of a fireplace with red stockings and a garland of lights. On the left: a dark green turtleneck sweater with a reindeer antler design. On the right: a red knit sweater with white snowflakes under a red and black tartan blanket."),
    # ------------------------------------------------------------ studio / style
    dict(id="cs-grey-hug", name="Studio hug on the floor", src="korean_studio:1", where=FRONT_BEHIND, tags=["fashion-beauty"], crop=True,
         desc="A joyful studio portrait, one person hugging the other from behind on the floor.",
         scene="A clean light-grey seamless studio backdrop and soft even lighting. Both are sitting on the floor, laughing. The person in front sits cross-legged barefoot in ripped blue jeans and a white button-up shirt, one hand against their cheek. The person behind hugs them, arms wrapped around, legs around them, in a white shirt and blue jeans."),
    dict(id="cs-spotlight-noir", name="Spotlight & roses", src="korean_studio:3", where=LEFT_RIGHT, tags=["cinematic-moody", "fashion-beauty"], crop=True,
         desc="A moody editorial portrait seated before a glowing amber circle of light.",
         scene="Sitting side by side on two black chairs against a dark grey backdrop with a large warm amber circle of light glowing behind them, cool editorial mood, both in sharp all-black tailoring. The person on the left holds a bunch of red roses on their lap; the person on the right sits with legs crossed. Both look to the camera, without sunglasses so their faces stay clear."),
    dict(id="cs-bridal-studio", name="Bridal studio portrait", src="korean_studio:6", where=LEFT_RIGHT, tags=["weddings", "fashion-beauty"], crop=True,
         desc="A soft pre-wedding studio portrait against a white textured wall.",
         scene="Standing side by side holding hands, against a plain white textured wall in soft diffused light.",
         outfits=("an ivory off-shoulder tulle bridal gown with puffed sheer sleeves, holding a white bouquet tied with a long ribbon", "a black three-piece suit with a white boutonnière and a black tie")),
    dict(id="cs-ivory-stool", name="Ivory on black", src="insp:17", where=LEFT_RIGHT, tags=["fashion-beauty"],
         desc="A dramatic studio portrait in ivory against a black backdrop.",
         scene="A black studio backdrop with a soft key light. The person on the left sits on a wooden stool looking straight at the camera; the person on the right presses close against them, one hand on their shoulder, head turned toward them.",
         outfits=("a cream suit with a white shirt and a black tie", "a long-sleeved ivory lace gown with an open back")),
    dict(id="cs-red-backdrop", name="Red velvet backdrop", src="insp:16", where=LEFT_RIGHT, tags=["fashion-beauty", "cinematic-moody"], crop=True,
         desc="A bold evening portrait against a deep red studio backdrop.",
         scene="A saturated deep red seamless backdrop with polished studio light. The person on the left glances back with a soft smile; the person on the right has their arms around the other's waist and looks toward them with a calm, warm expression.",
         outfits=("a red halter-neck evening gown with a high leg slit", "a black suit")),
    dict(id="cs-profile-bw", name="Profile in black & white", src="insp:7", where=LEFT_RIGHT, tags=["cinematic-moody"], crop=True,
         desc="A striking black-and-white double profile on a pure black background.",
         scene="A black-and-white double profile portrait on a deep black background with crisp, high-contrast rim lighting, both in black turtlenecks, both facing the right of the frame. The person on the left is in front and the person on the right sits slightly behind and a little higher; their heads overlap."),
    # ----------------------------------------------------- classic / old money
    dict(id="cc-parisian-coat", name="Old-money stroll", src="europe_oldmoney:1", where=LEFT_RIGHT, tags=["fashion-beauty", "street-lifestyle"],
         desc="An old-money stroll arm in arm outside a grand stone building.",
         scene="Walking arm in arm on a paved street outside a grand stone building, a black car behind them, in moody overcast light, serious and elegant, no sunglasses so both faces are clear. On the left: a long cream wool coat over a cream roll-neck and ivory trousers, carrying a brown leather handbag. On the right: a dark brown three-piece suit with a black tie."),
    dict(id="cc-manor-garden", name="Manor garden at sunset", src="europe_oldmoney:8", where=LEFT_RIGHT, tags=["fashion-beauty", "vintage"],
         desc="A golden-hour portrait on the marble steps of a French manor garden.",
         scene="Standing close with arms around each other on marble steps in front of an ivy-covered stone château with a formal clipped garden, a classic black luxury car parked behind, golden sunset sky.",
         outfits=("a sand linen suit with a white open-collar shirt and brown loafers", "a cream silk midi dress with nude heels, carrying a black quilted shoulder bag")),
    dict(id="cc-lake-como", name="Lakeside 1950s", src="europe_oldmoney:23", where=LEFT_RIGHT, tags=["vintage", "street-lifestyle"],
         desc="A 1950s Italian-lake promenade stroll, vintage style and warm sun.",
         scene="Walking arm in arm on a sunny stone lakeside promenade with a balustrade, flowers in stone urns, a lake with mountains and a village behind, and a black vintage car, all in a 1950s style with hair in soft vintage waves.",
         outfits=("a beige knit short-sleeved polo with high-waisted cream pleated trousers, a brown belt and loafers", "a grey-blue floral 1950s dress with a full skirt and belt, a white handbag and white flats")),
    dict(id="cc-paris-twirl", name="A twirl in Paris", src="europe_paris:2", where=LEFT_RIGHT, tags=["street-lifestyle"],
         desc="A playful twirl on a Paris terrace with the Eiffel Tower in the soft sky.",
         scene="Dancing on a stone terrace beside a black wrought-iron gate with love locks, the Eiffel Tower rising in a soft pinkish overcast sky, autumn trees behind. The person on the left raises one arm to spin the other, who is mid-twirl. Frame them a little closer than the reference so both faces are clearly recognisable, keeping the Eiffel Tower visible.",
         outfits=("a white shirt and black trousers with loafers", "a flowing cream tiered dress with heels")),
    # ------------------------------------------------------------------ vintage
    dict(id="cv-sepia-1920s", name="1920s sepia portrait", src="insp:37", where=LEFT_RIGHT, tags=["vintage"],
         desc="A 1920s studio portrait in warm sepia with an aged-paper feel.",
         scene="A 1920s sepia studio portrait on aged paper with a soft vignette and fine film grain, both facing the camera with a serious gaze. The person on the left is in front; the person on the right stands behind them.",
         outfits=("a lace dress with a pearl necklace and drop earrings, hair in short finger waves", "a pinstripe suit, a high-collar shirt and a wide patterned tie, hair slicked back")),
    dict(id="cv-oval-frame", name="Antique oval frame", src="insp:39", where=LEFT_RIGHT, tags=["vintage"],
         desc="A 1940s sepia photograph inside an antique oval frame.",
         scene="A 1940s sepia photograph of the couple inside an antique ornate oval frame on aged cream paper with soft scratches and fading. Both look at the camera.",
         outfits=("a buttoned collared floral blouse, hair in victory rolls", "a brown suit jacket with a patterned tie and a small lapel pin, hair slicked back")),
    dict(id="cv-hollywood-bw", name="Golden-age Hollywood", src="insp:40", where=LEFT_RIGHT, tags=["vintage", "cinematic-moody"],
         desc="A glamorous black-and-white golden-age film still.",
         scene="A black-and-white golden-age Hollywood portrait with a dramatic soft key light, glossy film grain and a hazy bright background. The person on the left looks away into the distance; the person on the right is behind and above them, chin tilted down toward them.",
         outfits=("a puff-sleeved lace gown with a diamond necklace and a drop earring, glamorous waved hair", "a black tuxedo with a bow tie and slicked-back hair")),
    # --------------------------------------------------------------- illustration
    dict(id="ca-seaside-anime", name="Seaside anime", src="anime_cartoon:1", where=LEFT_RIGHT, tags=["illustration-art"],
         desc="A hand-painted anime-film portrait on sunny steps above a lakeside town.",
         scene="Redraw as a hand-painted anime-film illustration, not a photograph. Sitting close on stone steps among pink flowers with a lakeside Italian town and blue mountains behind, a bright summer sky with soft clouds. The person on the left looks toward the other; the person on the right rests their chin on both hands and gazes up with a blush.",
         outfits=("a black open shirt over a white tee and jeans", "a white dress with small blue flowers")),
    dict(id="ca-sky-embrace", name="Under the big sky", src="anime_cartoon:6", where=LEFT_RIGHT, tags=["illustration-art"],
         desc="A windswept anime scene on a hill under towering summer clouds.",
         scene="Redraw as a hand-painted anime-film illustration, not a photograph. Standing face to face on a grassy hill against a deep blue sky with huge cumulus clouds, a breeze blowing. The person on the left gently holds the other's straw hat with a red band; the person on the right has a hand on the other's waist.",
         outfits=("a cream shirt and dark trousers", "a short-sleeved red top and a long teal skirt blowing in the wind")),
    dict(id="ca-rainy-bench", name="Rainy bench, one umbrella", src="anime_cartoon:9", where=LEFT_RIGHT, tags=["illustration-art"],
         desc="Sharing one umbrella on a park bench in the rain, in anime-film colours.",
         scene="Redraw as a hand-painted anime-film illustration, not a photograph. Sitting on a wooden park bench in the rain on a green lawn with puddles, a teal-green palette; the person on the right holds a large white umbrella over both of them.",
         outfits=("a cream blouse, a brown skirt, white socks and brown shoes", "a light shirt with rolled sleeves and jeans")),
    dict(id="ca-flower-meadow", name="Wildflower meadow", src="anime_cartoon:15", where=LEFT_RIGHT, tags=["illustration-art"],
         desc="Laughing together in a wildflower meadow in warm painterly light.",
         scene="Redraw as a hand-painted anime-film illustration, not a photograph. Sitting side by side laughing in a meadow of red, yellow and white wildflowers with rolling hills and warm golden clouds in a painterly palette.",
         outfits=("a cream knit sweater", "a peach puff-sleeve dress")),
    dict(id="ca-anime-wedding", name="Anime wedding", src="anime_cartoon:23", where=LEFT_RIGHT, tags=["illustration-art", "weddings"],
         desc="A sunlit anime-film wedding portrait among green trees and clouds.",
         scene="Redraw as a hand-painted anime-film illustration, not a photograph. Holding hands in front of lush green trees and fluffy clouds in summery light.",
         outfits=("a white off-shoulder puff-sleeve dress with a pink sash, a flower crown and a sheer veil", "a navy suit with a green tie and a pink flower boutonnière")),
    dict(id="ca-watercolour", name="Watercolour hug", src="insp:5", where=FRONT_BEHIND, tags=["illustration-art"],
         desc="A loose watercolour painting of a warm hug in fresh green and yellow.",
         scene="Redraw as a loose watercolour painting on white paper, not a photograph, with soft green and yellow washes and splashes around the figures, visible brush texture and paper grain. The person in front smiles at the camera with a wristwatch. The person behind hugs them, arms wrapped around, hands clasped, looking at them lovingly. Both wear soft green embroidered long shirts."),
    dict(id="ca-3d-peek", name="Peek-a-boo in 3D", src="insp:9", where=TOP_BOTTOM, tags=["illustration-art", "toys-3d"], crop=True,
         desc="Two cute 3D animated-film characters peeking round a wall corner.",
         scene="Redraw as a glossy 3D animated-film style character render, not a photograph: big expressive eyes, smooth skin, soft studio lighting. On a plain warm cream background, the two peek around the edge of a wall from the left, hands gripping the wall. The one at the top wears a black top; the one at the bottom wears a white top. Keep each person's hair and key features recognisable in the cartoon style."),
    # ------------------------------------------------------------------ cultural
    dict(id="cm-day-of-dead", name="Day of the Dead", src="mexico_traditional:1", where=LEFT_RIGHT, tags=["festive", "fantasy-characters"],
         desc="A dramatic Day of the Dead portrait with marigolds, candles and sugar-skull paint.",
         scene="Close together in warm candlelight before a marigold altar with candles and decorated skulls, the person on the right leaning against the other's shoulder.",
         outfits=("a black embroidered charro jacket and a wide silver-embroidered sombrero", "sugar-skull face paint, a crown of orange marigolds and red roses, a black floral-embroidered off-shoulder blouse with lace trim and a red shawl")),
    dict(id="cm-folklorico-street", name="Colourful Mexican street", src="mexico_traditional:6", where=LEFT_RIGHT, tags=["festive"],
         desc="Full-length in traditional dress on a colourful cobbled street at dusk.",
         scene="Standing on a cobbled Mexican street at dusk with colourful papel picado banners, terracotta walls and cactus. Frame them a little closer than the reference so both faces are clearly recognisable.",
         outfits=("a white embroidered off-shoulder blouse and a vivid multicoloured tiered folklórico skirt held out at one side, a red flower in the hair", "a black charro suit with silver details and a red neckerchief, holding a black sombrero at the hip")),
    dict(id="cm-red-roses", name="Red roses & velvet", src="mexico_traditional:9", where=LEFT_RIGHT, tags=["weddings"],
         desc="A rich red-on-red portrait with roses among desert agave.",
         scene="Close, looking at each other, in front of large agave plants in soft cloudy light.",
         outfits=("a red ruffled off-shoulder gown with a red flower crown, holding a big bouquet of red roses and dried grasses", "a deep red velvet suit and a burgundy wide-brimmed hat with a red rose on the lapel")),
    # --------------------------------------------------------------- halloween
    dict(id="ch-vampire-gothic", name="Gothic vampire couple", src="us_halloween:1", where=LEFT_RIGHT, tags=["fantasy-characters", "festive"],
         desc="A gothic Halloween portrait with candles, cobwebs and a jack-o'-lantern.",
         scene="Standing close in a Halloween set: white spider-web gauze drapes, a skeleton prop, candles and a glowing jack-o'-lantern, with dark dramatic makeup on both.",
         outfits=("a gothic burgundy-and-black corset dress with lace gloves, fishnets and tall boots", "a vampire costume with a black cape lined in red, a ruffled white cravat and a black brocade vest")),
    dict(id="ch-skeleton-witch", name="Skeleton & witch", src="us_halloween:5", where=LEFT_RIGHT, tags=["festive"],
         desc="A cheerful Halloween porch of pumpkins and fairy lights, skeleton and witch.",
         scene="Smiling together on a decorated porch at night with warm fairy lights, wreaths and many glowing pumpkins. On the left: a black skeleton onesie with a hood and a skull printed on it. On the right: a pointed witch hat with gold stars and moons and a black star-patterned sheer cape."),
    dict(id="ch-witch-wizard", name="Witch & wizard", src="us_halloween:13", where=LEFT_RIGHT, tags=["fantasy-characters", "festive"],
         desc="An autumn-street Halloween portrait of a witch and a wizard with a pumpkin.",
         scene="Standing close on a cobbled street beside an autumn-ivy wall with scattered leaves and pumpkins; the person on the left holds a pumpkin.",
         outfits=("a black pointed witch hat and a long black dress with ruffled sleeves", "a black pointed wizard hat and long black robes with a leather belt, with a long grey wizard's beard as part of the costume")),
    dict(id="ch-fantasy-elves", name="Fantasy elves", src="us_halloween:15", where=LEFT_RIGHT, tags=["fantasy-characters"],
         desc="A playful fantasy portrait of two elves by a ruined gothic arch.",
         scene="Standing close and looking at each other with a playful smile in front of a ruined gothic stone arch with ivy, in soft overcast light, both with pointed elf ears.",
         outfits=("curling ram-style horns and an olive green wrap dress", "a crown of antlers and a black button-up shirt with a pendant necklace")),
]
# fmt: on

# Two templates with text the person can change.
POSTER_SCENE = "Create a vertical festival poster with a double-exposure design on a warm cream background. A large silhouette of the person on the left, in profile and filled with a deep night sky, a full moon and a city skyline at sunset, leans toward the person on the right, who wears a red and gold saree with white jasmine flowers in the bun and holds a small round mirror to the other's face, the other's reflection in it. Brass lamps and festive foliage frame the corners. "
CARD_SCENE = "Create a flat-lay photograph of a deep burgundy holiday card lying on a white marble surface beside a white envelope and a loose ribbon. The card shows a black-and-white photo-booth strip of two frames of the two people laughing and nuzzling cheek to cheek. "

TEXT_TEMPLATES: list[dict[str, Any]] = [
    dict(
        id="cf-karwa-poster",
        name="Karwa Chauth poster",
        src="india_festival:25",
        where=LEFT_RIGHT,
        tags=["festive"],
        desc="A festival poster in a double-exposure design with your own greeting and names.",
        lead=POSTER_SCENE,
        text_clause=(
            " The poster's headline reads \"",
            "greeting",
            '" in a flowing script with the main word in a bold serif, top right.',
        ),
        extra=' Keep the small supporting lines in the same places in small elegant type: "Same moon, same love, always" top left, "A love that prays, a bond that stays forever" under the headline, and "Celebrating a love beyond time" at the bottom.',
        optional_clause=(', and in small elegant type at the bottom, the names "', "names", '"'),
        inputs=[
            {
                "kind": "text",
                "key": "greeting",
                "label": "HEADLINE",
                "required": False,
                "default": "Happy Karwa Chauth",
                "maxLength": 32,
                "examples": ["Happy Karwa Chauth", "Happy Diwali", "Happy Anniversary"],
            },
            {
                "kind": "text",
                "key": "names",
                "label": "NAMES",
                "required": False,
                "maxLength": 40,
                "placeholder": "Aarav & Meera",
            },
        ],
    ),
    dict(
        id="cx-photobooth-card",
        name="Photo-booth holiday card",
        src="us_christmas:22",
        where=LEFT_RIGHT,
        tags=["festive"],
        desc="A burgundy holiday card with a black-and-white photo-booth strip of the two of you.",
        lead=CARD_SCENE,
        text_clause=(
            " The card's greeting reads \"",
            "greeting",
            '", the first word in capital letters at the top left and the rest in a flowing script along the lower left.',
        ),
        extra="",
        optional_clause=(', with a small line of text under the greeting reading "', "family", '"'),
        inputs=[
            {
                "kind": "text",
                "key": "greeting",
                "label": "GREETING",
                "required": False,
                "default": "Happy Holidays",
                "maxLength": 28,
                "examples": ["Happy Holidays", "Merry Christmas", "Season's Greetings"],
            },
            {
                "kind": "text",
                "key": "family",
                "label": "FAMILY NAME",
                "required": False,
                "maxLength": 30,
                "placeholder": "THE PATELS",
            },
        ],
    ),
]

#: For templates with gendered outfits: what "You wear" offers, in the order the
#: outfits appear in `outfits` (the first is worn by the person on the first
#: side of `where`). Each is (words in the sentence, label in the app), at most
#: 40 characters. The person wearing an outfit stands where that outfit is in
#: the reference, so position follows clothing and nobody is put in the wrong
#: outfit; "both in suits" and the like go in the optional note.
PICKS: dict[str, tuple[tuple[str, str], tuple[str, str]]] = {
    "cw-garden-lights": (("the suit", "Suit"), ("the bridal gown", "Bridal gown")),
    "cw-lace-gown": (("the bridal gown", "Bridal gown"), ("the suit", "Suit")),
    "cw-ballroom-aisle": (("the tuxedo", "Tuxedo"), ("the bridal gown", "Bridal gown")),
    "cw-palace-lehenga": (("the sherwani", "Sherwani"), ("the lehenga", "Lehenga")),
    "cw-lakeside-lehenga": (("the sherwani", "Sherwani"), ("the lehenga", "Lehenga")),
    "cw-sacred-fire": (("the sherwani", "Sherwani"), ("the lehenga", "Lehenga")),
    "cw-seaside-garlands": (("the lehenga", "Lehenga"), ("the sherwani", "Sherwani")),
    "ce-rose-arch": (("the shirt and trousers", "Shirt & trousers"), ("the sundress", "Sundress")),
    "ce-bw-garden": (("the summer dress", "Dress"), ("the white shirt", "Shirt")),
    "cf-moonlit-ritual": (("the saree", "Saree"), ("the sherwani", "Sherwani")),
    "cf-sieve-glance": (("the kurta", "Kurta"), ("the saree", "Saree")),
    "cs-bridal-studio": (("the bridal gown", "Bridal gown"), ("the suit", "Suit")),
    "cs-ivory-stool": (("the cream suit", "Cream suit"), ("the lace gown", "Lace gown")),
    "cs-red-backdrop": (("the red gown", "Red gown"), ("the black suit", "Black suit")),
    "cc-manor-garden": (("the linen suit", "Linen suit"), ("the silk dress", "Silk dress")),
    "cc-lake-como": (
        ("the polo and trousers", "Polo & trousers"),
        ("the 1950s dress", "1950s dress"),
    ),
    "cc-paris-twirl": (
        ("the shirt and trousers", "Shirt & trousers"),
        ("the cream dress", "Cream dress"),
    ),
    "cv-sepia-1920s": (("the lace dress", "Lace dress"), ("the pinstripe suit", "Pinstripe suit")),
    "cv-oval-frame": (("the floral blouse", "Blouse"), ("the brown suit", "Suit")),
    "cv-hollywood-bw": (("the lace gown", "Gown"), ("the tuxedo", "Tuxedo")),
    "ca-seaside-anime": (
        ("the shirt and jeans", "Shirt & jeans"),
        ("the floral dress", "Floral dress"),
    ),
    "ca-sky-embrace": (("the cream shirt", "Shirt"), ("the red top and skirt", "Top & skirt")),
    "ca-rainy-bench": (
        ("the blouse and skirt", "Blouse & skirt"),
        ("the shirt and jeans", "Shirt & jeans"),
    ),
    "ca-flower-meadow": (("the knit sweater", "Sweater"), ("the peach dress", "Peach dress")),
    "ca-anime-wedding": (("the white dress", "White dress"), ("the navy suit", "Navy suit")),
    "cm-day-of-dead": (
        ("the charro jacket", "Charro"),
        ("the skull paint and marigolds", "Skull paint"),
    ),
    "cm-folklorico-street": (
        ("the folklórico skirt", "Folklórico skirt"),
        ("the charro suit", "Charro suit"),
    ),
    "cm-red-roses": (("the red gown", "Red gown"), ("the red velvet suit", "Velvet suit")),
    "ch-vampire-gothic": (
        ("the gothic dress", "Gothic dress"),
        ("the vampire cape", "Vampire cape"),
    ),
    "ch-witch-wizard": (("the witch dress", "Witch"), ("the wizard robes", "Wizard")),
    "ch-fantasy-elves": (
        ("the horns and green dress", "Horns & dress"),
        ("the antlers and shirt", "Antlers & shirt"),
    ),
}
