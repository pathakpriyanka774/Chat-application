import { create } from "zustand";

/** Messages picked in one chat or thread. `key` is the same as the composer's: convId or "t:<rootId>". */
export const useSelection = create(() => ({ key: null, ids: [] }));

export const clearSelection = () => useSelection.setState({ key: null, ids: [] });

export const isSelecting = (key) => useSelection.getState().key === key && useSelection.getState().ids.length > 0;

export function toggleSelected(key, id) {
  useSelection.setState((s) => {
    const ids = s.key === key ? s.ids : [];
    return { key, ids: ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id] };
  });
}

/** Deleted, unreadable and unsent messages have no actions, so they can't be picked. */
export const isSelectable = (m) => m.kind !== "system" && m.kind !== "call" && !m.deleted && !m.locked && !m.pending && !m.failed;
