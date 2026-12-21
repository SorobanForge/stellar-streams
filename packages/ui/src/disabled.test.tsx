import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { Button, Input, NumberInput, Select, Tabs, TabsList, TabsTrigger } from './primitives';
import { DataTable, type DataTableColumn } from './DataTable';

type ActionHandler = (...args: unknown[]) => void;

interface DisabledCase {
  name: string;
  render: (onAction: ActionHandler) => React.ReactNode;
  control: () => HTMLElement;
  activate: () => void;
  expectDisabled: (control: HTMLElement) => void;
}

const networkOptions = [
  { value: 'testnet', label: 'Testnet' },
  { value: 'mainnet', label: 'Mainnet' },
];

interface TableRow {
  id: string;
  name: string;
}

const tableRows: TableRow[] = [
  { id: 'a', name: 'Alpha' },
  { id: 'b', name: 'Beta' },
];

const tableColumns: DataTableColumn<TableRow>[] = [
  {
    id: 'name',
    header: 'Name',
    cell: (row) => row.name,
    sortable: true,
    sortValue: (row) => row.name,
  },
];

const cases: DisabledCase[] = [
  {
    name: 'Button',
    render: (onAction) => (
      <Button disabled onClick={onAction}>
        Save
      </Button>
    ),
    control: () => screen.getByRole('button', { name: 'Save' }),
    activate: () => fireEvent.click(screen.getByRole('button', { name: 'Save' })),
    expectDisabled: (control) => {
      expect((control as HTMLButtonElement).disabled).toBe(true);
      expect(control.className).toContain('disabled:opacity-40');
    },
  },
  {
    name: 'Input',
    render: (onAction) => (
      <Input label="Recipient" disabled onChange={onAction} onClick={onAction} />
    ),
    control: () => screen.getByRole('textbox', { name: 'Recipient' }),
    activate: () => {
      const input = screen.getByRole('textbox', { name: 'Recipient' });
      fireEvent.click(input);
      fireEvent.change(input, { target: { value: 'GABC' } });
    },
    expectDisabled: (control) => {
      expect((control as HTMLInputElement).disabled).toBe(true);
      expect(control.getAttribute('aria-disabled')).toBe('true');
      expect(control.className).toContain('disabled:cursor-not-allowed');
      expect(control.className).toContain('disabled:opacity-40');
    },
  },
  {
    name: 'NumberInput',
    render: (onAction) => <NumberInput label="Amount" disabled onValueChange={onAction} />,
    control: () => screen.getByRole('textbox', { name: 'Amount' }),
    activate: () =>
      fireEvent.change(screen.getByRole('textbox', { name: 'Amount' }), {
        target: { value: '10' },
      }),
    expectDisabled: (control) => {
      expect((control as HTMLInputElement).disabled).toBe(true);
      expect(control.getAttribute('aria-disabled')).toBe('true');
      expect(control.className).toContain('disabled:cursor-not-allowed');
      expect(control.className).toContain('disabled:opacity-40');
    },
  },
  {
    name: 'Select',
    render: (onAction) => (
      <Select label="Network" options={networkOptions} disabled onChange={onAction} />
    ),
    control: () => screen.getByRole('combobox', { name: 'Network' }),
    activate: () => {
      const trigger = screen.getByRole('combobox', { name: 'Network' });
      fireEvent.click(trigger);
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    },
    expectDisabled: (control) => {
      expect((control as HTMLButtonElement).disabled).toBe(true);
      expect(control.getAttribute('aria-disabled')).toBe('true');
      expect(control.className).toContain('disabled:cursor-not-allowed');
      expect(control.className).toContain('disabled:opacity-40');
      expect(screen.queryByRole('listbox')).toBeNull();
    },
  },
  {
    name: 'TabsTrigger',
    render: (onAction) => (
      <Tabs defaultValue="overview" onValueChange={onAction}>
        <TabsList aria-label="Stream sections">
          <TabsTrigger value="overview" disabled>
            Overview
          </TabsTrigger>
          <TabsTrigger value="activity">Activity</TabsTrigger>
        </TabsList>
      </Tabs>
    ),
    control: () => screen.getByRole('tab', { name: 'Overview' }),
    activate: () => {
      const tab = screen.getByRole('tab', { name: 'Overview' });
      fireEvent.click(tab);
      fireEvent.keyDown(tab, { key: 'ArrowRight' });
    },
    expectDisabled: (control) => {
      expect((control as HTMLButtonElement).disabled).toBe(true);
      expect(control.className).toContain('disabled:pointer-events-none');
      expect(control.className).toContain('disabled:opacity-40');
    },
  },
  {
    name: 'DataTable',
    render: (onAction) => (
      <DataTable
        caption="Example rows"
        columns={tableColumns}
        rows={tableRows}
        getRowKey={(row) => row.id}
        disabled
        onSortChange={onAction}
      />
    ),
    control: () => screen.getByRole('table', { name: 'Example rows' }),
    activate: () => fireEvent.click(screen.getByRole('button', { name: 'Name' })),
    expectDisabled: (control) => {
      expect(control.getAttribute('aria-disabled')).toBe('true');
      const sortButton = screen.getByRole('button', { name: 'Name' });
      expect((sortButton as HTMLButtonElement).disabled).toBe(true);
      expect(sortButton.className).toContain('disabled:cursor-not-allowed');
      expect(sortButton.className).toContain('disabled:opacity-40');
      expect((control.parentElement as HTMLElement).getAttribute('aria-disabled')).toBe('true');
      expect(control.parentElement?.className).toContain('opacity-60');
    },
  },
];

describe('disabled primitives', () => {
  it.each(cases)(
    '$name exposes disabled semantics and ignores its handler',
    ({ render: renderCase, control, activate, expectDisabled }) => {
      const onAction = vi.fn<ActionHandler>();
      render(<>{renderCase(onAction)}</>);

      expectDisabled(control());
      activate();

      expect(onAction).not.toHaveBeenCalled();
    },
  );
});
