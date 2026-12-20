import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { InlineCode, middleTruncate } from './InlineCode';

const CONTRACT_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

describe('InlineCode', () => {
  it('shows a short value as is, monospaced, with it as the title', () => {
    const { container } = render(<InlineCode value="CABC123" />);
    const code = container.querySelector('code')!;

    expect(code.textContent).toBe('CABC123');
    expect(code.getAttribute('title')).toBe('CABC123');
    expect(code.className).toContain('font-mono');
    // Nothing was cut, so there is no separate accessible name.
    expect(code.getAttribute('aria-label')).toBeNull();
  });

  it('shortens a long value in the middle and keeps the whole of it in title and aria-label', () => {
    const { container } = render(<InlineCode value={CONTRACT_ID} />);
    const code = container.querySelector('code')!;

    expect(code.textContent).toBe('CDLZFC3S…HHGCYSC');
    expect(code.textContent!.length).toBe(16);
    expect(code.getAttribute('title')).toBe(CONTRACT_ID);
    expect(code.getAttribute('aria-label')).toBe(CONTRACT_ID);
  });

  it('shows a placeholder, and no title, for an empty value', () => {
    const { container } = render(<InlineCode value="" />);
    const code = container.querySelector('code')!;

    expect(code.textContent).toBe('—');
    expect(code.getAttribute('title')).toBeNull();
    expect(container.firstElementChild!.getAttribute('data-empty')).toBe('true');
  });

  it('accepts a custom placeholder and length', () => {
    const { container, rerender } = render(<InlineCode value="" placeholder="Not deployed" />);
    expect(container.querySelector('code')!.textContent).toBe('Not deployed');

    rerender(<InlineCode value={CONTRACT_ID} maxLength={9} />);
    expect(container.querySelector('code')!.textContent).toBe('CDLZ…CYSC');
  });

  it('renders the trailing action after the value', () => {
    render(<InlineCode value={CONTRACT_ID} action={<button type="button">Copy</button>} />);

    const button = screen.getByRole('button', { name: 'Copy' });
    expect(button.previousElementSibling?.tagName).toBe('CODE');
  });
});

describe('middleTruncate', () => {
  it('keeps values within the limit and cuts longer ones to exactly the limit', () => {
    expect(middleTruncate('abcdef', 6)).toBe('abcdef');
    expect(middleTruncate('abcdefgh', 6)).toBe('abc…gh');
    expect(middleTruncate('abcdefgh', 2)).toBe('a…');
  });
});
