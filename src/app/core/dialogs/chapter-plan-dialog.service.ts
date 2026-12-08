import { Injectable } from '@angular/core';
import type { ChapterPlan, ChapterPlanEntry } from '../llm/chapter-plan';
import { createModalState } from './modal-state';
/** What the caller hands the "Chapter plan" editor. */
export interface ChapterPlanDialogData {
  chatId: string;
  /** The node that carries the plan (its record is replaced on save). */
  nodeId: string;
  /** The node's current text — used for the live list preview. */
  content: string;
  /** The plan in effect (record, or the parsed hand-written list). */
  plan: ChapterPlan;
}

/** What the editor resolves (null = cancelled). */
export interface ChapterPlanDialogResult {
  /** The edited entries, in story order. */
  entries: ChapterPlanEntry[];
  /** Also rewrite the visible chapter list from the entries. */
  writeList: boolean;
  /** Drop the record entirely (the node keeps its text). */
  removeRecord: boolean;
}

/**
 * Open state of the "Chapter plan" editor — the dialog that lets the user
 * adapt the `chapter-plan.json` record of a chapter-description answer
 * (add / remove / reorder chapters, edit descriptions, or edit the raw JSON).
 *
 * Mirrors the other promise-based dialogs (`createModalState`); the component
 * is mounted once in `app.html`.
 */
@Injectable({ providedIn: 'root' })
export class ChapterPlanDialogService {
  private readonly modal = createModalState<ChapterPlanDialogData, ChapterPlanDialogResult>();

  readonly current = this.modal.current;

  open(data: ChapterPlanDialogData): Promise<ChapterPlanDialogResult | null> {
    return this.modal.open(data);
  }

  submit(result: ChapterPlanDialogResult): void {
    this.modal.close(result);
  }

  cancel(): void {
    this.modal.close(null);
  }
}
