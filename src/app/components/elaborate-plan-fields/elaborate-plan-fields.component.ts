import { Component, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { I18nService } from '../../core/i18n/i18n.service';
import type { ElaboratePlanCandidate } from '../../core/dialogs/chat-elaborate-dialog.service';

/**
 * The "Chapter descriptions → temporary lore" block of the Elaborate dialog:
 * the on/off switch, the "plan chapters" count, the plan-source picker, the
 * detected-range line and the "Edit plan…" entry.
 *
 * Extracted from `chat.component.html` (which is at its size budget) — the
 * page keeps the state in `ChatElaborateDialogService` and only binds it here.
 */
@Component({
  selector: 'app-elaborate-plan-fields',
  standalone: true,
  imports: [FormsModule],
  templateUrl: './elaborate-plan-fields.component.html',
  styleUrl: './elaborate-plan-fields.component.css'
})
export class ElaboratePlanFieldsComponent {
  readonly i18n = input.required<I18nService>();

  readonly usePlan = input.required<boolean>();
  readonly planChapters = input.required<number>();
  readonly planNodeId = input.required<string | null>();
  readonly candidates = input.required<ElaboratePlanCandidate[]>();
  readonly activePlanLabel = input.required<string>();
  readonly coversRange = input.required<boolean>();
  readonly first = input.required<number>();
  readonly last = input.required<number>();

  readonly usePlanChange = output<boolean>();
  readonly planChaptersChange = output<number | string>();
  readonly planNodeIdChange = output<string | null>();
  readonly editPlan = output<void>();

  /** Clamp the count input (1..50) — templates cannot use Math. */
  onChaptersInput(value: number | string): void {
    this.planChaptersChange.emit(value);
  }
}
