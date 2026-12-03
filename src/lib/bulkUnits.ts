// Adding many rooms / flats at once: the owner describes groups ("30 rooms of 2-Sharing starting at 101"),
// and these helpers turn that into the individual room numbers and check them.

export interface Batch {
  key: string;
  unitType: string;
  count: string;
  prefix: string;
  start: string;
  rent: string;
  furnishing: string;
}

/** Most rooms / flats that can be created in one go. */
export const MAX_BULK_TOTAL = 1000;

let nextKey = 0;
export const emptyBatch = (): Batch => ({ key: `b${++nextKey}`, unitType: '', count: '', prefix: '', start: '', rent: '', furnishing: 'Unfurnished' });

/** "R" + 101, count 3 -> R101, R102, R103. A start such as "001" keeps its zero padding (001, 002, ...). */
export function batchNumbers(b: Batch): string[] {
  const count = parseInt(b.count, 10);
  const startText = b.start.trim();
  const start = parseInt(startText, 10);
  if (!count || count < 1 || count > MAX_BULK_TOTAL || isNaN(start)) return [];
  const width = /^0\d+$/.test(startText) ? startText.length : 0;
  const prefix = b.prefix.trim();
  return Array.from({ length: count }, (_, i) => `${prefix}${String(start + i).padStart(width, '0')}`);
}

export type BatchErrors = Partial<Record<'unitType' | 'count' | 'start' | 'rent', string>>;

export function validateBatch(b: Batch): BatchErrors {
  const e: BatchErrors = {};
  if (!b.unitType) e.unitType = 'Select a type';
  const count = parseInt(b.count, 10);
  if (!count || count < 1) e.count = 'Enter how many';
  else if (count > MAX_BULK_TOTAL) e.count = `At most ${MAX_BULK_TOTAL}`;
  if (!/^\d{1,6}$/.test(b.start.trim())) e.start = 'Enter a starting number';
  if (!b.rent.trim() || isNaN(Number(b.rent)) || Number(b.rent) < 0) e.rent = 'Enter the rent';
  return e;
}

/** First room number used by two groups (or twice in one), or null. Compared ignoring upper / lower case. */
export function findRepeatedNumber(batches: Batch[]): string | null {
  const seen = new Set<string>();
  for (const b of batches) {
    for (const n of batchNumbers(b)) {
      const k = n.toLowerCase();
      if (seen.has(k)) return n;
      seen.add(k);
    }
  }
  return null;
}
