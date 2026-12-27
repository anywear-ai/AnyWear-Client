// The three root-only native proposal tools. The Agent suppresses their calls
// and acknowledgements from public DTO/SSE, but the Client keeps this exact
// reserved-name defense so a malformed or older relay can never show their
// arguments/results as ordinary tool UI.

export const RESERVED_PROPOSAL_TOOL_NAMES = [
  'anywear_propose_vto_outfit',
  'anywear_propose_vto_items',
  'anywear_propose_wardrobe_add_item',
] as const;

export type ReservedProposalToolName = (typeof RESERVED_PROPOSAL_TOOL_NAMES)[number];

const RESERVED_PROPOSAL_TOOL_SET: ReadonlySet<string> = new Set(RESERVED_PROPOSAL_TOOL_NAMES);

export function isReservedProposalToolName(name: string): boolean {
  return RESERVED_PROPOSAL_TOOL_SET.has(name);
}
