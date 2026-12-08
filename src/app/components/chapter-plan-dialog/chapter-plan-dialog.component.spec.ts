import { describe, it, expect, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { ChapterPlanDialogComponent } from './chapter-plan-dialog.component';
import { ChapterPlanDialogService } from '../../core/dialogs/chapter-plan-dialog.service';
import { I18nService } from '../../core/i18n/i18n.service';
import { parseStrictChapterPlan } from '../../core/llm/chapter-plan';

const PLAN = parseStrictChapterPlan(
  '1. The Gate — Mara finds the key.\n2. The Road — They leave before dawn.',
  { firstChapter: 1, chapterCount: 2 },
)!;

describe('ChapterPlanDialogComponent', () => {
  let fixture: ComponentFixture<ChapterPlanDialogComponent>;
  let component: ChapterPlanDialogComponent;
  let service: ChapterPlanDialogService;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [ChapterPlanDialogComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();
    fixture = TestBed.createComponent(ChapterPlanDialogComponent);
    component = fixture.componentInstance;
    service = TestBed.inject(ChapterPlanDialogService);
    TestBed.inject(I18nService).setLocale('en');
    fixture.detectChanges();
  });

  /** Open the dialog; returns the (not awaited) resolve promise. */
  function open(): Promise<unknown> {
    const promise = service.open({ chatId: 'c1', nodeId: 'a1', content: '1. A — x', plan: PLAN });
    fixture.detectChanges();
    return promise;
  }

  it('seeds the rows from the plan', async () => {
    open();
    expect(component.rows().map((r) => r.chapter)).toEqual([1, 2]);
    expect(component.rows()[0].text).toContain('The Gate');
  });

  it('adds, removes and reorders rows', async () => {
    open();
    component.addRow();
    expect(component.rows()).toHaveLength(3);
    expect(component.rows()[2].chapter).toBe(3);

    component.setText(2, 'The Ledger — A creditor is named.');
    component.moveUp(2);
    expect(component.rows()[1].text).toContain('The Ledger');

    component.removeRow(0);
    expect(component.rows()).toHaveLength(2);
  });

  it('resolves the edited entries on save', async () => {
    const promise = open();
    component.setText(0, 'The Gate — Mara finds the key at noon.');
    component.submit();
    await expect(promise).resolves.toEqual({
      entries: [
        { chapter: 1, label: '1', text: 'The Gate — Mara finds the key at noon.' },
        { chapter: 2, label: '2', text: 'The Road — They leave before dawn.' },
      ],
      writeList: true,
      removeRecord: false,
    });
  });

  it('refuses to save an empty plan', async () => {
    open();
    component.removeRow(0);
    component.removeRow(0);
    component.submit();
    expect(component.jsonError()).not.toBe('');
    expect(service.current()).not.toBeNull();
  });

  it('resolves removeRecord', async () => {
    const promise = open();
    component.removeRecord();
    await expect(promise).resolves.toEqual({ entries: [], writeList: false, removeRecord: true });
  });

  it('cancels with null', async () => {
    const promise = open();
    component.cancel();
    await expect(promise).resolves.toBeNull();
  });

  it('validates the raw JSON mode', async () => {
    open();
    component.toggleJsonMode();
    expect(component.jsonMode()).toBe(true);
    expect(component.jsonDraft()).toContain('"entries"');

    component.onJsonInput('{ not json');
    component.toggleJsonMode(); // leaving JSON mode applies the draft
    expect(component.jsonMode()).toBe(true); // stays open on error
    expect(component.jsonError()).not.toBe('');

    component.onJsonInput(JSON.stringify({
      entries: [{ chapter: 5, text: 'New — chapter.' }],
    }));
    component.toggleJsonMode();
    expect(component.jsonMode()).toBe(false);
    expect(component.rows()).toEqual([{ chapter: 5, text: 'New — chapter.' }]);
  });

  it('keeps extra fields of the original entries', async () => {
    const withExtra = {
      ...PLAN,
      entries: [
        { chapter: 1, label: '1', text: 'The Gate — Mara finds the key.', extra: { pov: 'Mara' } },
        { chapter: 2, label: '2', text: 'The Road — They leave before dawn.' },
      ],
    };
    const promise = service.open({ chatId: 'c1', nodeId: 'a1', content: '', plan: withExtra });
    fixture.detectChanges();
    component.submit();
    const result = await promise as { entries: { extra?: unknown }[] };
    expect(result.entries[0].extra).toEqual({ pov: 'Mara' });
  });

  it('closes on Escape', async () => {
    const promise = open();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    await expect(promise).resolves.toBeNull();
  });
});
