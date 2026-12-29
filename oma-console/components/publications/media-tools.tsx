/**
 * What changes a post's pictures and videos on its edit page, each where the picture is. Over a picture: buttons that
 * replace it, hand it to OMA, move it or take it out. Beside the pictures: a row of them all, to pick one, drag it to its
 * place, take it out or add one more, with a video's cover as a tile of its own. An item the platform's preview has no
 * place for is listed under the post with the same buttons.
 */

"use client";

import { useState, type DragEvent, type MouseEvent } from "react";
import { ArrowLeft, ArrowRight, FileText, ImagePlus, Play, Plus, RefreshCw, Sparkles, Trash2, X } from "lucide-react";

import { mediaNoun, type MediaKind, type PostMedia } from "@/lib/publications/post-media";

/** One file, small and still: a picture, a video's first moment, or a page for a document. */
export function MediaThumb({ kind, url, alt = "" }: { kind: MediaKind; url: string; alt?: string }) {
  if (kind === "document" || !url) return <FileText size={24} strokeWidth={1.5} aria-hidden="true" />;
  // eslint-disable-next-line @next/next/no-img-element
  if (kind === "image") return <img src={url} alt={alt} loading="lazy" referrerPolicy="no-referrer" draggable={false} />;
  return <><video src={`${url}#t=0.5`} muted playsInline preload="metadata" aria-label={alt || "Video"} />
    <i className="de-play" aria-hidden="true"><Play size={12} fill="currentColor" /></i></>;
}

export type MediaChanges = {
  replace: (item: PostMedia) => void;
  remove: (item: PostMedia) => void;
  /** So many places earlier (`by` below 0) or later. */
  move: (item: PostMedia, by: number) => void;
  /** Hands it to OMA in the chat beside the page. */
  ask?: (item: PostMedia) => void;
};

const placeOf = (list: PostMedia[], item: PostMedia) => list.findIndex(({ assetId }) => assetId === item.assetId);

/** The buttons on one item. `own` is the post's items in order: among several, it can move. `small` shows their icons alone. */
export function MediaTools({ item, own, changes, small }: { item: PostMedia; own: PostMedia[]; changes: MediaChanges; small?: boolean }) {
  const place = placeOf(own, item);
  const several = own.length > 1;
  const name = several ? `${mediaNoun(item.kind)} ${place + 1}` : `the ${mediaNoun(item.kind)}`;
  // Moving a picture of a grid moves its buttons too, which would drop the keyboard's place on them.
  const move = (by: number) => (event: MouseEvent<HTMLButtonElement>) => {
    const button = event.currentTarget;
    changes.move(item, by);
    requestAnimationFrame(() => button.focus());
  };
  return <div className="de-tools" role="group" aria-label={`Change ${name}`} data-small={small || undefined}>
    <button type="button" className="de-tool-replace" aria-label={`Replace ${name}`} title={`Replace ${name}`} onClick={() => changes.replace(item)}>
      <RefreshCw size={14} strokeWidth={2} aria-hidden="true" /><span>Replace</span></button>
    {changes.ask && <button type="button" aria-label={`Edit with OMA: ${name}`} title="Edit with OMA" onClick={() => changes.ask?.(item)}>
      <Sparkles size={14} strokeWidth={2} aria-hidden="true" /><span>Edit with OMA</span></button>}
    {several && <>
      <button type="button" data-icon="" aria-label={`Move ${name} earlier`} title="Move earlier" disabled={place === 0} onClick={move(-1)}>
        <ArrowLeft size={15} strokeWidth={2} aria-hidden="true" /></button>
      <button type="button" data-icon="" aria-label={`Move ${name} later`} title="Move later" disabled={place === own.length - 1} onClick={move(1)}>
        <ArrowRight size={15} strokeWidth={2} aria-hidden="true" /></button>
    </>}
    <button type="button" className="de-tool-remove" data-icon="" aria-label={`Remove ${name}`} title={`Remove ${name}`} onClick={() => changes.remove(item)}>
      <Trash2 size={15} strokeWidth={2} aria-hidden="true" /></button>
  </div>;
}

/** The post's pictures and videos in their order, one tile each. */
export function MediaTray({ slides, own, slide, pick, changes, add, cover }: {
  /** What the post shows one by one: its own pictures and videos, or its document's pages. */
  slides: PostMedia[];
  own: PostMedia[];
  slide: number; pick: (index: number) => void;
  /** Without these the tiles only pick: the post can't be changed any more. */
  changes?: MediaChanges;
  /** Adds one more, of the kinds there is room for. */
  add?: { label: string; open: () => void };
  /** The picture the post's one video shows before it plays, where the platform takes one. */
  cover?: { picture?: PostMedia; change: () => void; remove: () => void };
}) {
  // A picture that arrives grows into its place; the ones already there stay still.
  const [known] = useState(() => new Set(slides.map(({ assetId }) => assetId)));
  // While a tile is dragged, the row shows the order it would leave; only letting go changes the post.
  const [drag, setDrag] = useState<{ item: PostMedia; to: number }>();
  const from = drag ? placeOf(slides, drag.item) : -1;
  const order = slides.filter((_, index) => index !== from);
  if (drag && from >= 0) order.splice(drag.to, 0, slides[from]);
  // The pages of a document aren't changed one by one: the document is.
  const free = changes && slides.every((item) => placeOf(own, item) >= 0) ? changes : undefined;
  const dragging = (item: PostMedia, index: number) => free && {
    draggable: true,
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", "");
      // The browser takes its picture of the tile before the row changes under it.
      requestAnimationFrame(() => setDrag({ item, to: index }));
    },
    onDragOver: (event: DragEvent) => {
      if (!drag) return;
      event.preventDefault();
      if (index !== drag.to) setDrag({ ...drag, to: index });
    },
    onDrop: (event: DragEvent) => {
      if (!drag) return;
      event.preventDefault();
      const by = placeOf(own, slides[drag.to]) - placeOf(own, drag.item);
      if (by) free.move(drag.item, by);
      setDrag(undefined);
    },
    onDragEnd: () => setDrag(undefined),
  };
  return <ul className="de-tray" aria-label={slides.length > 1 ? "Slides" : "Pictures"}>
    {slides.length > 1 && order.map((item, index) => <li key={item.assetId} className="de-tile" data-new={known.has(item.assetId) ? undefined : ""}
      data-dragged={drag?.item.assetId === item.assetId || undefined} {...dragging(item, index)}>
      <button type="button" className="de-thumb" aria-label={`Slide ${index + 1}`} aria-current={!drag && slide === index ? "true" : undefined}
        title={free && "Drag to change the order"} onClick={() => pick(index)}><MediaThumb {...item} /></button>
      <span className="de-num" aria-hidden="true">{index + 1}</span>
      {free && <button type="button" className="de-tile-x" aria-label={`Remove slide ${index + 1}`} title="Remove" onClick={() => free.remove(item)}>
        <X size={12} strokeWidth={2.6} aria-hidden="true" /></button>}
    </li>)}
    {cover && <li className="de-tile">
      {cover.picture ? <>
        <button type="button" className="de-thumb" aria-label="Change cover" title="Change the cover, shown before the video plays" onClick={cover.change}>
          <MediaThumb {...cover.picture} /></button>
        <span className="de-num" aria-hidden="true">Cover</span>
        <button type="button" className="de-tile-x" aria-label="Remove cover" title="Remove cover" onClick={cover.remove}><X size={12} strokeWidth={2.6} aria-hidden="true" /></button>
      </> : <button type="button" className="de-thumb de-tile-add" aria-label="Add a cover" title="Add a cover, shown before the video plays" onClick={cover.change}>
        <ImagePlus size={16} strokeWidth={1.8} aria-hidden="true" /><span>Cover</span></button>}
    </li>}
    {add && <li className="de-tile"><button type="button" className="de-thumb de-tile-add" aria-label={add.label} title={add.label}
      onClick={add.open}><Plus size={16} strokeWidth={2} aria-hidden="true" /><span>Add</span></button></li>}
  </ul>;
}

/** The items the platform's preview has no place for, such as a file in a chat message or the picture in a reply. */
export function LooseMedia({ items, own, changes }: { items: PostMedia[]; own: PostMedia[]; changes?: MediaChanges }) {
  return <ul className="de-loose" aria-label="Attached to the post">{items.map((item) => {
    const noun = mediaNoun(item.kind);
    return <li key={item.assetId + item.url}>
      <span className="de-thumb"><MediaThumb {...item} /></span>
      <strong>{item.title || item.alt || noun.replace(/^./, (letter) => letter.toUpperCase())}</strong>
      {changes && <MediaTools item={item} own={own} changes={changes} />}
    </li>;
  })}</ul>;
}
