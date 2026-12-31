import type { ComposerImageAnnotation } from "../lib/image-annotations";
import type { ComposerAttachment, DiffCommentItem, QuotedReplyState } from "../lib/types";
import type { StoreSetState } from "./types";

export interface SavedComposerPending {
  text?: string;
  quote: QuotedReplyState | null;
  snippets: QuotedReplyState[];
  diffComments: DiffCommentItem[];
  attachments: ComposerAttachment[];
  annotations: ComposerImageAnnotation[];
}

export function resetComposerPendingState(
  setState: StoreSetState,
  clearComposerAttachments: (revokeUrls?: boolean) => void,
  clearImageAnnotations: (revokeUrls?: boolean) => void,
  revokeUrls = true,
): void {
  setState("composerDraft", "");
  setState("quotedReply", null);
  setState("quotedSnippets", []);
  setState("diffComments", []);
  clearComposerAttachments(revokeUrls);
  clearImageAnnotations(revokeUrls);
}

export function restoreComposerPendingState(
  setState: StoreSetState,
  saved: SavedComposerPending,
): void {
  if (saved.text !== undefined) {
    setState("composerDraft", saved.text);
  }
  if (saved.quote) {
    setState("quotedReply", saved.quote);
  }
  if (saved.snippets.length > 0) {
    setState("quotedSnippets", saved.snippets);
  }
  if (saved.diffComments.length > 0) {
    setState("diffComments", saved.diffComments);
  }
  if (saved.attachments.length > 0) {
    setState("composerAttachments", saved.attachments);
  }
  if (saved.annotations.length > 0) {
    setState("composerAnnotations", saved.annotations);
  }
}
