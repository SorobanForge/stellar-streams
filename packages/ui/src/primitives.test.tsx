import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  Alert,
  Button,
  Card,
  Modal,
  FormField,
  Input,
  NumberInput,
  ProgressBar,
  Select,
  Skeleton,
  Spinner,
  StatusBadge,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  type AlertTone,
} from './primitives';
import { cn } from './utils';

describe('cn', () => {
  it('merges conflicting classes and keeps the last value', () => {
    expect(cn('p-4', 'p-8', 'text-red-500', 'text-blue-500')).toBe('p-8 text-blue-500');
  });

  it('accepts custom className overrides', () => {
    expect(cn('rounded', 'custom-class')).toContain('custom-class');
  });
});

describe('Button', () => {
  it('supports custom className and click interaction', () => {
    const onClick = vi.fn();
    render(
      <Button className="custom-button" onClick={onClick}>
        Click me
      </Button>,
    );

    const button = screen.getByRole('button', { name: 'Click me' });
    expect(button.classList.contains('custom-button')).toBe(true);
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe('Input', () => {
  it('renders label and error state', () => {
    render(<Input label="Recipient" aria-invalid error="Must be a valid address." />);

    const input = screen.getByRole('textbox', { name: 'Recipient' });
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Must be a valid address.').textContent).toBe(
      'Must be a valid address.',
    );
  });
});

describe('FormField', () => {
  it('associates the label and wires hint and error descriptions to the input', () => {
    render(
      <FormField
        label="Recipient"
        id="recipient"
        hint="Starts with G."
        error="Enter a valid address."
      >
        {(props) => <Input {...props} />}
      </FormField>,
    );

    const input = screen.getByLabelText('Recipient');
    expect(input.id).toBe('recipient');
    expect(input.getAttribute('aria-describedby')).toBe('recipient-hint recipient-error');
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('Starts with G.').id).toBe('recipient-hint');

    const alert = screen.getByRole('alert');
    expect(alert.id).toBe('recipient-error');
    expect(alert.textContent).toBe('Enter a valid address.');
  });

  it('works with Select through the render prop', () => {
    render(
      <FormField label="Network" id="network" hint="Choose a network." error="Required.">
        {(props) => <Select {...props} options={[{ value: 'testnet', label: 'Testnet' }]} />}
      </FormField>,
    );

    const select = screen.getByRole('combobox', { name: 'Network' });
    expect(select.id).toBe('network');
    expect(select.getAttribute('aria-describedby')).toBe('network-hint network-error');
    expect(select.getAttribute('aria-invalid')).toBe('true');
  });

  it('works with a custom child through the render prop', () => {
    render(
      <FormField label="Memo" id="memo" hint="Optional" error="Too long.">
        {(props) => <textarea {...props} />}
      </FormField>,
    );

    const field = screen.getByLabelText('Memo');
    expect(field.tagName).toBe('TEXTAREA');
    expect(field.id).toBe('memo');
    expect(field.getAttribute('aria-describedby')).toBe('memo-hint memo-error');
  });

  it('announces the error when it appears', () => {
    const { rerender } = render(
      <FormField label="Amount" id="amount">
        <Input />
      </FormField>,
    );
    expect(screen.queryByRole('alert')).toBeNull();

    rerender(
      <FormField label="Amount" id="amount" error="Amount is required.">
        <Input />
      </FormField>,
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('Amount is required.');
    expect(screen.getByLabelText('Amount').getAttribute('aria-describedby')).toBe('amount-error');
  });
});

describe('NumberInput', () => {
  it('sets inputMode decimal and a text input type', () => {
    render(<NumberInput label="Amount" />);
    const input = screen.getByRole('textbox', { name: 'Amount' });
    expect(input.getAttribute('inputmode')).toBe('decimal');
    expect(input.getAttribute('type')).toBe('text');
  });

  it('keeps large raw strings unchanged instead of converting to a float', () => {
    const onValueChange = vi.fn();
    render(<NumberInput label="Amount" onValueChange={onValueChange} />);
    const input = screen.getByRole('textbox', { name: 'Amount' });

    fireEvent.change(input, { target: { value: '123456789012345678901234567890' } });

    expect(onValueChange).toHaveBeenCalledWith('123456789012345678901234567890');
    expect((input as HTMLInputElement).value).toBe('123456789012345678901234567890');
  });

  it('accepts a value with exactly 7 decimal places', () => {
    const onValueChange = vi.fn();
    render(<NumberInput label="Amount" decimals={7} onValueChange={onValueChange} />);
    const input = screen.getByRole('textbox', { name: 'Amount' });

    fireEvent.change(input, { target: { value: '1.1234567' } });

    expect(onValueChange).toHaveBeenCalledWith('1.1234567');
  });

  it('truncates an over-precise value to the token decimals', () => {
    const onValueChange = vi.fn();
    render(<NumberInput label="Amount" decimals={7} onValueChange={onValueChange} />);
    const input = screen.getByRole('textbox', { name: 'Amount' });

    fireEvent.change(input, { target: { value: '1.123456789' } });

    expect(onValueChange).toHaveBeenCalledWith('1.1234567');
    expect((input as HTMLInputElement).value).toBe('1.1234567');
  });

  it('sanitises pasted text and rejects a second decimal separator', () => {
    const onValueChange = vi.fn();
    render(<NumberInput label="Amount" decimals={2} onValueChange={onValueChange} />);
    const input = screen.getByRole('textbox', { name: 'Amount' });

    fireEvent.change(input, { target: { value: '  0012.3.4x ' } });

    expect(onValueChange).toHaveBeenCalledWith('12.34');
    expect((input as HTMLInputElement).value).toBe('12.34');
  });

  it('normalises leading zeros', () => {
    render(<NumberInput label="Amount" defaultValue="000" />);
    const input = screen.getByRole('textbox', { name: 'Amount' });

    expect((input as HTMLInputElement).value).toBe('0');

    fireEvent.change(input, { target: { value: '007' } });
    expect((input as HTMLInputElement).value).toBe('7');
  });
});

describe('Spinner', () => {
  it('is decorative and hidden from assistive technology by default', () => {
    render(<Spinner />);
    const spinner = document.querySelector('span');
    expect(spinner?.getAttribute('aria-hidden')).toBe('true');
    expect(spinner?.getAttribute('role')).toBeNull();
  });

  it('exposes a status role with the supplied label', () => {
    render(<Spinner label="Signing transaction" />);
    const spinner = screen.getByRole('status', { name: 'Signing transaction' });
    expect(spinner.getAttribute('aria-hidden')).toBeNull();
  });

  it('supports the size scale and inherits the current colour', () => {
    const { container } = render(
      <div>
        <Spinner size="sm" />
        <Spinner size="md" />
        <Spinner size="lg" />
      </div>,
    );
    const [sm, md, lg] = Array.from(container.querySelectorAll('span'));

    expect(sm.classList.contains('h-3')).toBe(true);
    expect(md.classList.contains('h-5')).toBe(true);
    expect(lg.classList.contains('h-8')).toBe(true);
    expect(sm.classList.contains('border-current')).toBe(true);
  });

  it('stops spinning when the user prefers reduced motion', () => {
    render(<Spinner />);
    expect(document.querySelector('span')?.classList.contains('motion-reduce:animate-none')).toBe(
      true,
    );
  });
});

describe('Select', () => {
  const networkOptions = [
    { value: 'local', label: 'Local' },
    { value: 'testnet', label: 'Testnet' },
    { value: 'mainnet', label: 'Mainnet' },
  ];

  it('renders an accessible label, selected value, and disabled state', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <Select label="Network" options={networkOptions} value="testnet" onChange={onChange} />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Network' });
    expect(trigger.textContent).toContain('Testnet');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.className).toContain('focus:ring-2');
    expect(trigger.className).toContain('focus:border-purple-500');

    rerender(
      <Select
        label="Network"
        options={networkOptions}
        value="testnet"
        onChange={onChange}
        disabled
      />,
    );

    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(trigger);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('supports keyboard navigation with arrow keys, Enter, and Escape in jsdom', () => {
    const onChange = vi.fn();
    render(
      <Select
        label="Network"
        options={[
          { value: 'local', label: 'Local' },
          { value: 'testnet', label: 'Testnet', disabled: true },
          { value: 'mainnet', label: 'Mainnet' },
        ]}
        value="local"
        onChange={onChange}
      />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Network' });
    trigger.focus();

    // ArrowDown opens the listbox on the selected option, then another ArrowDown skips disabled 'testnet'.
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeDefined();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(trigger.getAttribute('aria-activedescendant')).toBe('network-option-2');

    // Escape closes without firing onChange and keeps focus on trigger.
    fireEvent.keyDown(trigger, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);

    // Re-open with ArrowUp, wrap to 'mainnet' (skipping disabled 'testnet'), and confirm.
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('mainnet');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('renders error styling matching Input', () => {
    render(
      <Select label="Token" options={[{ value: 'xlm', label: 'XLM' }]} error="Select a token." />,
    );

    const trigger = screen.getByRole('combobox', { name: 'Token' });
    expect(trigger.getAttribute('aria-invalid')).toBe('true');
    expect(trigger.className).toContain('border-rose-500/50');
    expect(screen.getByRole('alert').textContent).toBe('Select a token.');
  });
});

describe('Card', () => {
  it('accepts a custom className', () => {
    render(<Card className="custom-card">Body</Card>);
    expect(screen.getByText('Body').classList.contains('custom-card')).toBe(true);
  });
});

describe('Modal', () => {
  it('labels the dialog, traps focus, handles Escape, and restores trigger focus', () => {
    function ModalHarness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Open dialog
          </button>
          <Modal open={open} onOpenChange={setOpen} title="Review transaction">
            <button type="button">First action</button>
            <button type="button">Last action</button>
          </Modal>
        </>
      );
    }

    render(<ModalHarness />);

    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Review transaction' });
    const firstAction = screen.getByRole('button', { name: 'First action' });
    const lastAction = screen.getByRole('button', { name: 'Last action' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(firstAction);

    fireEvent.keyDown(firstAction, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(lastAction);
    fireEvent.keyDown(lastAction, { key: 'Tab' });
    expect(document.activeElement).toBe(firstAction);

    fireEvent.keyDown(firstAction, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe('Modal focus trap', () => {
  function Harness({ children }: { children: React.ReactNode }) {
    const [open, setOpen] = React.useState(false);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open dialog
        </button>
        <Modal open={open} onOpenChange={setOpen} title="Focus trap">
          {children}
        </Modal>
      </>
    );
  }

  function openModal() {
    const trigger = screen.getByRole('button', { name: 'Open dialog' });
    trigger.focus();
    fireEvent.click(trigger);
    return trigger;
  }

  it('wraps Tab from the last element back to the first', () => {
    render(
      <Harness>
        <button type="button">One</button>
        <input aria-label="Two" />
        <button type="button">Three</button>
      </Harness>,
    );
    openModal();

    const first = screen.getByRole('button', { name: 'One' });
    const last = screen.getByRole('button', { name: 'Three' });
    expect(document.activeElement).toBe(first);

    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('pulls focus back inside when something outside receives it', () => {
    render(
      <Harness>
        <button type="button">Inside</button>
      </Harness>,
    );
    const trigger = openModal();

    trigger.focus();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Inside' }));
  });

  it('closes on Escape and restores focus to the trigger', () => {
    render(
      <Harness>
        <button type="button">Confirm</button>
        <button type="button">Cancel</button>
      </Harness>,
    );
    const trigger = openModal();

    fireEvent.keyDown(screen.getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps focus on the only focusable element in either Tab direction', () => {
    render(
      <Harness>
        <p>Nothing else here is focusable.</p>
        <button type="button">Only action</button>
      </Harness>,
    );
    const trigger = openModal();

    const only = screen.getByRole('button', { name: 'Only action' });
    expect(document.activeElement).toBe(only);

    fireEvent.keyDown(only, { key: 'Tab' });
    expect(document.activeElement).toBe(only);
    fireEvent.keyDown(only, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(only);

    fireEvent.keyDown(only, { key: 'Escape' });
    expect(document.activeElement).toBe(trigger);
  });
});

describe('StatusBadge', () => {
  it.each([
    ['scheduled', 'Scheduled'],
    ['streaming', 'Streaming'],
    ['completed', 'Completed'],
    ['cancelled', 'Cancelled'],
    ['paused', 'Paused'],
  ] as const)('renders the %s status with its label', (status, label) => {
    render(<StatusBadge status={status} />);
    const badge = screen.getByText(label);
    expect(badge.getAttribute('data-status')).toBe(status);
  });

  it('gives every known status a distinct colour recipe', () => {
    const statuses = ['scheduled', 'streaming', 'completed', 'cancelled', 'paused'] as const;
    const { container } = render(
      <>
        {statuses.map((status) => (
          <StatusBadge key={status} status={status} />
        ))}
      </>,
    );
    const colours = new Set(
      Array.from(container.querySelectorAll('span')).map((badge) => badge.className),
    );
    expect(colours.size).toBe(statuses.length);
  });

  it.each(['expired', 'constructor', 'toString'])('falls back for the %s status', (status) => {
    render(<StatusBadge status={status} />);
    const badge = screen.getByText('Unknown');
    expect(badge.getAttribute('data-status')).toBe('unknown');
    expect(badge.className).toContain('text-muted-foreground');
  });

  it('accepts a custom className', () => {
    render(<StatusBadge status="streaming" className="custom-badge" />);
    expect(screen.getByText('Streaming').classList.contains('custom-badge')).toBe(true);
  });
});

describe('ProgressBar', () => {
  it.each([
    [0, '0'],
    [50, '50'],
    [100, '100'],
  ] as const)('renders %i as a determinate bar', (value, expected) => {
    render(<ProgressBar value={value} label="Vested" />);
    const bar = screen.getByRole('progressbar', { name: 'Vested' });
    expect(bar.getAttribute('aria-valuenow')).toBe(expected);
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('100');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe(`${expected}%`);
  });

  it('clamps values outside 0-100', () => {
    const { unmount } = render(<ProgressBar value={150} label="Over" />);
    expect(screen.getByRole('progressbar', { name: 'Over' }).getAttribute('aria-valuenow')).toBe(
      '100',
    );
    unmount();

    render(<ProgressBar value={-20} label="Under" />);
    const bar = screen.getByRole('progressbar', { name: 'Under' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('0%');
  });

  it('renders an indeterminate state for NaN', () => {
    render(<ProgressBar value={Number.NaN} label="Vested" />);
    const bar = screen.getByRole('progressbar', { name: 'Vested' });
    expect(bar.hasAttribute('aria-valuenow')).toBe(false);
    expect(bar.getAttribute('aria-valuetext')).toBe('Indeterminate');
    expect(bar.hasAttribute('data-indeterminate')).toBe(true);
  });
});

describe('Skeleton', () => {
  it('renders a pulsing, reduced-motion-safe placeholder', () => {
    render(<Skeleton width={120} height="1rem" rounded="full" data-testid="skeleton" />);
    const skeleton = screen.getByTestId('skeleton');
    expect(skeleton.getAttribute('aria-hidden')).toBe('true');
    expect(skeleton.className).toContain('animate-pulse');
    expect(skeleton.className).toContain('motion-reduce:animate-none');
    expect(skeleton.className).toContain('rounded-full');
    expect(skeleton.style.width).toBe('120px');
    expect(skeleton.style.height).toBe('1rem');
  });
});

describe('Alert', () => {
  it.each([
    ['info', 'status'],
    ['success', 'status'],
    ['warning', 'status'],
    ['error', 'alert'],
  ] as const)('renders the %s tone with role=%s', (tone, role) => {
    render(
      <Alert tone={tone as AlertTone} title={`${tone} title`}>
        {tone} message
      </Alert>,
    );
    const alert = screen.getByRole(role);
    expect(alert.textContent).toContain(`${tone} title`);
    expect(alert.textContent).toContain(`${tone} message`);
    expect(alert.querySelector('svg')).not.toBeNull();
  });

  it('calls onDismiss when the dismiss button is clicked', () => {
    const onDismiss = vi.fn();
    render(
      <Alert tone="error" title="Transaction failed" onDismiss={onDismiss}>
        Try again.
      </Alert>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('omits the dismiss button when no handler is supplied', () => {
    render(<Alert tone="info">Nothing to dismiss.</Alert>);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('Tabs', () => {
  it('moves focus and selection with arrow keys, wrapping around enabled tabs', () => {
    render(
      <Tabs defaultValue="active">
        <TabsList aria-label="Stream status">
          <TabsTrigger value="active">Active</TabsTrigger>
          <TabsTrigger value="paused" disabled>
            Paused
          </TabsTrigger>
          <TabsTrigger value="completed">Completed</TabsTrigger>
        </TabsList>
        <TabsContent value="active">Active streams</TabsContent>
        <TabsContent value="paused">Paused streams</TabsContent>
        <TabsContent value="completed">Completed streams</TabsContent>
      </Tabs>,
    );

    const activeTab = screen.getByRole('tab', { name: 'Active' });
    const completedTab = screen.getByRole('tab', { name: 'Completed' });
    expect(activeTab.getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tabpanel').textContent).toBe('Active streams');

    fireEvent.keyDown(activeTab, { key: 'ArrowRight' });

    expect(document.activeElement).toBe(completedTab);
    expect(completedTab.getAttribute('aria-selected')).toBe('true');
    expect(activeTab.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByRole('tabpanel').textContent).toBe('Completed streams');

    fireEvent.keyDown(completedTab, { key: 'ArrowRight' });

    expect(document.activeElement).toBe(activeTab);
    expect(activeTab.getAttribute('aria-selected')).toBe('true');
  });

  it('supports controlled selection and reports requested values', () => {
    const onValueChange = vi.fn();
    const { rerender } = render(
      <Tabs value="active" onValueChange={onValueChange}>
        <TabsList aria-label="Stream status">
          <TabsTrigger value="active">Active</TabsTrigger>
          <TabsTrigger value="completed">Completed</TabsTrigger>
        </TabsList>
        <TabsContent value="active">Active streams</TabsContent>
        <TabsContent value="completed">Completed streams</TabsContent>
      </Tabs>,
    );

    const completedTab = screen.getByRole('tab', { name: 'Completed' });
    fireEvent.focus(completedTab);
    fireEvent.click(completedTab);
    expect(onValueChange).toHaveBeenCalledWith('completed');
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('tabpanel').textContent).toBe('Active streams');

    rerender(
      <Tabs value="completed" onValueChange={onValueChange}>
        <TabsList aria-label="Stream status">
          <TabsTrigger value="active">Active</TabsTrigger>
          <TabsTrigger value="completed">Completed</TabsTrigger>
        </TabsList>
        <TabsContent value="active">Active streams</TabsContent>
        <TabsContent value="completed">Completed streams</TabsContent>
      </Tabs>,
    );
    expect(screen.getByRole('tabpanel').textContent).toBe('Completed streams');
  });
});
