/** Verifies the edit page's pictures and videos: what each platform takes, each change, and the list the agent saves. */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { LooseMedia, MediaTools, MediaTray, type MediaChanges } from "../components/publications/media-tools";
import { mediaPlaces } from "../components/publications/native-preview";
import { SubmissionCanvas } from "../components/publications/submission-canvas";
import {
  addMedia, coverOf, linkedFile, mediaRoom, mediaRule, mediaRules, mediaToSave, moveMedia, ownMedia, removeMedia, replaceMedia, ruleLine, sameMedia, setCover, type PostFile, type PostMedia,
} from "../lib/publications/post-media";
import type { CampaignPublication } from "../lib/server/publications/agent-publications";

const had = (assetId: string, kind: PostMedia["kind"] = "image", extra: Partial<PostMedia> = {}): PostMedia => ({ assetId, kind, url: `/f/${assetId}`, alt: "", ...extra });
const file = (name: string, kind: PostFile["kind"] = "image"): PostFile => ({ name, version: 1, file: `${name}.${kind === "image" ? "png" : kind === "video" ? "mp4" : "pdf"}`, kind, title: name, url: `/n/${name}` });
const saved = (name: string, ext = "png", extra = {}) => ({ preview: { name, version: 1, file: `${name}.${ext}` }, ...extra });
const ids = (media: PostMedia[]) => media.map(({ assetId }) => assetId);

test("offers no kind and no number of items that the agent's own platform rules refuse", () => {
  const rules = JSON.parse(readFileSync(new URL("../../oma-agent/hermes_cli/oma_campaigns/schemas/platform-rules.json", import.meta.url), "utf8")).platforms;
  let compared = 0;
  for (const [platform, rule] of Object.entries(mediaRules)) {
    const post = rules[platform]?.post;
    if (!post) continue;
    compared += 1;
    assert.deepEqual([...rule.kinds].sort(), [...post.media_kinds].sort(), platform);
    // The agent keeps at most 20 items in any post.
    assert.equal(rule.max, Math.min(post.max_media, 20), platform);
    assert.equal(Boolean(rule.cover), Boolean(post.cover), `${platform} cover`);
    if (post.single_video || post.single_document) assert.ok(rule.alone, `${platform}: a video goes alone`);
  }
  assert.equal(compared, Object.keys(rules).length, "every platform the agent has rules for is here");
});

test("a post, and an answer that has a picture, can change them; a listing, a profile and an email can't", () => {
  const item = (kind: CampaignPublication["kind"], platform: string, media: PostMedia[] = []) => mediaRule({ kind, platform, content: { text: "", media } });
  assert.equal(item("post", "x")?.max, 4);
  assert.equal(item("reply", "x"), undefined);
  assert.equal(item("reply", "x", [had("a")])?.max, 1);
  for (const [kind, platform] of [["directory-listing", "toolhub.com"], ["product-launch", "product-hunt"], ["profile-update", "x"], ["post", "listmonk"]] as const) {
    assert.equal(item(kind, platform, [had("a")]), undefined, `${kind} on ${platform}`);
  }
});

test("a video goes alone where the platform takes it alone, and a full post takes no more", () => {
  const [x, instagram, youtube] = [mediaRules.x, mediaRules.instagram, mediaRules.youtube];
  assert.deepEqual(mediaRoom(x, []), ["image", "video"]);
  assert.deepEqual(mediaRoom(x, [had("a")]), ["image"]);
  assert.deepEqual(mediaRoom(x, [had("v", "video")]), []);
  assert.deepEqual(mediaRoom(x, [had("v", "video")], "v"), ["image", "video"], "in its place, anything the post takes");
  assert.deepEqual(mediaRoom(x, ["a", "b", "c", "d"].map((id) => had(id))), []);
  assert.deepEqual(mediaRoom(instagram, [had("v", "video")]), ["image", "video"], "a carousel mixes them");
  assert.deepEqual(mediaRoom(youtube, [had("v", "video"), had("c", "image", { role: "cover" })]), []);
  assert.deepEqual(mediaRoom(undefined, []), []);
  assert.equal(ruleLine("x", x), "X takes up to 4 pictures, or one video.");
  assert.equal(ruleLine("instagram", instagram), "Instagram takes up to 10 pictures and videos.");
  assert.equal(ruleLine("youtube", youtube), "YouTube takes one video.");
  assert.equal(ruleLine("linkedin", mediaRules.linkedin), "LinkedIn takes up to 20 pictures, or one video, or one PDF.");
});

test("each change keeps the rest of the post, and what is saved names kept items by ID and new files by their place", () => {
  const two = [had("a"), had("b")];
  assert.deepEqual(mediaToSave(addMedia(two, file("c"))), [{ asset_id: "a" }, { asset_id: "b" }, saved("c")]);
  assert.deepEqual(mediaToSave(replaceMedia(two, "a", file("c"))), [saved("c"), { asset_id: "b" }]);
  assert.deepEqual(ids(moveMedia(two, "b", -1)), ["b", "a"]);
  assert.equal(moveMedia(two, "a", -1), two, "the first can't go earlier");
  const four = [..."abcd"].map((id) => had(id));
  assert.deepEqual(ids(moveMedia(four, "d", -3)), ["d", "a", "b", "c"], "dragged past the others, which keep their order");
  assert.deepEqual(ids(moveMedia(four, "a", 2)), ["b", "c", "a", "d"]);
  assert.deepEqual(mediaToSave(removeMedia(removeMedia(two, "a"), "b")), []);
  assert.ok(sameMedia(moveMedia(moveMedia(two, "a", 1), "a", -1), two), "moved there and back is no change");
});

test("a video's cover and a document's pages go with it, and stay out of what is changed", () => {
  const film = [had("v", "video"), had("c", "image", { role: "cover" })];
  assert.deepEqual(ids(ownMedia(film)), ["v"]);
  assert.equal(coverOf(replaceMedia(film, "v", file("cut", "video"))), undefined, "another video needs a cover of its own");
  assert.deepEqual(mediaToSave(setCover(film, file("still"))), [{ asset_id: "v" }, saved("still", "png", { role: "cover" })]);
  assert.deepEqual(mediaToSave(setCover(film)), [{ asset_id: "v" }]);
  const deck = [had("d", "document"), had("p1", "image", { role: "page" }), had("p2", "image", { role: "page" })];
  assert.deepEqual(mediaToSave(deck), [{ asset_id: "d" }], "the agent keeps the pages with their document");
  assert.deepEqual(mediaToSave(replaceMedia(deck, "d", file("photo"))), [saved("photo")]);
  assert.equal(replaceMedia(deck, "d", file("Deck", "document"))[0].title, "Deck");
});

test("an article's thumbnail is its own picture, and one put in its place stays the thumbnail", () => {
  const article = [had("t", "image", { role: "cover" }), had("step")];
  assert.deepEqual(ids(ownMedia(article)), ["t", "step"]);
  assert.deepEqual(mediaRoom(mediaRules.ghost, [article[0]]), [], "it is the one an article takes");
  assert.deepEqual(mediaToSave(replaceMedia(article, "t", file("new"))), [saved("new", "png", { role: "cover" }), { asset_id: "step" }]);
  assert.deepEqual(mediaToSave(replaceMedia(article, "step", file("new"))), [{ asset_id: "t" }, saved("new")], "nothing is kept twice");
  assert.deepEqual(mediaToSave(removeMedia(article, "t")), [{ asset_id: "step" }]);
});

test("TikTok takes a link to a file on the brand's own site, and nothing that isn't a full link", () => {
  assert.ok(mediaRules.tiktok.link);
  const link = linkedFile(" https://brand.example/media/cut.mp4?v=2 ", ["image", "video"])!;
  assert.deepEqual(link, { kind: "video", url: "https://brand.example/media/cut.mp4?v=2" });
  assert.deepEqual(mediaToSave(replaceMedia([had("v", "video")], "v", link)), [{ url: link.url, kind: "video" }]);
  assert.equal(linkedFile("https://brand.example/photo.JPG", ["image", "video"])?.kind, "image");
  for (const typed of ["", "brand.example/cut.mp4", "http://brand.example/cut.mp4", "https://brand.example/"]) assert.equal(linkedFile(typed, ["video"]), undefined, typed);
});

test("the owner's own video in the launch film's place is the post's video like any other, and can be changed again", () => {
  const own = [had("cut", "video", { role: "film" })];
  assert.deepEqual(ids(ownMedia(own)), ["cut"]);
  assert.deepEqual(mediaRoom(mediaRules.youtube, own, "cut"), ["video"]);
  assert.deepEqual(mediaToSave(setCover(own, file("still"))), [{ asset_id: "cut" }, saved("still", "png", { role: "cover" })]);
  assert.deepEqual(mediaToSave(replaceMedia(own, "cut", file("newer", "video"))), [saved("newer", "mp4")], "oma-agent marks the new one itself");
});

const changes: MediaChanges = { replace() {}, remove() {}, move() {}, ask() {} };
const tools = (item: PostMedia, own: PostMedia[]) => renderToStaticMarkup(createElement(MediaTools, { item, own, changes }));
const tray = (slides: PostMedia[], extra: Partial<Parameters<typeof MediaTray>[0]> = {}) =>
  renderToStaticMarkup(createElement(MediaTray, { slides, own: slides, slide: 0, pick() {}, changes, ...extra }));

test("a picture or video carries its own buttons: replace it, hand it to OMA, move it among the others, take it out", () => {
  const alone = tools(had("v", "video"), [had("v", "video")]);
  for (const label of ["Replace the video", "Edit with OMA: the video", "Remove the video"]) assert.match(alone, new RegExp(`<button type="button"[^>]*aria-label="${label}"`));
  assert.doesNotMatch(alone, /Move/, "alone, it has nowhere to move");
  const last = tools(had("b"), [had("a"), had("b")]);
  assert.match(last, /aria-label="Change picture 2"[^]*?aria-label="Move picture 2 earlier" title="Move earlier">[^]*?aria-label="Move picture 2 later" title="Move later" disabled=""/);
});

test("the row beside the pictures picks, orders, takes out and adds; a sent post's only picks", () => {
  const html = tray([had("a"), had("b")], { slide: 1, add: { label: "Add a picture", open() {} } });
  assert.match(html, /aria-label="Slide 2" aria-current="true"/);
  assert.equal(html.match(/draggable="true"/g)?.length, 2, "each is dragged to its place");
  assert.match(html, /aria-label="Remove slide 1"[^]*aria-label="Remove slide 2"[^]*aria-label="Add a picture"/);
  const sent = tray([had("a"), had("b")], { changes: undefined });
  assert.match(sent, /aria-label="Slide 2"/);
  assert.doesNotMatch(sent, /Remove|draggable="true"|Drag|Add /);
  // A document's pages are looked at one by one, and only the document itself is changed.
  assert.doesNotMatch(tray([had("p1", "image", { role: "page" }), had("p2", "image", { role: "page" })], { own: [had("d", "document")] }), /Remove|draggable="true"/);
});

test("a video's cover is a tile of its own, to pick, change and take out", () => {
  const film = [had("v", "video")];
  const covered = tray(film, { cover: { picture: had("c", "image", { role: "cover" }), change() {}, remove() {} } });
  assert.match(covered, /aria-label="Change cover"[^]*?aria-label="Remove cover"/);
  assert.doesNotMatch(covered, /aria-label="Slide/, "one video needs no slides to pick from");
  const bare = tray(film, { cover: { change() {}, remove() {} } });
  assert.match(bare, /aria-label="Add a cover"/);
  assert.doesNotMatch(bare, /Remove cover/);
});

test("every item of a post has its buttons somewhere: on the look that draws it, or in the list under the post", () => {
  const drawn = (platform: string, media: PostMedia[], extra: object = {}) => {
    const { drawn, empty } = mediaPlaces({ platform, kind: "post", target: null, answers: null, content: { text: "Words.", title: "", media }, ...extra } as unknown as CampaignPublication);
    return [ids(drawn), empty];
  };
  const two = [had("a"), had("b")];
  for (const platform of ["x", "linkedin", "facebook", "instagram", "reddit", "discord", "tiktok", "pinterest", "threads"]) assert.deepEqual(drawn(platform, two), [["a", "b"], false], platform);
  assert.deepEqual(drawn("wordpress", two), [["a"], false], "an article opens with one");
  assert.deepEqual(drawn("wordpress", [had("a")], { content: { text: "![Step](a)", title: "", media: [had("a")] } }), [[], true], "one the text places itself isn't the cover");
  assert.deepEqual(drawn("google-business-profile", two), [[], false]);
  assert.deepEqual(drawn("linkedin", [had("d", "document"), had("p", "image", { role: "page" })]), [["d", "p"], false]);
  assert.deepEqual(drawn("discord", [had("d", "document")]), [[], false], "a chat's file has no preview");
  // Where a post can't go out without a picture, or an article opens with one, its empty place takes the first.
  for (const [platform, place] of [["instagram", true], ["youtube", true], ["tiktok", true], ["pinterest", true], ["wordpress", true], ["x", false], ["linkedin", false]] as const) {
    assert.deepEqual(drawn(platform, []), [[], place], platform);
  }
  const html = renderToStaticMarkup(createElement(LooseMedia, { items: [had("d", "document", { title: "Price list" })], own: [had("d", "document")], changes }));
  assert.match(html, /<strong>Price list<\/strong>[^]*aria-label="Replace the document"[^]*aria-label="Remove the document"/);
});

test("a launch's logo, gallery and video link can be changed on its page", () => {
  const text = JSON.stringify({ tagline: "See their ads", thumbnail_url: "https://a.example/logo.png", gallery_urls: ["https://a.example/1.png", "https://a.example/2.png"] });
  const item = { platform: "product-hunt", kind: "product-launch", content: { title: "Adlume", text, media: [] }, target: null, answers: null,
    account: { id: "", displayName: "", handle: "", avatar: "" } } as unknown as CampaignPublication;
  const html = renderToStaticMarkup(createElement(SubmissionCanvas, { item, title: "Adlume", text, onChange() {}, pickLink() {} }));
  assert.match(html, /aria-label="Replace thumbnail"/);
  assert.doesNotMatch(html, /aria-label="Remove thumbnail"/, "Product Hunt needs one");
  assert.match(html, /aria-label="Replace gallery picture 2"[^]*?aria-label="Remove gallery picture 2"[^]*?aria-label="Add a gallery picture"/);
  assert.match(html, /<span>Video<\/span>[^]*?Add the video’s link/);
});
