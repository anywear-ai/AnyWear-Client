# Structured proposals and O7 task activity capabilities

This Client is the version-28 consumer of the accepted structured-proposal and
O7 task-activity amendments (AnyWear #559). The wire additions are additive;
the existing durable-checkpoint protocol and floor tuple stay unchanged.

## Mixed-fleet capability gates

| Agent capability | New Client behavior |
| --- | --- |
| `structured_proposals: {version: 1, min_client_version: 28}` is present and usable | Normal Stylist chat; accepted action cards render only from accepted `ActionPart` records through `anywear.action`. |
| `structured_proposals` is missing, malformed or another version | **Unavailable** notice; no chat composer and no old fenced-JSON path. |
| `structured_proposals.min_client_version` is above this compiled Client | **Update required** notice with Check again. |
| `task_activity` is present and usable | Accepted `TaskCardPart.tool_activity` and live additive `task_activity` SSE rows may render inside the existing TaskCard. |
| `task_activity` is missing, malformed, another version or above this Client | Chat remains available; TaskCards keep the existing summary-only fallback and live activity is ignored. |

An old Client talking to a new Agent simply ignores `structured_proposals`,
`task_activity` and accepted `tool_activity`; the Agent suppresses proposal
records for old Clients. The new Client refuses an old fence-producing Agent
that lacks positive `structured_proposals` rather than parsing fences.

## Structured-proposal defense

Accepted cards come only from accepted `ActionPart` records. There is no
optimistic card or fence parser. The three exact reserved proposal tool names
(`anywear_propose_vto_outfit`, `anywear_propose_vto_items`,
`anywear_propose_wardrobe_add_item`) and their matched acknowledgements or
errors are suppressed before accepted mapping and live tool-event conversion;
unknown ordinary tools keep their prior `ToolFallback` UI. A malformed or
reserved action-shaped tool call renders an explicit, non-null unavailable
element and never falls back to generic tool arguments/results or null.
Malformed proposals produce zero cards, no error notice and no new copy.

## O7 compact tool activity

The accepted `TaskCardPart.tool_activity` envelope is version 1 with terminal
`done`/`failed` entries (`query_wardrobe` or `get_weather` only), required
boolean `truncated`, optional boolean `incomplete`, and no arguments, results, prose, reasoning,
namespace or checkpoint ids. Its preflight caps are 16 entries per task, 64
per reply and about 8 KiB; malformed or over-cap envelopes are omitted and the
task summary stays visible. Live `task_activity` rows are validated, deduped
by `activity_id` and ordered by `order`; they are consumed only with the
positive capability and live only in ephemeral overlay state. Snapshot,
terminal, Stop, disconnect, crash, timeout and reload clear that overlay; the
accepted artifact then supplies the same rows by `task_id`/`activity_id`.
No arguments, results, child reasoning or full transcript are carried.

Public Stop and SSE semantics are unchanged. The Agent owns the contract's A2
cross-replica Stop control and durable marker; this Client adds no durable
marker or new terminal status.
