import type { ContentBlock, Message } from "./types.ts";

/** Rough character-count estimate of a single content block. */
function blockChars(block: ContentBlock): number {
  switch (block.type) {
    case "text":
      return block.text.length;
    case "tool_use":
      // name + serialized input
      try {
        return block.name.length + JSON.stringify(block.input ?? "").length;
      } catch {
        return block.name.length;
      }
    case "tool_result":
      return block.content.length;
    default:
      return 0;
  }
}

/** Estimate total character size of a conversation. */
export function estimateChars(messages: Message[]): number {
  let total = 0;
  for (const msg of messages) {
    for (const block of msg.content) {
      total += blockChars(block);
    }
  }
  return total;
}

const TRUNCATION_NOTICE = "[older tool result elided to save context]";

/**
 * Context compaction. When the conversation grows past `maxChars`, collapse the
 * content of older `tool_result` blocks (which are usually the bulkiest part)
 * into a short notice. Always keeps the first user message untouched and keeps
 * the most recent `keepRecent` messages fully intact.
 *
 * Returns a new array; never mutates the input.
 */
export function compactMessages(
  messages: Message[],
  maxChars: number,
  keepRecent = 6,
): Message[] {
  if (estimateChars(messages) <= maxChars) return messages;

  // Index boundaries we must never collapse: first message + the tail window.
  const protectedTailStart = Math.max(1, messages.length - keepRecent);

  const out: Message[] = messages.map((msg, idx) => {
    const isProtected = idx === 0 || idx >= protectedTailStart;
    if (isProtected) return msg;

    let changed = false;
    const content = msg.content.map((block): ContentBlock => {
      if (block.type === "tool_result" && block.content !== TRUNCATION_NOTICE) {
        changed = true;
        return { ...block, content: TRUNCATION_NOTICE };
      }
      return block;
    });
    return changed ? { role: msg.role, content } : msg;
  });

  return out;
}
