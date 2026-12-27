'use client';

import { createContext, useContext, type ReactNode } from 'react';

export type ContractVersion = number | 'unknown';

const ContractVersionContext = createContext<ContractVersion>('unknown');

export function ContractVersionProvider({
  version,
  children,
}: {
  version: ContractVersion;
  children: ReactNode;
}) {
  return (
    <ContractVersionContext.Provider value={version}>
      {children}
    </ContractVersionContext.Provider>
  );
}

export function useContractVersion(): ContractVersion {
  return useContext(ContractVersionContext);
}
