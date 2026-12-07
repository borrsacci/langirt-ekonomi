import { useState } from 'react';
import { Segmented } from '../ui/kit';
import { BankScreen } from './Bank';
import { EstateScreen } from './Estate';

/** Emlak ve banka tek sekmede */
export function FinanceScreen() {
  const [v, setV] = useState<'estate' | 'bank'>('estate');
  return (
    <div className="pt-2">
      <Segmented value={v} onChange={setV} items={[['estate', 'Emlak'], ['bank', 'Banka']]} />
      {v === 'estate' ? <EstateScreen /> : <BankScreen />}
    </div>
  );
}
