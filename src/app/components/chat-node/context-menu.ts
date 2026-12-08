/**
 * context-menu.ts
 *
 * Pure builder for the chat-node right-click (context) menu. The component
 * supplies the node, its current state (busy / loading / which actions are
 * available) and the action callbacks; a plain module function assembles the
 * grouped `CtxMenuItem` rows — the big role/state switch that used to live
 * inline in `ChatNodeComponent`.
 *
 * Kept as module functions (like the shared `dom-metrics.ts`) so the menu
 * logic is testable without mounting the component.
 */
import type { ChatNode } from '../../models/chat';
import { isChatLoreNode } from '../../core/chat/chat-lore.service';

/** A single command shown in the node right-click (context) menu. */
export interface CtxMenuItem {
  /** Translated display text. */
  label: string;
  /** Invoked when the item is chosen (the menu closes first). */
  action: () => void;
  /** Destructive styling (remove / delete). */
  danger?: boolean;
  /** Shown greyed-out and not clickable. */
  disabled?: boolean;
  /** Separator row, not an action. */
  divider?: boolean;
}

/** Everything `buildCtxMenuItems` needs from the component — data + callbacks. */
export interface CtxMenuContext {
  /** The node the menu was opened on. */
  node: ChatNode;
  /**
   * True while a generation/operation runs on the node (disables most
   * actions). The READING commands (next read position / marks + notices) are
   * deliberately exempt: they only write chat meta and never touch the text
   * being streamed, so the user can annotate the story while a chapter is
   * still being written.
   */
  busy: boolean;
  /** True while the editor itself is busy (Continue / Switch / … disables). */
  loading: boolean;
  /** Only offered on assistant chapters that have text to depict. */
  canIllustrate: boolean;
  /** Empty unsent leaf question with the inline editor closed. */
  showClosedContinue: boolean;
  /** The terminal pending direction node — never gets Prepend. */
  isUnsentQuestion: boolean;
  /** The node has prior versions to show. */
  hasPriorVersions: boolean;
  /** The node has sibling continuations worth comparing. */
  hasComparableSiblings: boolean;
  /** The node is not in an editing state (compare works from read-only). */
  notEditing: boolean;
  /** True when a pending read position already points at this node. */
  hasReadPosition: boolean;
  /** True when a part of the node's text is currently selected. */
  canMarkSelection: boolean;
  /** Translation function (`I18nService.t`). */
  t: (key: string, params?: Record<string, string | number>) => string;
  /** Action callbacks — each closes the menu first (see `runCtxAction`). */
  actions: {
    copy: () => void;
    edit: () => void;
    rewrite: () => void;
    togglePriorVersions: () => void;
    compareVersions: () => void;
    compareSiblings: () => void;
    toggleExclude: () => void;
    heading: () => void;
    regenerate: () => void;
    regenerateInPlace: () => void;
    illustrate: () => void;
    createImage: () => void;
    continueDraft: () => void;
    switchCharacters: () => void;
    chapterDescriptions: () => void;
    storyConcept: () => void;
    prepend: () => void;
    setReadPosition: () => void;
    clearReadPosition: () => void;
    markPosition: () => void;
    markSelection: () => void;
    remove: () => void;
    delete: () => void;
    /** Continue the STORY from an assistant chapter (chapter-scoped composer shortcut). */
    continueChapter: () => void;
    /** Multiple-characters from an assistant chapter (chapter-scoped composer shortcut). */
    switchCharactersChapter: () => void;
    /** Open the elaborate dialog anchored at this assistant chapter. */
    elaborate: () => void;
    /** Open the elaborate dialog in INSERT mode (chapter inserted BEFORE this one). */
    insertChapter: () => void;
    /** Open the post-processing dialog for this assistant chapter. */
    postprocess: () => void;
  };
}

/** Build the menu rows for the given node (role- and state-aware). */
export function buildCtxMenuItems(ctx: CtxMenuContext): CtxMenuItem[] {
  const n = ctx.node;

  // Common: every node can be copied / edited.
  const common: CtxMenuItem[] = [
    { label: ctx.t('node.ctxCopy'), action: () => ctx.actions.copy() },
    { label: ctx.t('node.ctxEdit'), action: () => ctx.actions.edit() }
  ];
  if (n.content?.trim()) {
    common.push({
      label: ctx.t('node.ctxRewriteSelection'),
      action: () => ctx.actions.rewrite()
    });
  }
  if (ctx.hasPriorVersions) {
    common.push({
      label: ctx.t('node.ctxPriorVersions'),
      action: () => ctx.actions.togglePriorVersions()
    });
    common.push({
      label: ctx.t('node.ctxCompareVersions'),
      action: () => ctx.actions.compareVersions(),
      disabled: ctx.busy || !ctx.notEditing
    });
  }
  if (ctx.hasComparableSiblings) {
    common.push({
      label: ctx.t('node.ctxCompareSiblings'),
      action: () => ctx.actions.compareSiblings(),
      disabled: ctx.busy || !ctx.notEditing
    });
  }

  // Role-specific actions — mirror the toolbar buttons' availability.
  const roleItems: CtxMenuItem[] = [];
  if (n.role === 'user' || n.role === 'system' || isChatLoreNode(n)) {
    roleItems.push({
      label: (n.excludeFromContext ? '✓ ' : '') + ctx.t('node.ctxExcludeFromContext'),
      action: () => ctx.actions.toggleExclude(),
      disabled: ctx.busy
    });
  }
  if (n.role === 'assistant') {
    roleItems.push(
      { label: ctx.t('node.ctxHeading'), action: () => ctx.actions.heading(), disabled: ctx.busy },
      { label: ctx.t('node.ctxRegenerate'), action: () => ctx.actions.regenerate(), disabled: ctx.busy },
      { label: ctx.t('node.ctxRegenerateInPlace'), action: () => ctx.actions.regenerateInPlace(), disabled: ctx.busy },
      { label: ctx.t('node.ctxIllustrate'), action: () => ctx.actions.illustrate(), disabled: ctx.busy || !ctx.canIllustrate },
      { label: ctx.t('node.ctxCreateImage'), action: () => ctx.actions.createImage(), disabled: ctx.busy || !n.content?.trim() },
      // Story-authoring shortcuts, chapter-scoped: continue the story from
      // THIS chapter (Continue / Multiple characters fill a fresh direction
      // leaf right after this chapter), and elaborate THIS chapter.
      { label: ctx.t('node.ctxContinue'), action: () => ctx.actions.continueChapter(), disabled: ctx.busy || !n.content?.trim() },
      { label: ctx.t('node.ctxSwitchCharacters'), action: () => ctx.actions.switchCharactersChapter(), disabled: ctx.busy || !n.content?.trim() },
      { label: ctx.t('node.ctxElaborate'), action: () => ctx.actions.elaborate(), disabled: ctx.busy || !n.content?.trim() },
      { label: ctx.t('node.ctxInsertChapter'), action: () => ctx.actions.insertChapter(), disabled: ctx.busy || !n.content?.trim() },
      { label: ctx.t('node.ctxPostprocess'), action: () => ctx.actions.postprocess(), disabled: ctx.busy || !n.content?.trim() }
    );
  } else if (n.role === 'user') {
    if (ctx.showClosedContinue) {
      roleItems.push({
        label: ctx.t('node.ctxContinue'),
        action: () => ctx.actions.continueDraft(),
        disabled: ctx.loading
      });
      roleItems.push({
        label: ctx.t('node.ctxSwitchCharacters'),
        action: () => ctx.actions.switchCharacters(),
        disabled: ctx.loading
      });
    }
    roleItems.push({
      label: ctx.t('node.ctxChapterDescriptions'),
      action: () => ctx.actions.chapterDescriptions(),
      disabled: ctx.loading
    });
    roleItems.push({
      label: ctx.t('node.ctxStoryConcept'),
      action: () => ctx.actions.storyConcept(),
      disabled: ctx.loading
    });
    if (!ctx.isUnsentQuestion) {
      roleItems.push({
        label: ctx.t('node.ctxPrepend'),
        action: () => ctx.actions.prepend(),
        disabled: ctx.loading
      });
    }
  }

  // Reading: mark where the NEXT paced read (Ctrl+R / Read) should start, and
  // keep PERSISTENT marks (positions / selections + notices) on the text.
  // These are ANNOTATIONS: they never mutate the section or the running
  // stream, so they stay available while a chapter streams (the generating
  // card is "busy" for the whole stream). Only the selection entry additionally
  // needs an actual text selection.
  const readItems: CtxMenuItem[] = [];
  if (n.content?.trim()) {
    readItems.push({
      label: ctx.t('node.ctxSetReadPosition'),
      action: () => ctx.actions.setReadPosition()
    });
    if (ctx.hasReadPosition) {
      readItems.push({
        label: ctx.t('node.ctxClearReadPosition'),
        action: () => ctx.actions.clearReadPosition()
      });
    }
    readItems.push({
      label: ctx.t('node.ctxMarkPosition'),
      action: () => ctx.actions.markPosition()
    });
    readItems.push({
      label: ctx.t('node.ctxMarkSelection'),
      action: () => ctx.actions.markSelection(),
      disabled: !ctx.canMarkSelection
    });
  }

  // Destructive actions, always last.
  const dangerItems: CtxMenuItem[] = [
    { label: ctx.t('node.ctxRemove'), action: () => ctx.actions.remove(), danger: true, disabled: ctx.busy },
    { label: ctx.t('node.ctxDelete'), action: () => ctx.actions.delete(), danger: true, disabled: ctx.busy }
  ];

  const result: CtxMenuItem[] = [];
  const pushGroup = (items: CtxMenuItem[]) => {
    if (!items.length) return;
    if (result.length) {
      result.push({ label: '', action: () => undefined, divider: true });
    }
    result.push(...items);
  };
  pushGroup(common);
  pushGroup(roleItems);
  pushGroup(readItems);
  pushGroup(dangerItems);
  return result;
}