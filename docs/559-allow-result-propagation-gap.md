# #559 Allow result propagation gap — findings only

**Status: pending Analysis/Meta decision. No Client behaviour change, polling, stream patch or accepted-history mutation is included.**

## Observed flow today

1. An accepted assistant message carries an `action` part (`open`). The owner clicks **Allow**.
2. The Client records `allow_intent` with `POST /chat/threads/{conversation_id}/actions/{action_id}/allow`.
   The 200 response returns the frozen Service request plus its ordinary `Idempotency-Key`.
3. The Client calls the existing Service endpoint directly:
   - VTO: `POST /vto/generations` → 202 `{ generation_id, outfit_id }`;
   - wardrobe add: `POST /wardrobe/upload` with `{ source_image_id }` → 202 `{ add_id }`.
4. The Client records the accepted effect with `POST .../actions/{action_id}/submitted` (`{ effect_id }`), then re-reads accepted history.
5. Accepted history now contains the same `action` part with `state: "submitted"`. The card renders
   “AnyWear accepted this request (effect ID: …). It will finish or fail on its own.”

After step 5 nothing in the Client reads a Service effect outcome into the conversation:
the accepted `MessageView` DTO has no result field or result part, the `action` part has only
`action_id`, `kind`, `state`, `disclosed_cost` and `summary`, and `submitted` is the terminal
Agent transition. There is no graph resume, tool-result callback or Agent transition that
produces a later accepted turn. The generation completes only in Service-owned records
(VTO generation / wardrobe-add task); it never appears in chat.

Two further observations from the approved v1.1 contract:

- The action part has no `effect_id`; the Client knows the id only from its own `submitted`
  response and a local card state. A reload/remount loses it, so even a Client-only lookup
  would first need an Agent-supplied effect id (or another owner-scoped lookup key).
- Wardrobe add has no Service status/read route (the worker creates the item later). VTO has
  existing owner-scoped generation list reads; those are not a chat projection and have no
  accepted-history identity.

## Options (none implemented; no graph interrupt is required for any)

| Option | Feasibility | Contract impact / approval |
| --- | --- | --- |
| Client-only ephemeral status/result: retain `effect_id` locally, poll existing Service VTO reads (and add a Service read route for wardrobe add) and render a non-history status card | Medium; no accepted-history change. Reload/reconnect needs the effect id and a new owner-scoped read for wardrobe add | New DTO field (`effect_id` or lookup key) or local persistence + Service read; accepted history stays unchanged. Needs Meta/Analysis decision; not an existing endpoint today |
| Agent appends a new accepted result turn through the official checkpoint APIs after the Service effect settles (text/image, or a new result part) | Medium; graph stays read-only; needs an Agent-owned projector/worker and pointer publication | New accepted message/part/state and API contract; Meta/Analysis approval required. No graph interrupts |
| Service → Agent terminal-effect event (queue/webhook/outbox) then Agent appends the accepted result turn | Largest; needs cross-service event transport and idempotent projection | New cross-repo contract/schema/infrastructure; Meta approval required |
| Client link to the existing Service effect surface (e.g. Try-ons) using the effect id | Small UI-only affordance, not a chat generation result; reload still needs the effect id | Still needs the Agent DTO to expose the effect id (or another key); no chat history change |
| Agent read projection: `GET` status by action/effect id returned as a non-history view | Medium; client renders an ephemeral status | New Agent API and DTO; Meta/Analysis approval required |

The approved #559 design deliberately removed graph resume/tool-result callbacks and made
the API-level card transitions terminal. Any way to show the generation result in the
conversation therefore changes the approved contract (or adds a new read surface), so it is
returned to Analysis/Meta rather than patched in the Client.

`src/lib/chat/allow-result-gap.test.ts` records the current contract limit as a diagnostic
test and one skipped reproduction pending that decision.
