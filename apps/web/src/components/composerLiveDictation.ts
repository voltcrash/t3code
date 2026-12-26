import { Extension, type Editor } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  flatToPm,
  markdownToFlat,
  serializeEditorDoc,
} from "@t3tools/client-runtime/composer-editor/rich-text-doc";

import type { VoiceInputSession } from "~/speech/voiceInputSession";

type LiveDictation = { readonly decorations: (doc: ProseMirrorNode) => DecorationSet };

/**
 * Draws a recording's live text where its transcript will land. The text is a decoration, never
 * part of the document, so the draft, its undo history, copying and sending do not see it.
 */
export const ComposerLiveDictationExtension = Extension.create<
  Record<string, never>,
  { live: LiveDictation | null }
>({
  name: "composer-live-dictation",
  addStorage() {
    return { live: null };
  },
  addProseMirrorPlugins() {
    const { storage } = this;
    return [new Plugin({ props: { decorations: ({ doc }) => storage.live?.decorations(doc) } })];
  },
});

// Typed text goes before the live text, as it goes before the transcript.
const WIDGET_SPEC = { side: 1 };

/** Shows `session`'s live text in `editor` until the returned function is called. */
export function showLiveDictation(editor: Editor, session: VoiceInputSession): () => void {
  const storage = editor.storage as unknown as Record<string, { live: LiveDictation | null }>;
  const slot = storage[ComposerLiveDictationExtension.name]!;
  const { dom } = editor.view;
  const element = dom.ownerDocument.createElement("span");
  element.dataset.liveDictation = "";
  element.setAttribute("aria-hidden", "true");
  element.className = "select-none text-muted-foreground";
  const settled = dom.ownerDocument.createTextNode("");
  const tentative = dom.ownerDocument.createElement("span");
  tentative.className = "opacity-70";
  element.append(settled, tentative);

  let preview = session.getActivity().preview;
  let placed: { doc: ProseMirrorNode; decorations: DecorationSet } | null = null;

  // New words are written into the one widget in place, so the editor itself only updates when the
  // widget appears, moves with an edit, or goes away.
  const write = (doc: ProseMirrorNode): { from: number; to: number } | null => {
    if (!preview) return null;
    const map = serializeEditorDoc(doc);
    const located = session.locateTranscript(map.value, preview.committed + preview.tentative);
    if (!located) return null;
    const { start, end } = located;
    // Selected text stays, struck through, until the transcript replaces it.
    const insertion = start === end ? located.insertion : ` ${located.insertion}`;
    const settledLength =
      insertion.length - insertion.trimStart().length + preview.committed.trimStart().length;
    settled.data = insertion.slice(0, settledLength);
    tentative.textContent = insertion.slice(settledLength);
    const position = (offset: number) => flatToPm(map, markdownToFlat(map, offset));
    return { from: position(start), to: position(end) };
  };

  slot.live = {
    decorations: (doc) => {
      if (placed?.doc !== doc) {
        const range = write(doc);
        if (!range) return DecorationSet.empty;
        placed = {
          doc,
          decorations: DecorationSet.create(doc, [
            Decoration.inline(range.from, range.to, { class: "line-through opacity-60" }),
            Decoration.widget(range.to, element, WIDGET_SPEC),
          ]),
        };
      }
      return placed.decorations;
    },
  };

  const redraw = () => {
    if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr);
  };
  const update = () => {
    const next = session.getActivity().preview;
    if (!next || next === preview) return;
    preview = next;
    if (editor.isDestroyed) return;
    const box = dom.getBoundingClientRect();
    // Follow the words down a full composer unless the person scrolled away from them.
    const follows = !placed || element.getBoundingClientRect().bottom <= box.bottom + 1;
    // The model can take back all of its tentative words, leaving nothing to show.
    if (placed?.doc !== editor.state.doc || !write(placed.doc)) {
      placed = null;
      redraw();
    }
    if (follows) {
      const overflow = element.getBoundingClientRect().bottom - box.bottom;
      if (overflow > 0) dom.scrollTop += overflow;
    }
  };

  if (preview) redraw();
  const unsubscribe = session.subscribeActivity(update);
  return () => {
    unsubscribe();
    slot.live = null;
    if (placed) redraw();
  };
}
