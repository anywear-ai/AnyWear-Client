/**
 * The real turn-5 Retry-candidate SSE replay captured from the Beta E2E run
 * (the server answer to the denied gate): 59 reasoning deltas, both tool calls,
 * STATE_SNAPSHOT, MESSAGES_SNAPSHOT, the interrupt RUN_FINISHED and the
 * cancelled RUN_FINISHED. It is the replay that latches AG-UI pending
 * interrupts and then trips the duplicate-terminator validator (#528).
 *
 * Portable copy: real thread/run/approval/message ids are mapped onto the
 * StylistRetry test constants; expiry is normalized to a non-expiring test
 * value. All 83 events are otherwise the captured payload.
 */
const RAW: readonly Record<string, unknown>[] = [
  {
    "type": "RUN_STARTED",
    "runId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc#0",
    "metadata": {
      "anywear": {
        "seq": 105476,
        "attempt": 0
      }
    },
    "threadId": "11111111-1111-4111-8111-111111111111",
    "protocolVersion": "1.0"
  },
  {
    "type": "STEP_STARTED",
    "metadata": {
      "anywear": {
        "seq": 105477
      }
    },
    "stepName": "step-1"
  },
  {
    "type": "REASONING_START",
    "metadata": {
      "anywear": {
        "seq": 105478
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "role": "reasoning",
    "type": "REASONING_MESSAGE_START",
    "metadata": {
      "anywear": {
        "seq": 105479
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "The",
    "metadata": {
      "anywear": {
        "seq": 105480
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " user",
    "metadata": {
      "anywear": {
        "seq": 105481
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " wants",
    "metadata": {
      "anywear": {
        "seq": 105482
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " to",
    "metadata": {
      "anywear": {
        "seq": 105483
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " try",
    "metadata": {
      "anywear": {
        "seq": 105484
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " on",
    "metadata": {
      "anywear": {
        "seq": 105485
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " a",
    "metadata": {
      "anywear": {
        "seq": 105486
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " saved",
    "metadata": {
      "anywear": {
        "seq": 105487
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " Out",
    "metadata": {
      "anywear": {
        "seq": 105488
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "fit",
    "metadata": {
      "anywear": {
        "seq": 105489
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " named",
    "metadata": {
      "anywear": {
        "seq": 105490
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " \"",
    "metadata": {
      "anywear": {
        "seq": 105491
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "P",
    "metadata": {
      "anywear": {
        "seq": 105492
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "rada",
    "metadata": {
      "anywear": {
        "seq": 105493
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " Arg",
    "metadata": {
      "anywear": {
        "seq": 105494
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "yle",
    "metadata": {
      "anywear": {
        "seq": 105495
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " Short",
    "metadata": {
      "anywear": {
        "seq": 105496
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "-s",
    "metadata": {
      "anywear": {
        "seq": 105497
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "lee",
    "metadata": {
      "anywear": {
        "seq": 105498
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "ve",
    "metadata": {
      "anywear": {
        "seq": 105499
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " Kn",
    "metadata": {
      "anywear": {
        "seq": 105500
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "it",
    "metadata": {
      "anywear": {
        "seq": 105501
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " Swe",
    "metadata": {
      "anywear": {
        "seq": 105502
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "ater",
    "metadata": {
      "anywear": {
        "seq": 105503
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " outfit",
    "metadata": {
      "anywear": {
        "seq": 105504
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "\".",
    "metadata": {
      "anywear": {
        "seq": 105505
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " I",
    "metadata": {
      "anywear": {
        "seq": 105506
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " need",
    "metadata": {
      "anywear": {
        "seq": 105507
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " to",
    "metadata": {
      "anywear": {
        "seq": 105508
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " call",
    "metadata": {
      "anywear": {
        "seq": 105509
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " list",
    "metadata": {
      "anywear": {
        "seq": 105510
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "_t",
    "metadata": {
      "anywear": {
        "seq": 105511
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "ry",
    "metadata": {
      "anywear": {
        "seq": 105512
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "on",
    "metadata": {
      "anywear": {
        "seq": 105513
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "_c",
    "metadata": {
      "anywear": {
        "seq": 105514
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "andidates",
    "metadata": {
      "anywear": {
        "seq": 105515
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " with",
    "metadata": {
      "anywear": {
        "seq": 105516
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " kind",
    "metadata": {
      "anywear": {
        "seq": 105517
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " \"",
    "metadata": {
      "anywear": {
        "seq": 105518
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "out",
    "metadata": {
      "anywear": {
        "seq": 105519
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "f",
    "metadata": {
      "anywear": {
        "seq": 105520
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "its",
    "metadata": {
      "anywear": {
        "seq": 105521
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "\"",
    "metadata": {
      "anywear": {
        "seq": 105522
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " first",
    "metadata": {
      "anywear": {
        "seq": 105523
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": ".",
    "metadata": {
      "anywear": {
        "seq": 105524
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_MESSAGE_END",
    "metadata": {
      "anywear": {
        "seq": 105525
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "REASONING_END",
    "metadata": {
      "anywear": {
        "seq": 105526
      }
    },
    "messageId": "reasoning-message:0"
  },
  {
    "type": "TOOL_CALL_START",
    "metadata": {
      "anywear": {
        "seq": 105528
      }
    },
    "toolCallId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:2:call_00_DbDuVL6hTndwPXVNWkwd2383",
    "toolCallName": "list_tryon_candidates"
  },
  {
    "type": "TOOL_CALL_ARGS",
    "delta": "{\"kind\":\"outfits\"}",
    "metadata": {
      "anywear": {
        "seq": 105529
      }
    },
    "toolCallId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:2:call_00_DbDuVL6hTndwPXVNWkwd2383"
  },
  {
    "type": "TOOL_CALL_END",
    "metadata": {
      "anywear": {
        "seq": 105530
      }
    },
    "toolCallId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:2:call_00_DbDuVL6hTndwPXVNWkwd2383"
  },
  {
    "role": "tool",
    "type": "TOOL_CALL_RESULT",
    "content": "{\"items\":[{\"kind\":\"outfit\",\"id\":\"e0a47441-47cd-47da-80c9-a077d150c200\",\"name\":\"Prada Argyle Short-sleeve Knit Sweater outfit\",\"displayName\":\"Prada Argyle Short-sleeve Knit Sweater outfit\",\"createdAt\":\"2026-12-24T20:47:18.463Z\",\"memberCount\":1,\"members\":[{\"id\":\"5ef85621-56ad-43b4-b869-9f7b9c17d46d\",\"name\":\"Prada Argyle Short-sleeve Knit Sweater\",\"displayName\":\"Prada Argyle Short-sleeve Knit Sweater\",\"category\":\"Top\",\"archived\":false,\"hasImage\":true,\"images\":[{\"imageId\":\"21d65831-7e09-45cb-aa0c-24ac0d935820\",\"isPrimary\":true}]}],\"eligible\":true,\"blockedReasons\":[]}],\"total\":1,\"nextOffset\":null}",
    "metadata": {
      "anywear": {
        "seq": 105531
      }
    },
    "messageId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:2:call_00_DbDuVL6hTndwPXVNWkwd2383:result",
    "toolCallId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:2:call_00_DbDuVL6hTndwPXVNWkwd2383"
  },
  {
    "type": "STEP_FINISHED",
    "metadata": {
      "anywear": {
        "seq": 105532
      }
    },
    "stepName": "step-1"
  },
  {
    "type": "STEP_STARTED",
    "metadata": {
      "anywear": {
        "seq": 105533
      }
    },
    "stepName": "step-2"
  },
  {
    "type": "REASONING_START",
    "metadata": {
      "anywear": {
        "seq": 105534
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "role": "reasoning",
    "type": "REASONING_MESSAGE_START",
    "metadata": {
      "anywear": {
        "seq": 105535
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "One",
    "metadata": {
      "anywear": {
        "seq": 105536
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " matching",
    "metadata": {
      "anywear": {
        "seq": 105537
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " outfit",
    "metadata": {
      "anywear": {
        "seq": 105538
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": ",",
    "metadata": {
      "anywear": {
        "seq": 105539
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " eligible",
    "metadata": {
      "anywear": {
        "seq": 105540
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": ".",
    "metadata": {
      "anywear": {
        "seq": 105541
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " Call",
    "metadata": {
      "anywear": {
        "seq": 105542
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " start",
    "metadata": {
      "anywear": {
        "seq": 105543
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "_v",
    "metadata": {
      "anywear": {
        "seq": 105544
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "to",
    "metadata": {
      "anywear": {
        "seq": 105545
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " with",
    "metadata": {
      "anywear": {
        "seq": 105546
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": " outfit",
    "metadata": {
      "anywear": {
        "seq": 105547
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": "_id",
    "metadata": {
      "anywear": {
        "seq": 105548
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_CONTENT",
    "delta": ".",
    "metadata": {
      "anywear": {
        "seq": 105549
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_MESSAGE_END",
    "metadata": {
      "anywear": {
        "seq": 105550
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "REASONING_END",
    "metadata": {
      "anywear": {
        "seq": 105551
      }
    },
    "messageId": "retry-message:0"
  },
  {
    "type": "TOOL_CALL_START",
    "metadata": {
      "anywear": {
        "seq": 105553
      }
    },
    "toolCallId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:3:call_00_NDCYHz3oEMQ09hdD6aNa6444",
    "toolCallName": "start_vto"
  },
  {
    "type": "TOOL_CALL_ARGS",
    "delta": "{\"outfit_id\":\"e0a47441-47cd-47da-80c9-a077d150c200\"}",
    "metadata": {
      "anywear": {
        "seq": 105554
      }
    },
    "toolCallId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:3:call_00_NDCYHz3oEMQ09hdD6aNa6444"
  },
  {
    "type": "TOOL_CALL_END",
    "metadata": {
      "anywear": {
        "seq": 105555
      }
    },
    "toolCallId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:3:call_00_NDCYHz3oEMQ09hdD6aNa6444"
  },
  {
    "type": "STEP_FINISHED",
    "metadata": {
      "anywear": {
        "seq": 105556
      }
    },
    "stepName": "step-2"
  },
  {
    "type": "STATE_SNAPSHOT",
    "metadata": {
      "anywear": {
        "seq": 105557
      }
    },
    "snapshot": {
      "runId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc#0",
      "status": "waiting_approval",
      "attempt": 0,
      "threadId": "11111111-1111-4111-8111-111111111111",
      "interrupts": [
        "approval-retry"
      ]
    }
  },
  {
    "type": "MESSAGES_SNAPSHOT",
    "messages": [
      {
        "id": "retry-message",
        "role": "assistant",
        "content": "",
        "toolCalls": [
          {
            "id": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:3:call_00_NDCYHz3oEMQ09hdD6aNa6444",
            "type": "function",
            "function": {
              "name": "start_vto",
              "arguments": "{\"outfit_id\":\"e0a47441-47cd-47da-80c9-a077d150c200\"}"
            }
          }
        ]
      }
    ],
    "metadata": {
      "anywear": {
        "seq": 105558
      }
    }
  },
  {
    "type": "RUN_FINISHED",
    "runId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc#0",
    "outcome": {
      "type": "interrupt",
      "interrupts": [
        {
          "id": "approval-retry",
          "reason": "tool_call",
          "message": "Try on saved Outfit \"Prada Argyle Short-sleeve Knit Sweater outfit\" — 1 garment: Prada Argyle Short-sleeve Knit Sweater. One daily AI credit is the estimated cost when you choose Allow. The virtual try-on starts only when you choose Allow. Nothing is generated or charged without your approval.",
          "expiresAt": "2030-01-01T00:00:00.000Z",
          "toolCallId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc:3:call_00_NDCYHz3oEMQ09hdD6aNa6444",
          "responseSchema": {
            "type": "object",
            "required": [
              "approved"
            ],
            "properties": {
              "reason": {
                "type": "string"
              },
              "approved": {
                "type": "boolean"
              }
            }
          }
        }
      ]
    },
    "metadata": {
      "anywear": {
        "seq": 105559,
        "status": "waiting_approval"
      }
    },
    "threadId": "11111111-1111-4111-8111-111111111111"
  },
  {
    "type": "RUN_FINISHED",
    "runId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc#0",
    "outcome": {
      "type": "cancelled"
    },
    "metadata": {
      "anywear": {
        "seq": 105560,
        "status": "cancelled"
      }
    },
    "threadId": "11111111-1111-4111-8111-111111111111"
  }
];

/** Fresh deep copy for each mount/test: the runtime rewrites snapshot messages. */
export function retryDenyReplayEvents(): Record<string, unknown>[] {
  return JSON.parse(JSON.stringify(RAW)) as Record<string, unknown>[];
}
