import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Timeline, type TimelineItem } from './Timeline';

const items: TimelineItem[] = [
  { title: 'Created', description: 'Mar 1', state: 'done' },
  { title: 'Cliff reached', description: 'Apr 1', state: 'current' },
  { title: 'Fully vested', description: 'Dec 1', state: 'pending' },
];

describe('Timeline', () => {
  it('exposes the steps as an ordered list, in order', () => {
    render(<Timeline items={items} aria-label="Stream history" />);

    const list = screen.getByRole('list', { name: 'Stream history' });
    expect(list.tagName).toBe('OL');
    const steps = screen.getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toEqual([
      'Completed: CreatedMar 1',
      'Current: Cliff reachedApr 1',
      'Upcoming: Fully vestedDec 1',
    ]);
  });

  it('applies the classes and data-state of each state', () => {
    render(<Timeline items={items} />);
    const [done, current, pending] = screen.getAllByRole('listitem');
    const marker = (step: HTMLElement) => step.querySelector('[data-marker]')!.className;

    expect(done!.getAttribute('data-state')).toBe('done');
    expect(marker(done!)).toContain('bg-emerald-500');
    expect(current!.getAttribute('data-state')).toBe('current');
    expect(marker(current!)).toContain('border-purple-500');
    expect(pending!.getAttribute('data-state')).toBe('pending');
    expect(marker(pending!)).toContain('border-slate-700');
  });

  it('marks only the current step with aria-current', () => {
    render(<Timeline items={items} />);
    const steps = screen.getAllByRole('listitem');

    expect(steps.map((step) => step.getAttribute('aria-current'))).toEqual([null, 'step', null]);
  });

  it('omits the description when none is given', () => {
    render(<Timeline items={[{ title: 'Funded', state: 'done' }]} />);

    expect(screen.getByRole('listitem').querySelectorAll('p')).toHaveLength(1);
  });
});
