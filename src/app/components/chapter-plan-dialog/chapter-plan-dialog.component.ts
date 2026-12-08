import { Component, HostListener, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../core/i18n/i18n.service';
import { ChapterPlanDialogService } from '../../core/dialogs/chapter-plan-dialog.service';
import {
  chapterPlanFromEntries,
  normalizeChapterPlan,
  renderChapterPlan,
  type ChapterPlanEntry,
} from '../../core/llm/chapter-plan';

/** One editable row of the plan editor. */
interface PlanRow {
  chapter: number;
  text: string;
}

/**
 * "Chapter plan" editor — adapt the machine-readable `chapter-plan.json`
 * record of a chapter-description answer: add / remove / reorder chapters,
 * edit the descriptions, or switch to the raw-JSON mode (which is also where
 * additional per-chapter fields are maintained).
 *
 * On confirm the caller replaces the record and — when "update the visible
 * list" is checked — rewrites the readable list from the entries.
 */
@Component({
  selector: 'app-chapter-plan-dialog',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './chapter-plan-dialog.component.html',
  styleUrl: './chapter-plan-dialog.component.css'
})
export class ChapterPlanDialogComponent {
  readonly dialog = inject(ChapterPlanDialogService);
  readonly i18n = inject(I18nService);

  /** Editable rows (story order). */
  readonly rows = signal<PlanRow[]>([]);
  /** Also rewrite the visible chapter list from the entries. */
  readonly writeList = signal(true);
  /** Raw-JSON mode (advanced; also the place for extra fields). */
  readonly jsonMode = signal(false);
  /** The raw JSON draft while in JSON mode. */
  readonly jsonDraft = signal('');
  /** Validation error of the JSON draft ('' = valid). */
  readonly jsonError = signal('');

  /** Live preview of the list that would be written. */
  readonly preview = computed(() => renderChapterPlan(this.entries()));

  constructor() {
    effect(() => {
      const d = this.dialog.current();
      if (!d) return;
      this.rows.set(d.plan.entries.map(e => ({ chapter: e.chapter, text: e.text })));
      this.writeList.set(true);
      this.jsonMode.set(false);
      this.jsonError.set('');
      this.jsonDraft.set(JSON.stringify(d.plan, null, 2));
    });
  }

  /** The rows as plan entries (extra fields of the original plan are kept). */
  entries(): ChapterPlanEntry[] {
    const previous = this.dialog.current()?.plan ?? null;
    const extras = new Map<number, Record<string, unknown>>();
    for (const e of previous?.entries ?? []) {
      if (e.extra) extras.set(e.chapter, e.extra);
    }
    return this.rows().map(r => ({
      chapter: r.chapter,
      label: String(r.chapter),
      text: r.text,
      ...(extras.has(r.chapter) ? { extra: extras.get(r.chapter) } : {}),
    }));
  }

  // ------------------------------------------------------------------
  // Row editing
  // ------------------------------------------------------------------

  setText(index: number, text: string): void {
    this.rows.update(list => list.map((r, i) => (i === index ? { ...r, text } : r)));
  }

  setChapter(index: number, value: number | string): void {
    const n = Math.floor(Number(value));
    if (!Number.isFinite(n) || n < 1) return;
    this.rows.update(list => list.map((r, i) => (i === index ? { ...r, chapter: n } : r)));
  }

  addRow(): void {
    const last = this.rows()[this.rows().length - 1];
    this.rows.update(list => [...list, { chapter: (last?.chapter ?? 0) + 1, text: '' }]);
  }

  removeRow(index: number): void {
    this.rows.update(list => list.filter((_, i) => i !== index));
  }

  moveUp(index: number): void {
    if (index <= 0) return;
    this.rows.update(list => {
      const next = [...list];
      [next[index - 1], next[index]] = [next[index], next[index - 1]];
      return next;
    });
  }

  moveDown(index: number): void {
    this.rows.update(list => {
      if (index >= list.length - 1) return list;
      const next = [...list];
      [next[index], next[index + 1]] = [next[index + 1], next[index]];
      return next;
    });
  }

  // ------------------------------------------------------------------
  // Raw-JSON mode
  // ------------------------------------------------------------------

  toggleJsonMode(): void {
    const next = !this.jsonMode();
    if (next) {
      // Entering JSON mode: serialize the CURRENT rows so both stay in sync.
      const plan = chapterPlanFromEntries(this.entries(), this.dialog.current()?.plan ?? null);
      this.jsonDraft.set(JSON.stringify(plan, null, 2));
      this.jsonError.set('');
    } else {
      // Leaving JSON mode: apply the draft when it is valid.
      if (!this.applyJson()) return;
    }
    this.jsonMode.set(next);
  }

  onJsonInput(text: string): void {
    this.jsonDraft.set(text);
    this.jsonError.set('');
  }

  /** Parse the JSON draft into rows; returns false (and sets the error) when invalid. */
  private applyJson(): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(this.jsonDraft());
    } catch (err) {
      this.jsonError.set(this.i18n.t('chapterPlanDialog.jsonInvalid', {
        error: (err as Error)?.message ?? String(err),
      }));
      return false;
    }
    const plan = normalizeChapterPlan(parsed);
    if (!plan) {
      this.jsonError.set(this.i18n.t('chapterPlanDialog.jsonShape'));
      return false;
    }
    this.rows.set(plan.entries.map(e => ({ chapter: e.chapter, text: e.text })));
    this.jsonError.set('');
    return true;
  }

  // ------------------------------------------------------------------
  // Confirm / cancel
  // ------------------------------------------------------------------

  submit(): void {
    if (this.jsonMode() && !this.applyJson()) return;
    const entries = this.entries().filter(e => e.text.trim().length > 0);
    if (entries.length === 0) {
      this.jsonError.set(this.i18n.t('chapterPlanDialog.empty'));
      return;
    }
    this.dialog.submit({ entries, writeList: this.writeList(), removeRecord: false });
  }

  removeRecord(): void {
    this.dialog.submit({ entries: [], writeList: false, removeRecord: true });
  }

  cancel(): void {
    this.dialog.cancel();
  }

  /** True when the current click interaction started with a pointer press on
   *  the backdrop itself (a text-selection drag must not close the dialog). */
  private backdropPressStarted = false;

  onBackdropMousedown(ev: MouseEvent): void {
    this.backdropPressStarted = ev.target === ev.currentTarget;
  }

  onBackdrop(ev: MouseEvent): void {
    const dismiss = ev.target === ev.currentTarget && this.backdropPressStarted;
    this.backdropPressStarted = false;
    if (dismiss) this.cancel();
  }

  onKey(ev: KeyboardEvent): void {
    if (ev.key === 'Escape') this.cancel();
  }

  /** Escape cancels even when focus is outside the dialog (see dialog-conventions). */
  @HostListener('document:keydown', ['$event'])
  onDocumentKey(ev: KeyboardEvent): void {
    if (ev.key === 'Escape' && this.dialog.current()) {
      ev.preventDefault();
      this.cancel();
    }
  }
}
