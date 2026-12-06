import { Injectable } from '@angular/core';
import { ModelEntry } from '../../models/chat-config';
import { createModalState } from './modal-state';

/**
 * Where a confirmed configuration is SAVED:
 *  - 'chat'   — this story only (per-chat override);
 *  - 'global' — Settings → Generation tasks (`postprocess`), i.e. all stories.
 */
export type PostprocessScope = 'chat' | 'global';

/**
 * State of the open "Post-processing" dialog: the enabled writing models for
 * the picker, the remembered instruction and how many sections the run will
 * revise.
 *
 * The dialog only collects input — `PostprocessService` runs the
 * `send-postprocess` flow (a text revision of each section, versioned in
 * place) with the returned instruction + model.
 */
export interface PostprocessDialogState {
  /** Enabled writing models offered in the picker. */
  models: readonly ModelEntry[];
  /** Pre-selected model id. */
  modelId: string;
  /** Provider of the pre-selected model. */
  providerId: string;
  /** Last-used post-processing instruction (editable seed). */
  instruction: string;
  /** Where the confirmed configuration is saved (this story / all stories). */
  scope: PostprocessScope;
  /** How many sections the run will revise (0 = instruction only). */
  targetCount: number;
  /** True when the target is the result of the last batch creation. */
  batch: boolean;
}

/** What the dialog resolves with on confirm. */
export interface PostprocessResult {
  /** The post-processing instruction (never empty on submit). */
  instruction: string;
  /** Where the confirmed configuration is saved. */
  scope: PostprocessScope;
  /** Send the story history (everything before the section) as context. */
  includeHistory: boolean;
  /** Send the following text so the revision keeps its details fitting. */
  includeFollowing: boolean;
  /** The chosen model id. */
  modelId: string;
  /** Provider of the chosen model. */
  providerId: string;
}

/**
 * Holds the open state of the "Post-processing" dialog (mounted once in the
 * app root, mirroring the other promise-based dialogs).
 *
 * Post-processing applies a free-form revision instruction (e.g. "tighten the
 * prose", "convert to past tense", "remove repetitions") to one chapter or to
 * the sections a batch creation produced. The text is versioned in place; the
 * following text stays attached.
 */
@Injectable({ providedIn: 'root' })
export class PostprocessDialogService {
  private readonly modal = createModalState<
    PostprocessDialogState,
    PostprocessResult
  >();

  /** The dialog entry, or null when the dialog is closed. */
  readonly current = this.modal.current;

  /**
   * Open the dialog. Resolves with the instruction + chosen model, or null
   * when the user cancels.
   */
  open(opts: {
    models: readonly ModelEntry[];
    modelId?: string;
    providerId?: string;
    instruction?: string;
    scope?: PostprocessScope;
    targetCount?: number;
    batch?: boolean;
  }): Promise<PostprocessResult | null> {
    return this.modal.open({
      models: opts.models,
      modelId: opts.modelId ?? '',
      providerId: opts.providerId ?? '',
      instruction: opts.instruction ?? '',
      scope: opts.scope ?? 'chat',
      targetCount: Math.max(0, opts.targetCount ?? 1),
      batch: opts.batch === true,
    });
  }

  /** Confirm with the entered instruction, send-along flags + chosen model. */
  close(result: PostprocessResult): void {
    this.modal.close(result);
  }

  /** Cancel — close without changing anything. */
  cancel(): void {
    this.modal.close(null);
  }
}
