# Drawing characters that stay the same

Each character is one component in one file, `cast.tsx`. Every scene uses that component. Nobody draws a character a second time, so nothing can drift.

## Who to draw
Easy first: an object with a face, an animal of few shapes, one large head, a whole person. Take the easiest one that can tell the story.

- The brand has a mascot: use its own file, cut into layers. Never redraw or recolour it.
- A whole person only when the sheet passes, with arms and legs that bend and hands that touch what they hold.
- Somebody who isn't important stays out of the frame. The owner of a plant can be a watering can that leans in.
- Two characters differ in outline, colour and temper. Fill both with black: you still know who is who.

## The sheet
Write this down first, one block for each character, then draw it:

```md
Name and temper: <one line>
Outline: <2 or 3 basic shapes>
Colours: <HEX for each part, one darker tone of each for the side away from the light>
Face sits on: <the part>, <width of the eyes against the width of that part>
Parts that move: <part, the point it turns about, from where to where>
States: <what changes in the story, as a number from 0 to 1>
Size: <height against the other characters and the product>
```

Then register a second film `cast` in `src/films.ts` with `duration: 1` and draw on it, on a plain ground:

1. **Views:** the front. A three-quarter or side view only when a scene needs it: move the face to one side of the same body and make the far eye narrower.
2. **Expressions:** all the moods the script needs, each with its name under it. The rig has `calm`, `sad`, `worried`, `happy`, `surprised` and `deadpan`; mix two with `feel(p, moods.sad, moods.happy)`.
3. **Mouths:** closed, open, wide, for each character who speaks. Eyes shut once.
4. **States:** 0, a third, two thirds, 1.
5. **Together:** all characters, the props and the product side by side at their real sizes, and the product next to its real photo.

`node scripts/frames.mjs still --film cast --frame 0 --full --out out/cast.png`, then look at it with `vision_analyze`, and at one face alone at full size with its eyes shut. It passes when:
- a stranger names each character, and each mood without its label;
- nothing is detached, bent the wrong way or cut off;
- the light comes from one side in every drawing;
- the product has the shape, parts and colours of the photo.

## The rig
`kit/rig.tsx` has what every character needs. The bodies are yours.

| Piece | What it does |
|---|---|
| `<Face mood mouth look shut ink>` | Eyes, lids, brows and mouth inside an `<svg>`, on any colour. `look` is -1 to 1, sideways and down. Change `gap` and `s` for another face |
| `moods`, `feel(p, a, b)` | Six expressions, and the way from one to the next in 6 to 10 frames |
| `blink(frame, seed)` | Goes into `shut`. Uneven gaps, as in life |
| `idle(frame, seed)` | `breath`, `sway`, `bob`, `tilt`, each with its own rhythm. Turn and stretch the body about its feet |
| `<Limb from to upper lower bend>` | An arm or a leg with a joint. The hand stops where the arm ends, and never comes off |
| `<Voice>`, `mouthOf`, `<Bed>` | The lines, the mouth of the one who speaks, the music that makes room |

The feet of a body are at 0,0. Then size, tilt and breath all start on the ground:

```tsx
const f = useCurrentFrame(); // the frame of the film: do not put scenes that talk into a <Sequence>
const i = idle(f, 5);
<g transform={`translate(790 1462) rotate(${i.sway}) scale(0.9 ${0.9 * i.breath})`}>
  <Gus mood={moods.deadpan} mouth={mouthOf(voice, 'gus', f)} shut={blink(f, 5)} />
</g>
```

- **Drive a state, not a pose.** One number, such as `droop`, moves every leaf. Give each part a little more or less of it, so that they don't move as one plate.
- **Colours** live in one object, `C`. The same colour is never typed twice.
- **Shadow:** one soft ellipse under the feet, in the same component, so that it follows.

## Lips
The mouth follows the loudness of the line: closed, open, wide. `scripts/voice.py lay` works it out, one shape a frame. It opens fast, closes a little slower and keeps each shape for 3 frames, so that it doesn't flicker. That is enough for a drawn face.

- Only the one who speaks moves the mouth. The storyteller has none.
- While somebody speaks, the others look at them.
- Without a voice, open the mouth for a feeling (surprise, a sip), not for the words.

## When something looks wrong
| You see | Do this |
|---|---|
| The sad one looks angry | The inner ends of the brows go up: `brow` below 0 |
| A sticker that slides about | Move the feet's shadow, the breath and the tilt with it; let it overshoot |
| A face from another film | One `ink`, one line width, one light side for all |
| Two characters blink together | Another `seed` |
| The drawing is nicer than the product | Go back to the photo |
