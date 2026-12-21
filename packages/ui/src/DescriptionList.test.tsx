import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DescriptionList } from './DescriptionList';

const ADDRESS = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFDAGORAC3LM2T2NY2424';

describe('DescriptionList', () => {
  it('renders each item as a term followed by its description', () => {
    const { container } = render(
      <DescriptionList
        items={[
          { label: 'Recipient', value: ADDRESS },
          { label: 'Status', value: <strong>Streaming</strong> },
        ]}
      />,
    );

    const terms = [...container.querySelectorAll('dt')].map((dt) => dt.textContent);
    const descriptions = [...container.querySelectorAll('dd')].map((dd) => dd.textContent);
    expect(container.querySelector('dl')).toBeTruthy();
    expect(terms).toEqual(['Recipient', 'Status']);
    expect(descriptions).toEqual([ADDRESS, 'Streaming']);
    // Each description directly follows its own term.
    for (const dt of container.querySelectorAll('dt')) {
      expect(dt.nextElementSibling?.tagName).toBe('DD');
    }
    expect(screen.getByText('Streaming').tagName).toBe('STRONG');
  });

  it('lets long values wrap inside their column without shrinking the label', () => {
    const { container } = render(<DescriptionList items={[{ label: 'Hash', value: ADDRESS }]} />);

    const dd = container.querySelector('dd')!;
    expect(dd.className).toContain('min-w-0');
    expect(dd.className).toContain('break-words');
    expect(container.querySelector('dt')!.className).toContain('shrink-0');
    expect(dd.parentElement!.className).toContain('minmax(0,1fr)');
  });

  it('stacks values under labels in the stacked layout', () => {
    const { container } = render(
      <DescriptionList layout="stacked" items={[{ label: 'Token', value: 'USDC' }]} />,
    );

    expect(container.querySelector('dd')!.parentElement!.className).not.toContain('grid-cols');
  });

  it('renders an empty list for no items', () => {
    const { container } = render(<DescriptionList items={[]} />);

    expect(container.querySelector('dl')!.children).toHaveLength(0);
  });
});
