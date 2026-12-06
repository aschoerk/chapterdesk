import { Component, HostListener, computed, effect, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../core/i18n/i18n.service';
import {
  PostprocessDialogService,
  type PostprocessScope,
} from '../../core/dialogs/postprocess-dialog.service';
import { ModelSelectComponent } from '../model-select/model-select.component';

/**
 * Dedicated "Post-processing" dialog.
 *
 * Post-processing applies a free-form revision instruction to one chapter or
 * to the sections a batch creation produced. Unlike "Rewrite in place" it has
 * no send-along switches and no batch-size picker: the target set is decided
 * by the entry point (assistant context menu = this chapter, chat toolbar =
 * the last batch). The caller runs the `send-postprocess` flow with the
 * collected instruction + model.
 */
@Component({
  selector: 'app-postprocess-dialog',
  standalone: true,
  imports: [FormsModule, ModelSelectComponent],
  templateUrl: './postprocess-dialog.component.html',
  styleUrl: './postprocess-dialog.component.css',
})
export class PostprocessDialogComponent {
  readonly dialog = inject(PostprocessDialogService);
  readonly i18n = inject(I18nService);

  /** The post-processing instruction the model must follow (editable). */
  readonly instruction = signal('');
  /** Send the story history (everything before the section) as context.
   *  OFF by default: a pure post-processing pass needs only the text itself. */
  readonly includeHistory = signal(false);
  /** Send the following text so the revision keeps its details fitting.
   *  OFF by default. */
  readonly includeFollowing = signal(false);
  /** The chosen writing model. */
  readonly modelId = signal('');
  readonly providerId = signal('');
  /** Where the confirmed configuration is saved: this story / all stories. */
  readonly scope = signal<PostprocessScope>('chat');

  /** Enabled writing models from the open dialog entry. */
  readonly models = computed(() => this.dialog.current()?.models ?? []);

  /**
   * The dialog's target line: the single chapter about to be revised
   * (context menu), or “setting only” when the dialog was opened by the step
   * switch to store the instruction (nothing is revised then).
   */
  readonly targetLabel = computed(() => {
    const d = this.dialog.current();
    if (!d) return '';
    if (d.targetCount <= 0) return this.i18n.t('node.postprocessTargetNone');
    return d.batch
      ? this.i18n.t('node.postprocessTargetBatch', { count: d.targetCount })
      : this.i18n.t('node.postprocessTargetOne');
  });

  /** True when the dialog only stores the instruction (step switch). */
  readonly settingOnly = computed(() => (this.dialog.current()?.targetCount ?? 0) <= 0);

  /** An empty instruction would send nothing to act on — Confirm stays off. */
  readonly canSubmit = computed(() => this.instruction().trim().length > 0);

  constructor() {
    effect(() => {
      const state = this.dialog.current();
      if (!state) return;
      // Seed with the remembered instruction (a post-processing instruction is
      // typically reused; it stays editable per run). The send-along flags
      // always start OFF — they are a per-run decision, never remembered.
      this.instruction.set(state.instruction);
      this.includeHistory.set(false);
      this.includeFollowing.set(false);
      this.scope.set(state.scope);
      this.applyModelSelection(state.modelId, state.providerId);
    });
  }

  /** Set model + provider from a picked model id (falling back to the first). */
  applyModelSelection(modelId: string, fallbackProvider = ''): void {
    const model = this.models().find(m => m.modelId === modelId || m.id === modelId)
      ?? (!modelId ? this.models()[0] : undefined);
    this.modelId.set(model ? model.modelId : modelId);
    this.providerId.set(model?.providerId ?? fallbackProvider);
  }

  onModelChange(modelId: string): void {
    this.applyModelSelection(modelId);
  }

  /** Confirm: resolve with the instruction, send-along flags + chosen model. */
  submit(): void {
    if (!this.dialog.current()) return;
    if (!this.canSubmit()) return;
    this.dialog.close({
      instruction: this.instruction().trim(),
      scope: this.scope(),
      includeHistory: this.includeHistory(),
      includeFollowing: this.includeFollowing(),
      modelId: this.modelId(),
      providerId: this.providerId(),
    });
  }

  cancel(): void {
    this.dialog.cancel();
  }

  /** True when the current click interaction started with a pointer press on
   *  the backdrop itself (so a text-selection drag ending there does not
   *  dismiss the dialog). */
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
    // Enter inserts newlines in the textarea; Ctrl/Cmd+Enter confirms.
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      this.submit();
    }
  }

  /**
   * Escape cancels at document level so it works even when focus is outside
   * the dialog (the backdrop only catches keys once an inner control has
   * focus). Guarded by the open state, so it never interferes while closed.
   */
  @HostListener('document:keydown', ['$event'])
  onDocumentKey(ev: KeyboardEvent): void {
    if (ev.key === 'Escape' && this.dialog.current()) {
      ev.preventDefault();
      this.cancel();
    }
  }
}
