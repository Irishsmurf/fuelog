import type { JSX } from 'react';

export interface OwnershipPaceItem {
  key: string;
  label: string;
  amount: number;
}

/** Compact 3-column Per Month / Per Quarter / Per Year ownership run-rate tiles. */
export default function OwnershipPaceStrip({
  items,
  currencySymbol,
}: {
  items: ReadonlyArray<OwnershipPaceItem>;
  currencySymbol: string;
}): JSX.Element {
  return (
    <div className="grid grid-cols-3 gap-2">
      {items.map((item) => (
        <div
          key={item.key}
          className="rounded-xl bg-gray-50/80 dark:bg-gray-900/40 border border-gray-200/70 dark:border-gray-700/50 px-2 py-2 text-center min-w-0"
        >
          <p className="text-[10px] font-medium uppercase tracking-wider text-gray-700 dark:text-gray-400 truncate">
            {item.label}
          </p>
          <p className="text-sm sm:text-base font-semibold fuel-numeral text-gray-900 dark:text-gray-100 mt-0.5 truncate">
            {currencySymbol}
            {item.amount.toFixed(2)}
          </p>
        </div>
      ))}
    </div>
  );
}
