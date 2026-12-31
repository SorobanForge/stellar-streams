import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ContractVersionProvider } from '../contract-version';
import { Footer } from './Footer';

describe('Footer contract version', () => {
  it('renders the version supplied by the server-side provider', () => {
    render(
      <ContractVersionProvider version={7}>
        <Footer />
      </ContractVersionProvider>,
    );

    expect(screen.getByText(/contract v7/)).toBeTruthy();
  });

  it('renders unknown when the version read is unavailable', () => {
    render(<Footer />);

    expect(screen.getByText(/contract vunknown/)).toBeTruthy();
  });
});
