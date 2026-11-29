// src/components/FinancialTab.tsx
// Thin entry wrapper delegating to the Unified Financial Module (7 tabs + single source of truth)

import React from 'react';
import { UnifiedFinancialModule, UnifiedFinancialModuleProps } from './financial/UnifiedFinancialModule';

const FinancialTab: React.FC<UnifiedFinancialModuleProps> = (props) => {
  return <UnifiedFinancialModule {...props} />;
};

export default FinancialTab;
