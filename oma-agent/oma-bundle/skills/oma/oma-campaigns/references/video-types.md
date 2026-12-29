# Making the video types of the social play

The `product-social` play makes each video with one of these functions: `physical-product-video`, `digital-product-video` or `service-video` for what the brand sells, and `story-video` for a drawn story with a character. Each has its video types. This file says how to choose a type and how to make it from each of the four sources. When a skill says something else, the play's rules win, then the function, then this file.

## The four sources

| Source | What it is | Made with | The rule that never bends |
|---|---|---|---|
| `assets` | The brand's own photos, logos, icons, templates, screenshots, and generated pictures | The scenes of `physical-product-video` for photos of physical products; `cinetic` for files and screens | The brand's own are shown as they are. Never redrawn, recoloured or bent. |
| `clips` | The brand's own footage, and generated clips. Licensed stock only for life around it. | The `clip` scene of `physical-product-video`, or `cinetic` | Stock and generated clips never pass for the brand's work, product, place or customers. |
| `2d` | Drawn animation, made in code from vector shapes | `cinetic` | A stranger knows the product at once. Real logos and icons stay the real files. |
| `3d` | Models made in code with three.js | `cinetic` (`GLView`, `softStudio`) | The model is checked against the real photos or files. It shows nothing the facts do not say. |

A video can mix sources, but it keeps one look: one light, one palette, one font. Soft footage beside loud flat colours looks like two different ads.

## Worth watching
Nobody opens Instagram to see a product. A video that is true, sharp and well made still fails when a stranger has no reason to stay. So this comes before the type and the script.

**Write one sentence for the idea:** "<Who> watches to the end because <what they get>, and sends it to <whom>." What they get is one of these:

| They get | It works when | Example for an icon family |
|---|---|---|
| **Something useful** | They can do it today, also without buying | "Why your menu looks off": one icon has another line width. Fix it, and the row clicks into place |
| **A surprise** | They believed something else a second ago, or never thought about it | The save icon is a floppy disk. What would it be if somebody drew it today? |
| **A laugh, or "that is so me"** | It is a moment they lived through | Version 14 of a "final" icon, and the client picks the first |
| **A game** | They can win or lose in seconds | 24 icons, one doesn't belong, five seconds |
| **Something good to look at** | Something really changes, is made or fits, and they want to see it finish | 40 loose lines fall and become one fox |

**This is no reason, so it is no video:**
- The thing in version A, then in version B: thin and bold, blue and green, old and new. "Which one?" alone doesn't save it.
- The product turning, floating or changing colour to music.
- A list of features, sizes or styles.
- "Look how nice it is."

A difference between two versions is worth a video only when it **decides something people care about**: the thin one disappears on a phone in the sun, the bold one shouts in a long list. Then the video is about that moment, and the versions are only the answer.

**Three tests. Each needs a yes:**
1. **The stranger:** would somebody who will never buy it still watch to the end?
2. **The question:** does the first second open something that only the ending closes? If they can guess the rest after 2 seconds, they leave.
3. **The friend:** can you name the person they would send it to, and why?

**Compare three ideas for each video,** with three different things people get, and take the one that passes best. Write on the card why the others lost. When none passes, make no video: ask for material, or give the slot to a carousel or an image.

## Choosing a type
First see whether it is a story: the play says when and how often ([Stories](../plays/product-social/rules.md#stories)). For all other videos, on the planning card, in this order:
1. Take the point of the post and its [idea](video-ideas.md), then the types the idea names for the function. Without an idea: the types in the function's table that suit the point.
2. Leave out each type whose "Needs" can't be met. A [generated picture or clip](../plays/product-social/rules.md#generated-pictures-and-clips) can be a setting, a person, hands or an object, never the product's own look, a screen, a result or a customer.
3. Leave out the type of the last video on the channel, and take one that was not used for a while.
4. Prefer pictures to drawings: `clips` and `assets` before `2d` and `3d`, unless the point is something a camera cannot show. The brand's own come first where they show the point as well as a generated one.
5. When two are left, take the one with the better verdict in the weekly review.

A type made with `cinetic` takes one to three hours, a `3d` one the longest. Reserve it 2 days ahead, and keep the play's limits for `cinetic`, `2d` and `3d` videos.

## What every type keeps
- **Length:** aim for 10 to 20 seconds. Go longer only when each second shows something new. A Reel, Short or TikTok is never over 60. A story takes 20 to 30, or up to 60 with a second try.
- **First second:** the subject, large, and the point in 5 words or fewer. Not a logo, not half a sentence.
- **Size:** the subject fills at least half of the frame's width in every scene. No wall of tiny things for more than 2 seconds. No word smaller than 40 px on a 1080 px wide frame.
- **Words and picture change on the same frame.** A picture shows what its words say. When nothing shows a step, generate a picture of it or change the step, never the truth.
- **Words stay off busy ground:** never over a face, a painted pattern, a screen's text or another line.
- **A reason to care:** one beat shows the thing in real use ([below](#the-reason-to-care)).
- **Change:** the subject stays in one place for at most 3 changes in a row; then the view changes. Only a type whose table says that the frame or the drawing stays may go on longer. No arrangement twice in a row, and never the same move for every item in a list. Nothing stands still for more than 2 seconds, and a slow swell of a few pixels is standing still.
- **Never an empty frame between scenes:** the next picture is already coming in while the old one leaves. A wipe or a flood of colour carries something with it.
- **Moving edges keep off words.** An edge between two colours, a wipe or a wave never crosses a line while people read it, also when the letters change colour with it. Move the picture instead.
- **Safe area:** no words in the top 12 % or the bottom 20 % of a vertical frame. The picture itself goes to the edges.
- **Ending:** the subject once more, large, one line, and the site or the next step big enough to read. Not a small card on an empty ground.

## The brand in the film
These are marketing videos. Somebody who sees three of them knows that they come from the same brand, by how they look and by how they talk.

### The look
The video maker runs `brand-look` once for the campaign, on the brand folder, and saves `look.json` with its files in `look/` in the campaign folder. When another campaign of the brand has a `look.json` that can be opened, copy that one, so that the whole channel matches. Make it again only when the brand record changed.

- **Every video, cover, carousel and image uses it:** its palette, its type set, its logo and its backgrounds. No other font and no invented brand colour.
- `cinetic` and `story-video`: put the palette and the type set into the film's own settings before the first scene.
- The scenes of `physical-product-video`: set `"look"` in the storyboard to that folder.
- Videos with a creator's look: the takes stay plain, as a phone films them. The words on screen, the label, the closing and the cover have the brand's look.
- The logo is small in the closing, never in the first second. The subject keeps its own colours.
- `voice` in `look.json` is only needed when a video speaks. Without a connected voice engine take one from the local engine, once, and use it in every video.

### The voice
`brand-voice.md` in the campaign folder says how the brand talks. The team lead writes it from the brand's own words: its site, its own posts, the voice in the playbook and what the owner wrote. One page:

| Part | What it holds |
|---|---|
| We sound | 3 traits, each with a sentence of the brand that shows it, and where it was read |
| We never sound | 3 opposites, such as loud, cute or corporate |
| Our words | The names of products and features as the brand writes them, words it likes, words it never uses |
| Our habits | You or we, short or long, jokes or none, emoji or none, capitals and full stops on screen |
| Real lines | 5 sentences of the brand, word for word, with their links |
| From the owner | Each change the owner made to a draft, as it was and as it is now, newest first |

- **Everything people read or hear follows it:** the first line, the words on screen, the spoken lines, the last line, the caption, the replies.
- **The ideas follow it too.** A calm brand makes a quiet riddle, not a shouting meme. A trend that the brand would never say is dropped.
- **Read the script aloud next to the real lines.** Could the same person have written both? Else write it again.
- Too few real words: write plainly and friendly, say so in the file, and ask the owner once for three texts they like.
- Facts and honesty win over the voice: it never makes a claim bigger, and it never makes a made-up presenter say "we".

## The reason to care
A film that only shows how a thing looks gives nobody a reason to want it. So every script has one beat of 2 to 4 seconds, named in its `Use` line, before the closing:

| It shows | The beat |
|---|---|
| Something people can hold | In a hand, on a person, in its place at home; else the detail that solves a problem |
| An app or files | The file at the size people use it, or search, choose, copy on the real screen |
| Work done for people | The result, or the moment the customer gets something out of it |

- It takes the brand's own picture first. When there is none, take the nearest true thing (the real size, a detail that matters), or a generated scene of somebody who needs it with the product in the next one, and ask the owner once for the picture.
- Only a story (`story`, `story-2d`, `story-video`) may leave it out: its turn or its last line is the point. A `story-video` still shows the real thing once.

## Making a film with Cinetic
1. Load `cinetic` and `cinetic-studio`, and start a new film from the kit in your scratch folder. Copy an earlier film of this campaign when it has the same type: change the material, the words, the colours and the order, not the machinery.
2. Copy the real files into the project. Vector files go in as inline SVG, with both tones of a two-tone file. Photos of physical products may use the cut-outs that `physical-product-video` makes. Never cut out, shade or tilt a file that is already flat, such as an icon, a page or a screen.
3. Look three times, not after every edit:
   - **Key stills:** one still for each scene, in one picture. Correct the design here.
   - **Preview:** the whole film at half size. Correct the timing here.
   - **Final:** the frame sheets, the joins and the closing of the finished file.
4. One render at a time, with `CINETIC_CONCURRENCY=2`, in the background with a log file. At most two final renders for one card.
5. Put a list of the original files the film shows on the card. Make a PNG of each vector file, so that the writer can open it.

## Clips
- Look at the clips before the script is written: `social_video.py clips <brand> --out OUT/clips.jpg` (in the scripts of `physical-product-video`). **The scenes come from what the clips show.** A script with a step that no clip shows goes back to the writer, for a generated clip or another step.
- Real hands, tools and faces fill the frame. Crop a wide clip so that the action is in the middle.
- Use each view once: wide, hands, tool, result. Two clips that look alike count as one.
- Start on movement, never on a soft or half-seen picture. Give all clips one colour treatment.
- Cut on the beat: 1.5 to 3 seconds a clip. Big numbers for steps may open as windows onto the footage.
- A stock clip needs its licence record, and no watermark. Look at a full-size frame: a mark such as "coverr+" means that the clip is not free, whatever the tool says. Do not use it.
- Every real person who can be recognised has said yes to being shown in ads.
- A clip from Seedance or Kling, when such a tool is connected: [Generated video](generated-video.md). It shows life around the product, never the product.

## 2D
- Say in one line why this is drawn: it explains something a camera cannot show, or it tells a small story with the brand's own shapes.
- Write the style down first: shape language, line or no line, 5 or 6 colours from the brand's palette, one light side.
- Draw the main objects on one sheet and look at it before you animate. It has to look like the work of a good illustrator, not clip art.
- Prefer objects, diagrams, hands or one large head. Use a whole person only when the sheet passes, with arms and legs that bend and stay attached, and hands that touch what they hold.
- Things have weight: they start slowly, overshoot a little and settle. A figure that only slides or bobs is not animation.
- A drawing explains the work. It is never shown as a real customer, a real result or original footage.

## 3D
- Say in one line why this is a model: to look inside, take apart, turn round, or give flat things a body.
- **Model first, film later.** Put each model on a plain ground and look at it from the front, the side and three quarters, next to the real photo. Correct the outline, the proportions and the joints until a stranger names the object at once.
- Give it real form: rounded edges, wall thickness, parts that meet. A body of revolution (a pot, a bottle) is a lathe from the photo's outline; spouts, handles and cables are tubes along a curve. A flat vector file becomes a solid with `SVGLoader` and `ExtrudeGeometry`; holes stay open.
- **Smooth the bevels.** `ExtrudeGeometry` shades each small triangle flat, so round edges show facets. Give curves 12 segments and bevels 6, then run the shape through the kit's `smoothExtrude`: it smooths the bevel and the sides, and keeps the front and back faces flat. Make the bevel wide enough to catch the light: a thin one still looks like a flat icon.
- Keep the brand's colours true: `softStudio` with `toneMapping: 'neutral'`. Its default makes strong colours pale. Compare a still with the brand's hex. A dull ground makes a good model look cheap, so give the ground a brand colour too, and let one soft light come from the side.
- Few and large. Three big objects are better than forty small ones.
- No people. A scene that needs a person's hand or face is a clip, not a model.
- Steam, water and smoke are where models look worst: thin and soft, or left out.
- Motion comes from the frame number only, never from a clock or a random value.
- Time 10 frames early. More than 3 seconds a frame: fewer objects, baked shadows and no refraction first. Never save time with rough curves or flat shading: that is what people see.
- Never invent the inside of a product. A cut-away needs the brand's own drawing, part photos or a checked source, and the caption says that it is an illustration.

## The check by somebody else
The maker's own check cannot see a wrong picture: it passed films with a missing tint and with cut-off products. So the writer looks too, and compares.

The maker makes the sheets from the finished file, two frames a second:
`ffmpeg -v error -y -i video.mp4 -vf "fps=2,scale=270:-2,tile=8x3" frames-%d.jpg`
For 16:9: `-vf "fps=1/3,scale=480:-2,tile=4x5"`.

### Looking at the joins
Two frames a second miss what happens between two scenes: a blank frame, a word cut in half, an icon that lands on a line. So the maker also makes these from the finished file:
`check_video.py <video> --looks <folder>` (in the scripts of `physical-product-video`)

- `joins-*.jpg`: one row for each change of scene, frame by frame. The command prints the time of each row.
- `closing.jpg`: the last 3 seconds.

The maker and the writer look at every row. Send it back when a frame is empty, when something covers or cuts a word that can be read, when a thing leaves before the next is there, or when the closing stands still or cannot be read in one go.

### The six points
The writer opens every sheet, the joins, the closing, the cover and the original files, and writes one line for each point:

| Point | Passes when |
|---|---|
| True | What is shown matches the originals in shape, pattern, tint and colour. For `2d` and `3d`: a stranger knows it as the same thing. A generated picture has no wrong hands, letters or logos, and shows no product or screen that isn't the brand's. Every word matches the facts and the picture under it. |
| The brand's | The look is the one in `look.json`. The words could stand beside the real lines in `brand-voice.md` ([The brand in the film](#the-brand-in-the-film)). |
| Clear | Somebody who never heard of the brand gets the point without sound, in the first seconds. |
| Well made | Nothing is cut off, blurred, overlapping, tiny, empty or unreadable, also in the half second between two scenes. |
| Alive | Things really change, and no two scenes feel the same. |
| Worth it | The film gives what the card's sentence promises ([Worth watching](#worth-watching)), and the three tests still get a yes from the frames alone. Name the second at which a stranger would leave. If there is one before the ending, it fails. |

Send it back when one of the six fails. "Correct, but dull" is a fail. Name the seconds and the change, most important first. After two rounds, give up the idea: take another type for the slot and note why in the post log.
