import { useCallback, useState } from 'react';

/** The set of ticked item ids for a list screen. */
export function useMultiSelect() {
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const toggle = useCallback((id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const clear = useCallback(() => setSelected(new Set()), []);

  const selectAll = useCallback((ids: string[]) => setSelected(new Set(ids)), []);

  return { selected, count: selected.size, toggle, clear, selectAll };
}
