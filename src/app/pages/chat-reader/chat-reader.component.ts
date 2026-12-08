import {
  Component,
  ElementRef,
  HostListener,
  OnDestroy,
  OnInit,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { ChatService } from '../../core/chat/chat.service';
import { MarkdownService } from '../../core/chat/markdown.service';
import { ChatNode } from '../../models/chat';
import { I18nService } from '../../core/i18n/i18n.service';
import { enumerateStoryDocuments, isUsableNode, storyNodeTimestamp } from '../../core/chat/story-paths';
import { isPromptRecordAttachment } from '../../core/llm/llm-message';
import { syncPlanRecord } from '../../core/llm/chapter-plan-sync';
import { SearchReplaceComponent } from '../../components/search-replace/search-replace.component';
import { SearchReplaceService, SearchReplaceSession } from '../../core/search-replace/search-replace.service';
import { highlightMatchesIn } from '../../core/search-replace/search-utils';
import {
  PacedReadService,
  type PacedReadHost,
  type PacedReadResumePoint,
} from '../../core/llm/paced-read.service';
import { readingTimeLabel } from '../../core/llm/reading-time';

export interface ReaderFont {
  id: string;
  label: string;
  stack: string;
  sample: string;
}

@Component({
  selector: 'app-chat-reader',
  standalone: true,
  imports: [CommonModule, FormsModule, SearchReplaceComponent],
  templateUrl: './chat-reader.component.html',
  styleUrl: './chat-reader.component.css',
})
export class ChatReaderComponent implements OnInit, OnDestroy {
  private readonly chatService = inject(ChatService);
  readonly i18n = inject(I18nService);
  private readonly markdown = inject(MarkdownService);
  private readonly router = inject(Router);
  readonly search = inject(SearchReplaceService);
  /** Paced reading of the already-written document (reveal at reading pace). */
  readonly pacedRead = inject(PacedReadService);

  readonly reader = viewChild<ElementRef<HTMLElement>>('reader');

  readonly page = signal(0);
  readonly pageCount = signal(1);
  readonly currentChatId = this.chatService.currentChatId;
  readonly hideQuestions = signal(false);
  readonly docIndex = signal(0);
  private static readonly COLS_KEY = 'chat-reader.columnCount';
  private static readonly FONT_KEY = 'chat-reader.fontId';
  private static readonly SIZE_KEY = 'chat-reader.fontSize';

  readonly columnChoices = [1, 2, 3] as const;
  readonly columnCount = signal<1 | 2 | 3>(this.readStoredColumnCount());
  private pendingInitialNodeId: string | null = null;
  private readonly initialPositionRevision = signal(0);

  readonly fontChoices: readonly ReaderFont[] = [
    {
      id: 'georgia',
      label: 'Georgia',
      stack: 'Georgia, "Times New Roman", Times, serif',
      sample: 'The lamp was still warm.',
    },
    {
      id: 'palatino',
      label: 'Palatino',
      stack: 'Palatino, "Palatino Linotype", "Book Antiqua", "URW Palladio L", serif',
      sample: 'Rain ticked the glass.',
    },
    {
      id: 'garamond',
      label: 'Garamond',
      stack: 'Garamond, "EB Garamond", "Palatino Linotype", "Times New Roman", serif',
      sample: 'She folded the letter twice.',
    },
    {
      id: 'times',
      label: 'Times',
      stack: '"Times New Roman", Times, "Liberation Serif", serif',
      sample: 'Nobody spoke for a while.',
    },
    {
      id: 'system',
      label: 'System UI',
      stack: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
      sample: 'The hallway lights hummed.',
    },
    {
      id: 'helvetica',
      label: 'Helvetica',
      stack: 'Helvetica, "Helvetica Neue", Arial, "Nimbus Sans", sans-serif',
      sample: 'He checked the lock again.',
    },
    {
      id: 'verdana',
      label: 'Verdana',
      stack: 'Verdana, Geneva, Tahoma, sans-serif',
      sample: 'A chair scraped the floor.',
    },
    {
      id: 'trebuchet',
      label: 'Trebuchet',
      stack: '"Trebuchet MS", "Lucida Grande", "Lucida Sans Unicode", sans-serif',
      sample: 'The kettle clicked off.',
    },
    {
      id: 'mono',
      label: 'Typewriter',
      stack: 'ui-monospace, "Cascadia Mono", "Courier New", Courier, monospace',
      sample: 'Draft 3 — scene break.',
    },
  ] as const;

  readonly sizeChoices = [14, 16, 18, 20, 22, 24] as const;
  readonly minFontSize = 12;
  readonly maxFontSize = 28;

  readonly fontId = signal<string>(this.readStoredFontId());
  readonly fontSize = signal<number>(this.readStoredFontSize());
  readonly typeModalOpen = signal(false);

  readonly font = computed(
    () => this.fontChoices.find((f) => f.id === this.fontId()) ?? this.fontChoices[0],
  );

  readonly fontStack = computed(() => this.font().stack);

  private readStoredColumnCount(): 1 | 2 | 3 {
    try {
      const n = Number(localStorage.getItem(ChatReaderComponent.COLS_KEY));
      return n === 1 || n === 2 || n === 3 ? n : 3;
    } catch {
      return 3;
    }
  }

  private readStoredFontId(): string {
    try {
      const id = localStorage.getItem(ChatReaderComponent.FONT_KEY);
      return this.fontChoices.some((f) => f.id === id) ? id! : 'georgia';
    } catch {
      return 'georgia';
    }
  }

  private readStoredFontSize(): number {
    try {
      const n = Number(localStorage.getItem(ChatReaderComponent.SIZE_KEY));
      if (!Number.isFinite(n)) return 16;
      return Math.min(this.maxFontSize, Math.max(this.minFontSize, Math.round(n)));
    } catch {
      return 16;
    }
  }

  setColumnCount(n: 1 | 2 | 3): void {
    if (this.columnCount() === n) return;
    this.columnCount.set(n);
    try {
      localStorage.setItem(ChatReaderComponent.COLS_KEY, String(n));
    } catch {
      /* private mode / blocked storage */
    }
    this.page.set(0);
    queueMicrotask(() => this.layout());
  }

  setFontId(id: string): void {
    if (!this.fontChoices.some((f) => f.id === id)) return;
    if (this.fontId() === id) return;
    this.fontId.set(id);
    try {
      localStorage.setItem(ChatReaderComponent.FONT_KEY, id);
    } catch {
      /* ignore */
    }
    queueMicrotask(() => this.layout());
  }

  setFontSize(n: number): void {
    const next = Math.min(
      this.maxFontSize,
      Math.max(this.minFontSize, Math.round(Number(n) || 16)),
    );
    if (this.fontSize() === next) return;
    this.fontSize.set(next);
    try {
      localStorage.setItem(ChatReaderComponent.SIZE_KEY, String(next));
    } catch {
      /* ignore */
    }
    queueMicrotask(() => this.layout());
  }

  onFontSizeInput(raw: string | number): void {
    this.setFontSize(Number(raw));
  }

  openTypeModal(): void {
    this.typeModalOpen.set(true);
  }

  closeTypeModal(): void {
    this.typeModalOpen.set(false);
    queueMicrotask(() => this.layout());
  }

  /** True when the current click interaction started with a pointer press
   *  on the backdrop itself. A backdrop click only dismisses the modal
   *  when the press also started on the backdrop — otherwise a text-
   *  selection drag that began inside a field and ended on the backdrop
   *  would close the modal while marking input content to overwrite. */
  private typeBackdropPressed = false;

  onTypeBackdropMousedown(ev: MouseEvent): void {
    this.typeBackdropPressed = ev.target === ev.currentTarget;
  }

  onTypeBackdrop(ev: MouseEvent): void {
    const dismiss = ev.target === ev.currentTarget && this.typeBackdropPressed;
    this.typeBackdropPressed = false;
    if (dismiss) this.closeTypeModal();
  }

  private isUsable(n: ChatNode): boolean {
    return isUsableNode(n);
  }

  private allChildren(parentId: string | null): ChatNode[] {
    return this.chatService
      .currentNodes()
      .filter((n) => (n.parentId ?? null) === parentId && this.isUsable(n))
      .sort((a, b) => this.ts(a) - this.ts(b));
  }

  private ts(n: ChatNode): number {
    return storyNodeTimestamp(n);
  }

  readonly currentDoc = computed(() => {
    const all = this.documents();
    if (!all.length) return [];
    const i = Math.min(this.docIndex(), all.length - 1);
    return all[i];
  });

  readonly bookHtml = computed(() => {
    const hideQ = this.hideQuestions();
    return this.currentDoc()
      .filter((n) => !(hideQ && (n.role === 'user' || n.role === 'lore')))
      .map((n) => this.nodeToHtml(n))
      .join('');
  });

  /** First stretch of the open document, used as a live type sample. */
  readonly previewHtml = computed(() => {
    const hideQ = this.hideQuestions();
    const parts: string[] = [];
    let chars = 0;
    for (const n of this.currentDoc()) {
      if (hideQ && (n.role === 'user' || n.role === 'lore')) continue;
      if (!this.isUsable(n)) continue;
      parts.push(this.nodeToHtml(n));
      chars += (n.content || '').length;
      if (parts.length >= 2 || chars >= 900) break;
    }
    return parts.join('') || '<p class="empty">Nothing on this path to preview yet.</p>';
  });

  /** Estimated paced-read time of the OPEN document at the current speed. */
  readonly docReadTime = computed(() =>
    this.readTimeFor(this.renderedDocNodes()),
  );

  /** Estimated paced-read time of ALL documents (the whole book). */
  readonly bookReadTime = computed(() =>
    this.readTimeFor(this.documents().flat()),
  );

  private readTimeFor(nodes: ChatNode[]): string | null {
    const text = nodes
      .filter((n) => this.isUsable(n))
      .map((n) => n.content ?? '')
      .join('\n');
    if (!text.trim()) return null;
    return readingTimeLabel(
      text,
      this.chatService.streamSpeed(),
      this.chatService.streamSpeedUnit(),
    );
  }

  readonly docLabel = computed(() => {
    const path = this.currentDoc();
    if (!path.length) return '';
    const tip = path[path.length - 1];
    const kind = tip.role === 'user' ? 'D' : tip.role === 'assistant' ? 'C' : tip.role === 'lore' ? 'L' : 'S';
    const branch =
      this.allChildren(tip.parentId).length > 1
        ? ` · fork ${this.allChildren(tip.parentId).findIndex((n) => n.id === tip.id) + 1}`
        : '';
    return `${kind} v${tip.version}${branch}`;
  });

  prevDoc() {
    this.docIndex.update((i) => Math.max(0, i - 1));
    this.page.set(0);
  }

  nextDoc() {
    this.docIndex.update((i) => Math.min(this.documents().length - 1, i + 1));
    this.page.set(0);
  }

  goFirstDoc() {
    this.docIndex.set(0);
    this.page.set(0);
  }
  goLastDoc() {
    this.docIndex.set(Math.max(0, this.documents().length - 1));
    this.page.set(0);
  }

  toggleQuestions(): void {
    this.hideQuestions.update((v) => !v);
    this.page.set(0);
    queueMicrotask(() => this.layout());
  }

  // ------------------------------------------------------------------
  // Version collapse — only the youngest version of each family is used
  // ------------------------------------------------------------------

  /** True when `a` is a newer version than `b` (higher version, else newer ts). */
  private isYounger(a: ChatNode, b: ChatNode): boolean {
    const va = a.version ?? 1;
    const vb = b.version ?? 1;
    if (va !== vb) return va > vb;
    return this.ts(a) > this.ts(b);
  }

  // ------------------------------------------------------------------
  // Documents — shared algorithm in core/chat/story-paths
  // ------------------------------------------------------------------

  /**
   * All story documents as root→leaf paths. Delegates to the SHARED
   * enumerator (core/chat/story-paths) so the reader and the DOCX/Markdown
   * exporters always agree:
   *   - youngest version per family only (older versions ignored),
   *   - plain DFS that CLONES the path from the root at every fork,
   *   - empty connectors kept, empty drafts dropped, orphans become roots.
   */
  readonly documents = computed(() => enumerateStoryDocuments(this.chatService.currentNodes()));

  private resizeObserver?: ResizeObserver;

  readonly title = computed(() => {
    const id = this.currentChatId();
    this.i18n.locale();
    return (
      this.chatService.chats().find((c) => c.id === id)?.title || this.i18n.t('common.untitled')
    );
  });

  /** Set while paced reading drives the pages — avoids a page-0 jump on end. */
  private pacedWasActive = false;

  // ------------------------------------------- paced reading: position host

  /**
   * Lets pause/resume remember the reader position: pausing is meant to be
   * used (scroll elsewhere, open settings, switch stories) — Resume comes
   * back to the same document and page.
   */
  private readonly pacedReadHost: PacedReadHost = {
    view: 'reader',
    capture: (): PacedReadResumePoint => ({
      view: 'reader',
      chatId: this.chatService.currentChatId(),
      nodeId: this.pacedRead.currentKey(),
      docIndex: this.docIndex(),
      page: this.page(),
    }),
    restore: (point: PacedReadResumePoint) => this.restorePacedPosition(point),
  };

  /** Re-open the document/page the pacing was interrupted on. */
  private restorePacedPosition(point: PacedReadResumePoint): void {
    const apply = () => {
      if (typeof point.docIndex === 'number') {
        this.docIndex.set(Math.max(0, point.docIndex));
      }
      this.layout();
      if (typeof point.page === 'number') this.goTo(point.page);
      const section = point.nodeId ? this.sectionOf(point.nodeId) : null;
      if (section) this.goToNode(point.nodeId!);
    };
    apply();
    queueMicrotask(apply);
    requestAnimationFrame(() => requestAnimationFrame(apply));
  }

  private sectionOf(nodeId: string): HTMLElement | null {
    const root = this.reader()?.nativeElement;
    if (!root) return null;
    const index = this.renderedDocNodes().findIndex(node => node.id === nodeId);
    return index >= 0 ? root.querySelectorAll<HTMLElement>('.book-node')[index] ?? null : null;
  }

  constructor() {
    this.pacedRead.registerHost(this.pacedReadHost);
    effect(() => {
      this.bookHtml();
      this.currentChatId();
      this.initialPositionRevision();
      // While paced reading drives the pages, the reveal grows the text on
      // every tick — resetting to page 0 here would fight the auto-advance.
      if (this.pacedRead.active()) {
        this.pacedWasActive = true;
        return;
      }
      // Paced reading just ended: stay where the reader is, do not reset.
      const justEnded = this.pacedWasActive;
      this.pacedWasActive = false;
      const targetNodeId = this.pendingInitialNodeId;
      queueMicrotask(() => {
        if (justEnded) {
          this.layout();
          return;
        }
        if (!targetNodeId || !this.goToNode(targetNodeId)) {
          this.page.set(0);
          this.layout();
        }
        if (this.pendingInitialNodeId === targetNodeId) {
          this.pendingInitialNodeId = null;
        }
      });
    });

    // Paced reading of existing text: keep the freshly revealed end in view so
    // the columns advance by themselves (no paging by hand).
    afterRenderEffect(() => {
      if (!this.pacedRead.active()) return;
      this.pacedRead.revealedText();
      this.pacedRead.currentKey();
      queueMicrotask(() => this.followRevealedEnd());
    });

    // Follow the queue across documents: when the reveal moves on to a node of
    // a later document, switch the open document automatically.
    effect(() => {
      const key = this.pacedRead.currentKey();
      if (!key || !this.pacedRead.active()) return;
      const docs = this.documents();
      const idx = docs.findIndex(doc => doc.some(n => n.id === key));
      if (idx >= 0 && idx !== this.docIndex()) {
        this.docIndex.set(idx);
        this.page.set(0);
        queueMicrotask(() => this.layout());
      }
    });

    afterNextRender(() => {
      const el = this.reader()?.nativeElement;
      if (!el) return;
      this.resizeObserver = new ResizeObserver(() => this.layout());
      this.resizeObserver.observe(el);
      this.layout();
    });
  }

  /** Scroll to the last page so the newest revealed text stays visible. */
  private followRevealedEnd(): void {
    const el = this.reader()?.nativeElement;
    if (!el) return;
    const { advance, pages } = this.metrics(el);
    this.pageCount.set(pages);
    const last = Math.max(0, pages - 1);
    this.page.set(last);
    el.scrollLeft = last * advance;
  }

  /**
   * "Read" — reveal the open document (and all following documents) at the
   * configured reveal pace without calling the LLM. Pressing it again stops.
   */
  startPacedRead(): void {
    if (this.pacedRead.active()) {
      this.pacedRead.stop();
      return;
    }
    const docs = this.documents();
    if (!docs.length) return;
    const startDoc = Math.min(Math.max(0, this.docIndex()), docs.length - 1);
    const items: Array<{ key: string; text: string }> = [];
    for (let d = startDoc; d < docs.length; d++) {
      for (const n of docs[d]) {
        if (this.hideQuestions() && n.role === 'user') continue;
        const text = n.content ?? '';
        if (text.trim().length) items.push({ key: n.id, text });
      }
    }
    if (!items.length) return;
    this.page.set(0);
    void this.pacedRead.start(items);
  }

  async ngOnInit() {
    this.search.setSession(this.readerSearchSession);
    if (this.currentChatId()) this.selectVisibleDocument();
    await this.chatService.loadChats();
    if (!this.currentChatId()) {
      await this.router.navigate(['/chat']);
      return;
    }
    this.selectVisibleDocument();
  }

  private selectVisibleDocument(): void {
    const activePath = this.chatService.getActivePath();
    const activeIds = new Set(activePath.map(node => node.id));
    const docs = this.documents();
    const navigationState = this.router.getCurrentNavigation?.()?.extras.state ?? window.history.state;
    const requestedNodeId = typeof navigationState?.['activeNodeId'] === 'string'
      ? navigationState['activeNodeId'] as string
      : null;
    let bestIndex = 0;
    let bestMatchCount = 0;
    docs.forEach((doc, index) => {
      const matchCount = doc.reduce((count, node) => count + Number(activeIds.has(node.id)), 0);
      if (matchCount > bestMatchCount) {
        bestMatchCount = matchCount;
        bestIndex = index;
      }
    });
    this.docIndex.set(bestIndex);

    const selectedIds = new Set((docs[bestIndex] ?? []).map(node => node.id));
    const requestedIndex = requestedNodeId
      ? activePath.findIndex(node => node.id === requestedNodeId)
      : -1;
    const targetPath = requestedIndex >= 0 ? activePath.slice(0, requestedIndex + 1) : activePath;
    this.pendingInitialNodeId = requestedNodeId && selectedIds.has(requestedNodeId)
      ? requestedNodeId
      : [...targetPath].reverse().find(node => selectedIds.has(node.id))?.id ?? null;
    this.initialPositionRevision.update(revision => revision + 1);
  }

  ngOnDestroy() {
    this.pacedRead.unregisterHost(this.pacedReadHost);
    this.resizeObserver?.disconnect();
    this.search.setSession(null);
  }

  /** Adapter that lets the shared search dialog search inside the reader. */
  private readonly readerSearchSession: SearchReplaceSession = {
    scopes: () => [{ id: 'reader', labelKey: 'search.scope.reader' }],
    unitsFor: () => this.readerUnits(),
    navigate: (occ) => this.readerNavigate(occ),
    apply: (updates) => this.readerApply(updates),
  };

  private readerUnits(): { key: string; text: string }[] {
    return this.renderedDocNodes()
      .filter((n) => (n.content ?? '').length > 0)
      .map((n) => ({ key: n.id, text: n.content ?? '' }));
  }

  /** The nodes that make up the current document, in render order. */
  private renderedDocNodes(): ChatNode[] {
    const hideQ = this.hideQuestions();
    return this.currentDoc().filter((n) => !(hideQ && n.role === 'user'));
  }

  private readerNavigate(occ: {
    unit: { key: string };
    match: { start: number; length: number };
    localNth: number;
  }): void {
    const root = this.reader()?.nativeElement;
    if (!root) return;
    // The book is one `<section class="book-node">` per rendered node, in the
    // same order as `renderedDocNodes()` (innerHTML strips custom attributes,
    // so locate by index, not by a data attribute).
    const visible = this.renderedDocNodes();
    const idx = visible.findIndex((n) => n.id === occ.unit.key);
    if (idx < 0) return;
    const section = root.querySelectorAll<HTMLElement>('.book-node')[idx] ?? null;
    if (!section) return;
    const body = section.querySelector<HTMLElement>('.book-body');
    if (body) {
      highlightMatchesIn(body, this.search.term(), this.search.options(), occ.localNth);
      const current = body.querySelector('mark.sr-current');
      if (current) {
        const left = current.getBoundingClientRect().left - root.getBoundingClientRect().left + root.scrollLeft;
        const advance = this.spreadWidth(root);
        const page = Math.max(0, Math.round(left / advance));
        this.goTo(page);
      }
    }
  }

  private async readerApply(updates: { key: string; text: string }[]): Promise<void> {
    const chatId = this.chatService.currentChatId();
    if (!chatId) return;
    for (const u of updates) {
      await this.chatService.patchNode(chatId, u.key, { content: u.text });
      // A replaced chapter-description list keeps its record in sync.
      await syncPlanRecord(this.chatService, chatId, u.key, u.text);
    }
  }

  openSearch(): void {
    this.search.openDialog();
  }

  async backToTree() {
    await this.router.navigate(['/chat']);
  }

  prevPage() {
    this.goTo(this.page() - 1);
  }

  nextPage() {
    this.goTo(this.page() + 1);
  }

  onPageInput(event: Event): void {
    const input = event.target as HTMLInputElement | null;
    if (input) this.goTo(Number(input.value));
  }

  onWheel(event: WheelEvent) {
    event.preventDefault();
    if (event.deltaY > 0 || event.deltaX > 0) this.nextPage();
    else this.prevPage();
  }

  private gap(el: HTMLElement): number {
    const g = parseFloat(getComputedStyle(el).columnGap);
    return Number.isFinite(g) ? g : 0;
  }

  /** Distance from the start of one spread to the start of the next. */
  private spreadWidth(el: HTMLElement): number {
    return el.clientWidth + this.gap(el);
  }

  private metrics(el: HTMLElement): { advance: number; pages: number } {
    const cs = getComputedStyle(el);
    const gap = parseFloat(cs.columnGap) || 0;
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const count = parseInt(cs.columnCount, 10) || 2;

    const content = el.clientWidth - padL - padR;
    const col = (content - gap * (count - 1)) / count;

    // next spread starts after `count` columns and `count` gaps
    const advance = count * (col + gap); // === content + gap

    const pages = Math.max(1, Math.round(el.scrollWidth / advance));
    return { advance, pages };
  }

  private goTo(index: number) {
    const el = this.reader()?.nativeElement;
    if (!el) return;
    const { advance, pages } = this.metrics(el);
    const next = Math.min(pages - 1, Math.max(0, index));
    this.page.set(next);
    this.pageCount.set(pages);
    el.scrollLeft = next * advance; // absolute, never +=
  }

  private goToNode(nodeId: string): boolean {
    const root = this.reader()?.nativeElement;
    if (!root) return false;
    const index = this.renderedDocNodes().findIndex(node => node.id === nodeId);
    const section = index >= 0 ? root.querySelectorAll<HTMLElement>('.book-node')[index] : null;
    if (!section) return false;

    const { advance } = this.metrics(root);
    if (advance <= 0) return false;
    const left = section.getBoundingClientRect().left - root.getBoundingClientRect().left + root.scrollLeft;
    this.goTo(Math.round(Math.max(0, left) / advance));
    return true;
  }

  private layout() {
    const el = this.reader()?.nativeElement;
    if (!el) return;
    this.goTo(this.page());
    console.log(this.metrics(el), el.clientWidth, el.scrollWidth, el.scrollLeft);
  }

  private nodeToHtml(node: ChatNode): string {
    const kind =
      node.role === 'user' ? this.i18n.t('reader.roleUser') : this.i18n.t('reader.roleAssistant');
    const meta = [kind, node.modelId, `v${node.version}`].filter(Boolean).join(' · ');
    // Paced reading replaces the text with the revealed slice for the node
    // currently being read; every other node renders in full.
    const content = this.pacedRead.displayText(node.id, node.content ?? '') ?? node.content;
    const body = this.markdown.toHtml(content || '');
    const files = (node.attachments || [])
      .filter((a) => !isPromptRecordAttachment(a))
      .map((a) => `<div class="book-file">${this.esc(a.name)}</div>`)
      .join('');
    return (
      `<section class="book-node book-${node.role}">` +
      `<header class="book-kicker">${this.esc(meta)}</header>` +
      `<div class="book-body">${body}</div>` +
      files +
      `</section>`
    );
  }

  private esc(s: string): string {
    return s.replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
    );
  }

  private isTyping(event: KeyboardEvent): boolean {
    const t = event.target as HTMLElement | null;
    return (
      !!t &&
      (t.tagName === 'INPUT' ||
        t.tagName === 'TEXTAREA' ||
        t.tagName === 'SELECT' ||
        t.isContentEditable)
    );
  }

  @HostListener('window:keydown', ['$event'])
  onKey(event: KeyboardEvent) {
    if (this.isTyping(event)) return;

    // While the search dialog is open, let it own F3 / Ctrl+F / Escape.
    if (this.search.open()) {
      if (
        event.key === 'F3' ||
        event.key === 'Escape' ||
        (event.ctrlKey && event.key === 'f') ||
        (event.metaKey && event.key === 'F')
      ) {
        return;
      }
    }

    if (this.typeModalOpen()) {
      if (event.key === 'Escape' || event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        this.closeTypeModal();
      }
      return;
    }

    // Paced reading owns the arrows while it runs:
    //   ← repeat the last second's text   → skip a second's pensum ahead
    //   ↑ one line back                    ↓ one line forward
    //   Space pause/resume                 Esc stop
    // (PageUp/PageDown still flip pages.)
    if (this.pacedRead.active()) {
      switch (event.key) {
        case 'ArrowLeft':
          event.preventDefault();
          this.pacedRead.skipSeconds(-1);
          return;
        case 'ArrowRight':
          event.preventDefault();
          this.pacedRead.skipSeconds(1);
          return;
        case 'ArrowUp':
          event.preventDefault();
          this.pacedRead.skipLines(-1);
          return;
        case 'ArrowDown':
          event.preventDefault();
          this.pacedRead.skipLines(1);
          return;
        case ' ':
        case 'p':
        case 'P':
          // Space or P — interrupt / resume the pacing.
          event.preventDefault();
          this.pacedRead.toggle();
          return;
        case 'Escape':
          event.preventDefault();
          this.pacedRead.stop();
          return;
      }
    }

    switch (event.key) {
      case 'f':
      case 'F':
        if (event.ctrlKey || event.metaKey) break;
        event.preventDefault();
        this.openTypeModal();
        break;
      case 'd':
      case 'D':
        if (!event.ctrlKey && !event.metaKey) break;
        event.preventDefault();
        this.toggleQuestions();
        break;
      case 'r':
      case 'R':
        // Ctrl+R starts paced reading (and must not reload the window).
        if (!event.ctrlKey && !event.metaKey) break;
        event.preventDefault();
        this.startPacedRead();
        break;
      case 'Escape':
        event.preventDefault();
        void this.backToTree();
        break;
      case 'PageDown':
      case 'ArrowRight':
      case ' ':
        event.preventDefault();
        this.nextPage();
        break;
      case 'PageUp':
      case 'ArrowLeft':
        event.preventDefault();
        this.prevPage();
        break;
      case 'Home':
        event.preventDefault();
        this.goTo(0);
        break;
      case 'End':
        event.preventDefault();
        this.goTo(this.pageCount() - 1);
        break;
    }
  }
}
