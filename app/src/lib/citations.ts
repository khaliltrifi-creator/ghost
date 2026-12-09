/**
 * Some models (GPT with web search) write citation tokens in private-use characters, like
 * "\ue200cite\ue202turn5view2\ue201", that point at nothing we have. They showed as boxes and "citeturn…" in the
 * reply (Owner, 9 Dec 2026, KHA-74); drop them, with the space before them.
 */
export function withoutCiteTokens(text: string): string {
  if (!/[\ue200-\ue2ff]/.test(text)) return text
  return text.replace(/[ \t]*\ue200[^\ue201\n]*(?:\ue201|$)/gm, '').replace(/[\ue200-\ue2ff]/g, '')
}
