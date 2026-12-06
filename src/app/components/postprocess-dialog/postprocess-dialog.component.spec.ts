import { describe, it, expect, beforeEach } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { PostprocessDialogComponent } from './postprocess-dialog.component';
import { PostprocessDialogService } from '../../core/dialogs/postprocess-dialog.service';
import { I18nService } from '../../core/i18n/i18n.service';
import { makeModel } from '../../../../test-helpers/factories';

describe('PostprocessDialogComponent', () => {
  let fixture: ComponentFixture<PostprocessDialogComponent>;
  let component: PostprocessDialogComponent;
  let dialog: PostprocessDialogService;

  const models = [
    makeModel({ id: 'm-1', displayName: 'Alpha', modelId: 'alpha/model', providerId: 'prov-1' }),
    makeModel({ id: 'm-2', displayName: 'Beta', modelId: 'beta/model', providerId: 'prov-2' }),
  ];

  function open(
    batch = false,
    targetCount = 1,
    instruction = '',
    scope: 'chat' | 'global' = 'chat',
  ): Promise<unknown> {
    return dialog.open({
      models,
      modelId: 'alpha/model',
      providerId: 'prov-1',
      instruction,
      scope,
      targetCount,
      batch,
    });
  }

  /** Flush the effect that seeds the dialog state into the DOM. */
  async function settle(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [PostprocessDialogComponent],
      providers: [provideZonelessChangeDetection()],
    }).compileComponents();

    TestBed.inject(I18nService).setLocale('en');
    dialog = TestBed.inject(PostprocessDialogService);
    dialog.cancel(); // reset any open state
    fixture = TestBed.createComponent(PostprocessDialogComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('shows nothing while no dialog is open', () => {
    expect(fixture.nativeElement.querySelector('.pp-backdrop')).toBeNull();
  });

  it('renders the single-chapter target, seeds the instruction and resolves on confirm', async () => {
    const promise = open(false, 1, 'Tighten the prose.');
    await settle();

    expect(fixture.nativeElement.querySelector('#pp-title').textContent).toContain('Post-process');
    expect(fixture.nativeElement.querySelector('.pp-target').textContent).toContain('this chapter');
    expect(component.instruction()).toBe('Tighten the prose.');
    expect(component.modelId()).toBe('alpha/model');
    // The two send-along boxes exist and are OFF by default.
    const boxes = fixture.nativeElement.querySelectorAll('.pp-include-option input') as NodeListOf<HTMLInputElement>;
    expect(boxes).toHaveLength(2);
    expect(boxes[0].checked).toBe(false);
    expect(boxes[1].checked).toBe(false);
    expect(component.includeHistory()).toBe(false);
    expect(component.includeFollowing()).toBe(false);

    const textarea = fixture.nativeElement.querySelector('.pp-field textarea') as HTMLTextAreaElement;
    textarea.value = 'Remove repetitions.';
    textarea.dispatchEvent(new Event('input'));
    await settle();

    const primary = fixture.nativeElement.querySelector('.pp-actions .btn.primary') as HTMLButtonElement;
    expect(primary.disabled).toBe(false);
    primary.dispatchEvent(new Event('click'));

    expect(await promise).toEqual({
      instruction: 'Remove repetitions.',
      scope: 'chat',
      includeHistory: false,
      includeFollowing: false,
      modelId: 'alpha/model',
      providerId: 'prov-1',
    });
    expect(dialog.current()).toBeNull();
  });

  it('resolves the ticked include-history / include-following boxes', async () => {
    const promise = open(false, 1, 'Tighten.');
    await settle();

    component.includeHistory.set(true);
    component.includeFollowing.set(true);
    component.submit();

    expect(await promise).toEqual({
      instruction: 'Tighten.',
      scope: 'chat',
      includeHistory: true,
      includeFollowing: true,
      modelId: 'alpha/model',
      providerId: 'prov-1',
    });
  });

  it('resolves the chosen save scope (this story / all stories)', async () => {
    const promise = open(false, 1, 'Tighten.', 'global');
    await settle();

    expect(component.scope()).toBe('global');
    const radios = fixture.nativeElement.querySelectorAll('.pp-scope-option input') as NodeListOf<HTMLInputElement>;
    expect(radios).toHaveLength(2);
    expect(radios[1].checked).toBe(true);

    component.scope.set('chat');
    component.submit();

    expect(await promise).toEqual({
      instruction: 'Tighten.',
      scope: 'chat',
      includeHistory: false,
      includeFollowing: false,
      modelId: 'alpha/model',
      providerId: 'prov-1',
    });
  });

  it('renders the batch target with its section count', async () => {
    open(true, 3);
    await settle();
    expect(fixture.nativeElement.querySelector('.pp-target').textContent).toContain('3');
  });

  it('resets the send-along boxes to OFF when reopened', async () => {
    component.includeHistory.set(true);
    component.includeFollowing.set(true);

    open(false, 1, 'Tighten.');
    await settle();

    expect(component.includeHistory()).toBe(false);
    expect(component.includeFollowing()).toBe(false);
    dialog.cancel();
  });

  it('keeps Confirm disabled until an instruction is entered', async () => {
    const promise = open(false, 1, '   ');
    await settle();

    const primary = fixture.nativeElement.querySelector('.pp-actions .btn.primary') as HTMLButtonElement;
    expect(primary.disabled).toBe(true);
    component.submit(); // guarded — nothing is resolved
    expect(dialog.current()).not.toBeNull();

    component.instruction.set('Tighten.');
    await settle();
    expect(primary.disabled).toBe(false);

    dialog.cancel();
    await expect(promise).resolves.toBeNull();
  });

  it('Escape cancels at document level', async () => {
    const promise = open();
    await settle();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    await expect(promise).resolves.toBeNull();
    expect(dialog.current()).toBeNull();
  });
});
