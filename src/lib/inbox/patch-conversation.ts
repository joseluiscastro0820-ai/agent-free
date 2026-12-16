import type { Conversation } from "@/types";

/**
 * Patches one conversation by id. Returns `prev` (same array ref → no
 * re-render) when the id is not in the list or every patched field is
 * already equal (Object.is). Otherwise returns a copy with only that row
 * replaced; all other rows keep their object identity (memoized rows skip).
 */
export function patchConversationById(
  prev: Conversation[],
  id: string,
  patch: Partial<Conversation> | ((c: Conversation) => Partial<Conversation> | null),
): Conversation[] {
  const i = prev.findIndex((c) => c.id === id);
  if (i < 0) return prev;
  const current = prev[i];
  const p = typeof patch === "function" ? patch(current) : patch;
  if (!p) return prev;
  let changed = false;
  for (const k of Object.keys(p) as (keyof Conversation)[]) {
    if (!Object.is(current[k], p[k])) {
      changed = true;
      break;
    }
  }
  if (!changed) return prev;
  const next = prev.slice();
  next[i] = { ...current, ...p };
  return next;
}
