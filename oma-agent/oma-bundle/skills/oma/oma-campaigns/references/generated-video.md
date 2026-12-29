# Generated video

How to make a clip with Seedance or Kling, through the tool the owner connected. The play's rules and limits win over this file. Checked on 29 December 2026 in public documentation. No paid job was run. "Not confirmed" means: don't build on it, test it first with the cheapest job.

- **One take is one paid job.** Open the tool's schema before the first call, and use only the names it shows.
- **In `product-social`, a connected tool makes the clips, only of life around the product,** and `gemini` makes them when none is connected ([its rules](../plays/product-social/rules.md#generated-pictures-and-clips)).

## Which connection
Use only what is connected in this campaign. With more than one, take the first line that fits:
1. The one the owner named as preferred.
2. One that holds the owner's own credits.
3. The Composio wallet (`fal-ai` without a key).

| Connection | Who pays | Seedance | Kling | Product photos as references | Same voice in every take |
|---|---|---|---|---|---|
| `higgsfield-mcp` | Higgsfield credits | 2.5, 2.0 | 3.0, 3.0 Turbo, 2.6 | Seedance yes; Kling only a first and last picture | Seedance: yes |
| `kling` | Kling credits | No | 4.5 Preview, 4.0, 4.0 Flash | 4.0 and 4.0 Flash: yes | 4.0: yes, when `who_am_i` shows it |
| `fal-ai` with the owner's key | fal account | 2.6, 2.5, 2.0 | 4.5 Preview, 4.0, 3.0 and older | Yes | Seedance 2.5 and 2.6: yes |
| `fal-ai` without a key (Instant) | Composio wallet | 2.0, only 16:9, 4 seconds, from text | 3 Pro from a first picture; 2.5 Turbo Pro | **No** | **No** |
| `byte-plus-ark` | BytePlus account | 2.6, 2.5, 2.0 | No | Yes | Yes |
| `openrouter` with the owner's key | OpenRouter credits | 2.6, 2.5, 2.0 | **No** | Yes | Yes |

- **Find out which `fal-ai` you have:** call `FAL_AI_GET_PRICING` for the model. It starts no job and works only with the owner's key. When it answers that it needs an own account, you have Instant.
- **Instant makes no presenter.** Use it for a `hands` shot that starts from a real upright photo.
- **Higgsfield:** the Starter plan has only Seedance 2.0 Fast and Mini. Plus and higher have all Seedance models. The Free plan has 0 credits.
- **BytePlus:** the connection must be in the Johor region. Seedance has to be activated, which takes a balance, savings plan or model pack of about $30.
- **Kling:** an account on `kling.ai` and one on `klingai.com` (China) are separate. This connection is for `kling.ai`.

## Which model for which shot
| Shot | First choice | Else |
|---|---|---|
| A presenter speaks, same face and voice | Seedance 2.5 with character still, product photos and voice sample | Kling 4.0 with the same references |
| Hands use the product | Seedance 2.5 with product photos | Kling 4.5 Preview on fal, or Kling 4.0 |
| It must start on the real photo | Kling from a first picture | Seedance from a first picture |
| Life around the product | Seedance from text, 9:16 | Kling; `gemini` in `product-social` when no video tool is connected |
| Close detail, label, small print | **No model.** The real photo | The real clip |

- This order is our starting point, not a test result. Follow the campaign's own take ledger once it has one.
- **Ask for `9:16` in the setting,** not only in the prompt. Crop a first picture to 9:16 before you use it: Seedance 2.5 copies its shape, and Kling 3 Pro on fal has no setting for the shape.
- **Set the length yourself:** the beat plus 1 second. Seedance makes at least 4 seconds, Kling at least 3. Never leave it on `auto` or `-1`: length is price.
- **Sound:** switch it off for a shot without speech. On Seedance it costs the same either way; on Kling 3 Pro sound costs more.
- On BytePlus and fal, a Seedance job takes a first picture or reference photos, never both.

## Making a take
1. **Before:** write the prompt, collect the references, get the price ([Money](#money)), write the ledger line. Then submit **once** and save the job ID on the card at once. Ask for the status every 30 seconds or slower, unless the tool names a time.
2. **After:** save the result link on the card with the day and hour. The role with `terminal` downloads it the same day.

### References need a public link
Most tools fetch each photo or voice sample from a public `https` link. They can't read a file on this machine.
1. Take the link the brand's own site already has, when it opens the picture itself without a sign-in.
2. Otherwise the role with `terminal` puts the files in one folder and runs `hermes --run-module hermes_cli.oma_workspace.public_files publish <folder>`. It prints a link for each file.
3. Read `expires_at` in the answer. Without a public Console address a link works for about an hour, so start the jobs right away.
4. After the last take, run the same command with `delete <id>`. Links that expire by themselves need no `delete`.
5. Never paste a picture as base64 text into a call. Never publish a photo the brand has not shown in public yet, unless the owner said yes.

### `higgsfield-mcp`
1. `HIGGSFIELD_MCP_MODELS_EXPLORE` with `action: get` and `model_id: seedance_2_5` shows the settings.
2. `HIGGSFIELD_MCP_MEDIA_IMPORT_URL` for each reference (50 MB at most). Keep the `media_id`; generation takes no links.
3. `HIGGSFIELD_MCP_GENERATE_VIDEO` with `get_cost: true` gives the price and starts nothing.
4. The same call without `get_cost`: `mode: omni_reference`, `aspect_ratio: 9:16`, `duration`, `resolution`, `generate_audio`. Each `media_id` goes in `medias` as `value`, with the role step 1 shows: `image_references` for photos, `audio_references` for the voice.
5. `HIGGSFIELD_MCP_JOB_STATUS` with `jobId`. Wait `poll_after_seconds` between calls. The result has the link.

- Leave `use_unlim` off, unless the owner asked to use free generations.
- Never call `HIGGSFIELD_MCP_REVEAL_GENERATION`: it confirms rights in the owner's name.

### `kling`
1. `who_am_i` lists the models, settings and inputs of this account. Use only what it returns.
2. Pick the tool: `omni_ref_video` with `kling-video-v4_0` for product photos and a voice; `image_to_video` for a first picture (`first_image`); `text_to_video` for neither.
3. Give photos and the voice in `inputs`, as public links with the slot names `who_am_i` shows. `file_upload` also exists, but its second step needs a role with `terminal`.
4. `query_membership_and_credits` directly before the job. Stop when the balance is zero or unknown.
5. Submit with `model`, and with `prompt`, `duration`, `aspect_ratio` and `resolution` as `{name, value}` pairs in `arguments`. Save `generationId` and `creditsConsumed`.
6. `query_tasks` with that `generationId`, until `works` has the video. When a link has expired, call it again for a new one.

- Draft: `kling-video-v4_5_preview` at `480p`, then `draft_to_final_video` with the `workRef` for 1080p. Here that model takes a first and last picture, no product references. The 1080p step can need a paid Kling membership.
- Voices are still being rolled out by account. When `who_am_i` shows none, make no presenter with Kling.

### `fal-ai`
1. `FAL_AI_SUBMIT_ASYNC_JOB` with `model_id` and `input`. Save the whole `request_id`.
2. `FAL_AI_GET_QUEUE_REQUEST_RESULT` with the same `model_id` and `request_id`. It is free and also tells the status.

- **With the owner's key:** `bytedance/seedance-2.5/reference-to-video` (`image_urls`, `audio_urls`, named `@Image1`, `@Audio1` in the prompt), `kling/v4.5-preview/reference-to-video` (1 to 9 `image_urls`, no voice sample) or `kling/v4/reference-to-video`. Set `aspect_ratio`, `duration` and `resolution`.
- **Drafts:** Seedance 2.5 with `draft: true`, then `bytedance/seedance-2.5/draft/complete`. Kling 4.5 with `resolution: 480p`, then `kling/v4.5-preview/draft-to-video`. Both take the `draft_id`, for 14 days.
- **Instant:** copy the full example for the model from the tool's schema, and change only the prompt and the picture link. Any other field is refused. For Kling 3 Pro, `fal-ai/kling-video/v3/pro/image-to-video`, give `start_image_url` cropped to 9:16 and set `generate_audio: false`.
- Don't use `FAL_AI_RUN_MODEL_SYNC` or `FAL_AI_SUBSCRIBE_ASYNC_JOB`. When they time out, the paid job goes on.

### `byte-plus-ark`
1. `BYTE_PLUS_ARK_CREATE_VIDEO_TASK` with `model` (`dreamina-seedance-2-5-260628`), `ratio: 9:16`, `duration`, `resolution`, `generate_audio` and `watermark: false`.
2. In `content`: one `text` item, each photo as `image_url` with `role: reference_image`, the voice as `audio_url` with `role: reference_audio`.
3. `BYTE_PLUS_ARK_GET_VIDEO_TASK` with `task_id`, until `succeeded`. The link is in `content.video_url`. **It works for 24 hours.**

- Draft: Seedance 2.5 with `draft: true`. Finishing a draft through this tool is not confirmed.

### `openrouter`
1. `OPENROUTER_LIST_VIDEO_MODELS` shows what each model can do and costs. Kling was not in the list on 29 December 2026.
2. `OPENROUTER_CREATE_VIDEO_GENERATION` with `model: bytedance/seedance-2.5`, `aspect_ratio: 9:16`, `duration`, `resolution`, `generate_audio`, and photos and voice in `input_references`.
3. `OPENROUTER_GET_VIDEO_GENERATION` with `job_id`, until `completed`. Then `OPENROUTER_GET_VIDEO_CONTENT` fetches the file. Do it at once: the stored copy ends at `expires_at`.

## The product in the picture
1. **Give 2 to 4 real photos:** the whole product, the side people will see, the label, the size in a hand. Only the brand's own.
2. **Say it in the prompt:** "the <product> from the reference photos, unchanged", then its shape, colour and number of parts.
3. **Start with the shot where the product is largest.** When the model can't hold it there, make no other product shots with it.
4. **Compare every shot with the originals,** side by side: outline, parts, colour, label, logo, size. One difference is a fail.
5. **After a fail, cut to the real photo or clip.** Never blur, crop or cover a wrong product to save the take.
6. Never show a result, a test, a screen or a before-and-after with a generated take.

## A presenter
1. **Make one still of a made-up grown-up.** Plain clothes, no logo, no uniform, no likeness to a known person. Never start from a photo of a real person.
2. **Make one voice sample of 5 to 10 seconds** (`mp3` or `wav`) that says the brand's name right. In Higgsfield: `HIGGSFIELD_MCP_GENERATE_AUDIO` with a voice from `HIGGSFIELD_MCP_LIST_VOICES`. In Kling: a voice from `voice_list`. Elsewhere: the speech of the first good take, cut out by the role with `terminal`. Never a real person's voice.
3. **Use the same two files in every take of the campaign,** and the same words for the person in every prompt.
4. **Give the line word for word** at the end of the prompt: `Says, in a calm voice: "..."`. About 5 words in 2 seconds.
5. **The label "AI presenter" is readable from the first frame to the last,** also on the cover. It is set in the edit, never asked for in the prompt. Also switch on the channel's AI setting, or write "Made with AI." ([where](social-publishing.md#ai-made-images-and-video)).

- The presenter shows and explains. They are **never a customer**, a member of the team or an expert.
- They never say "I bought", "I use it" or "it changed my life", in any words, and never give a result the brand record does not hold.
- **BytePlus refuses reference pictures with a real-looking face.** It accepts one of its own ready-made characters (`asset://<ID>`), or a still made from text with Seedream 5.0 (`BYTE_PLUS_ARK_GENERATE_IMAGE`) in the same account, unchanged, for 30 days. Whether fal.ai and OpenRouter refuse such faces is not confirmed: test one cheap draft first.

## Money
1. **Get a price before each paid call,** and write it in the ledger.
2. **The limits come from the play** and the owner's budget; the lower one wins. Add the price to what the video and the month have cost. Over 90 % of a limit: don't make the call, and say so on the card.
3. **Cheap draft first:** the lowest resolution, the real length. Check it, then finish that draft by its ID. A new job at a higher resolution makes a different video.
4. **A retake only for a hard fault:** wrong product, broken hand or face, wrong words, wrong voice. "Could be nicer" is not one.
5. **Record each paid call right after it,** also a failed one that was charged: `hermes --run-module hermes_cli.oma_campaigns spend-record <tool> <cost in dollars> --key <take name and try> --note "<video, shot>"`. For credits without a dollar price, record 0 and write the credits in the note. A role without `terminal` writes the cost on the card, and the role with `terminal` records it.
6. **Own credits before the Composio wallet,** unless the owner prefers otherwise.
7. **Credits of one service never pay for another.** Kling credits do nothing on fal.ai or Higgsfield.

| Connection | How to get the price |
|---|---|
| `higgsfield-mcp` | `get_cost: true`, in credits |
| `kling` | Its guides describe no price before the job. Tell the owner so, and ask for a credit limit for one short test. Its `creditsConsumed` per second is your next quote. |
| `fal-ai` with a key | `FAL_AI_GET_PRICING`, times the seconds |
| `fal-ai` Instant | From $0.04 a second or $0.19 a clip, **$2 at most for one job**. The price of each model is not listed: count $2 until a charge is known. |
| `byte-plus-ark`, `openrouter` | The table below, or the model's token price |

Dollars for one second of 9:16 video, without a video as reference:

| Model | 480p | 720p | 1080p |
|---|---|---|---|
| Seedance 2.5 on BytePlus or OpenRouter | 0.10 | 0.23 | 0.57 |
| Seedance 2.5 on fal, own key | 0.22 | 0.47 | 1.16 |
| Kling 4.5 Preview on fal, own key | 0.07 | - | 0.25 |
| Kling 4.0 on fal, own key | - | 0.16 | 0.24 |

Finishing a fal draft costs the full 1080p price on top of the draft. Higgsfield quoted 3, 7 and 16 credits a second for Seedance 2.5 on 15 December 2026. Prices change: this table is for planning, the tool's own price decides.

## Checking a take
`vision_analyze` opens pictures, not videos. Use `video_analyze` when you have it. Otherwise the role with `terminal` downloads the take and makes a picture sheet with the `clips` command of `physical-product-video` ([clips](video-types.md#clips)), and you look at the sheet beside the real photos.

| Look at | It fails when |
|---|---|
| Hands | Not five fingers, a grip that could not hold it, something passes through something |
| Face | It changes, the eyes or teeth are wrong, or it looks like a known person |
| Letters and logos | Any that nobody asked for, or the brand's own is wrong |
| Product | Shape, parts, colour, label or size differ from the photos in any used frame |
| Words | A transcript does not match the line word for word, brand name included |
| Honesty | Somebody seems to be a customer, or a result is shown |

- **Nobody on the team can hear.** Without a transcript, don't use the voice: put the words on screen. How to get one: [clip-make, step 2](../../../functions/clip-make/SKILL.md).
- Use the good seconds of a bad take before you pay for another. Write the verdict and those seconds in the ledger.

## When it does not work
| What happens | Do this |
|---|---|
| **No connection** | Make the video from the brand's own clips and photos. Tell the owner once where to connect a tool: Campaign → Tools. |
| **Out of credits** | Stop. Use another connected tool only when its price fits the limits. Otherwise finish from what is there, and tell the owner once which service is empty. Never buy credits or change a plan. |
| **Refused prompt** | Read the reason. When a harmless word was misread, say it more plainly and try once. Otherwise, or when it is refused again, use the real photo. Never try to get round a safety check. |
| **Refused reference** | Check that the link still opens without a sign-in. For a face, see [A presenter](#a-presenter). |
| **Slow job** | Wait, and ask for the status of the same ID. After 30 minutes leave the ID on the card and look again later. |
| **No answer, or no job ID** | It may be running and paid for. Write it in the ledger and look at the balance or the service's job list. Still unclear: count it as paid and use the real photo. |
| **Two failed tries of one shot** | Stop. Use the real photo or clip, or change the beat. |

**Never start a second paid job for the same take** while the first may still be running, in this tool or another.

## Sources
- **Composio tools:** [fal_ai](https://docs.composio.dev/toolkits/fal_ai.md), [higgsfield_mcp](https://docs.composio.dev/toolkits/higgsfield_mcp.md), [byte_plus_ark](https://docs.composio.dev/toolkits/byte_plus_ark.md), [openrouter](https://docs.composio.dev/toolkits/openrouter.md), [Instant](https://docs.composio.dev/docs/instant-tools.md)
- **fal.ai:** [Seedance 2.5](https://fal.ai/models/bytedance/seedance-2.5/reference-to-video/llms.txt), [Kling 4.5 Preview](https://fal.ai/models/kling/v4.5-preview/reference-to-video/llms.txt), [Kling 4.0](https://fal.ai/models/kling/v4/reference-to-video/llms.txt), [Kling 3 Pro](https://fal.ai/models/fal-ai/kling-video/v3/pro/image-to-video/llms.txt)
- **BytePlus:** [create a task](https://docs.byteplus.com/en/docs/ModelArk/1520757), [get a task](https://docs.byteplus.com/en/docs/ModelArk/1521309), [prices](https://ai.byteplus.com/ark/region:ap-southeast-1/docs/model-pricing), [faces](https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seedance-portrait-asset-guide), [activation](https://ai.byteplus.com/ark/region:ap-southeast-1/docs/seedance-model-activation-usage-and-refund)
- **Kling:** [guide](https://kling.ai/app/mcp/guide) (its text needs a browser and was not read), [tools](https://github.com/klingai-developer/claude-plugin/blob/HEAD/skills/kling-ai/references/mcp-contract.md), [models](https://github.com/klingai-developer/claude-plugin/blob/HEAD/skills/kling-ai-generate-video/references/model-routing.md)
- **Higgsfield:** [plans](https://higgsfield.ai/pricing.md), [models](https://github.com/higgsfield-ai/skills/blob/HEAD/higgsfield-generate/references/model-catalog.md), [our quotes](../../../functions/screen-tutorial/references/host-tier.md)
- **OpenRouter:** [video guide](https://openrouter.ai/docs/guides/overview/multimodal/video-generation.md), [video API](https://openrouter.ai/docs/api_reference/videos.md), [model list with prices](https://openrouter.ai/api/v1/videos/models)
