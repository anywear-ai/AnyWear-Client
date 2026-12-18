import { describe, expect, it } from 'vitest';

import {
  UNKNOWN_REPLACEMENT_DESCRIPTOR,
  isResolvedReplacement,
  parseReplacementDescriptor,
  replacementWithheldEntries,
  replacementWithheldRange,
  resolveActiveReplacementDescriptor,
  type ReplacementDescriptor,
  type ReplacementTarget,
} from './replacement-identity';

const TARGET: ReplacementTarget = {
  anchor: 'history:old-run:1',
  reply_run_id: 'old-run',
  withhold_through_reply_run_id: 'tail-run',
};

const REPLACEMENT: ReplacementDescriptor = {
  version: 1,
  kind: 'replacement',
  target: TARGET,
};

describe('replacement descriptor parsing (I+B)', () => {
  it('parses only the complete ordinary, unknown and replacement shapes', () => {
    expect(parseReplacementDescriptor({ version: 1, kind: 'ordinary', target: null }))
      .toEqual({ version: 1, kind: 'ordinary', target: null });
    expect(parseReplacementDescriptor({ version: 1, kind: 'unknown', target: null }))
      .toEqual({ version: 1, kind: 'unknown', target: null });
    expect(parseReplacementDescriptor({
      version: 1,
      kind: 'replacement',
      target: TARGET,
      // Additive wire fields cannot change the presentation decision.
      extra: 'ignored',
    })).toEqual(REPLACEMENT);
    expect(isResolvedReplacement(REPLACEMENT)).toBe(true);
    expect(isResolvedReplacement(UNKNOWN_REPLACEMENT_DESCRIPTOR)).toBe(false);
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['array', []],
    ['wrong version', { version: 2, kind: 'ordinary', target: null }],
    ['missing version', { kind: 'ordinary', target: null }],
    ['unknown kind', { version: 1, kind: 'refresh', target: null }],
    ['ordinary with a target', { version: 1, kind: 'ordinary', target: TARGET }],
    ['ordinary with a missing target', { version: 1, kind: 'ordinary' }],
    ['unknown with a target', { version: 1, kind: 'unknown', target: TARGET }],
    ['replacement without a target', { version: 1, kind: 'replacement', target: null }],
    ['replacement with a scalar target', { version: 1, kind: 'replacement', target: 'history:old-run:1' }],
    ['empty anchor', { version: 1, kind: 'replacement', target: { ...TARGET, anchor: '' } }],
    ['non-history anchor', { version: 1, kind: 'replacement', target: { ...TARGET, anchor: 'live-message-id' } }],
    ['anchor from another run', { version: 1, kind: 'replacement', target: { ...TARGET, anchor: 'history:other:1' } }],
    ['malformed step number', { version: 1, kind: 'replacement', target: { ...TARGET, anchor: 'history:old-run:x' } }],
    ['empty reply run', { version: 1, kind: 'replacement', target: { ...TARGET, reply_run_id: '' } }],
    ['empty boundary run', { version: 1, kind: 'replacement', target: { ...TARGET, withhold_through_reply_run_id: '' } }],
  ])('turns a %s descriptor into the safe unknown fallback', (_label, value) => {
    expect(parseReplacementDescriptor(value)).toBe(UNKNOWN_REPLACEMENT_DESCRIPTOR);
  });
});

describe('replacement boundary validation (I+B)', () => {
  const entry = (runId: string, id: string, role = 'assistant') => ({
    runId,
    message: { id, role },
  });

  it('withholds the target reply and the whole declared old tail, including interleaved users', () => {
    const entries = [
      entry('parent-run', 'u-parent', 'user'),
      entry('parent-run', 'history:parent-run:0'),
      entry('reply-run', 'target-user', 'user'),
      entry('reply-run', 'history:reply-run:1'),
      entry('reply-run', 'history:reply-run:2'),
      entry('between-run', 'interleaved-user', 'user'),
      entry('between-run', 'history:between-run:0'),
      entry('tail-run', 'history:tail-run:0'),
      entry('tail-run', 'later-user', 'user'),
      entry('tail-run', 'history:tail-run:1'),
      entry('after-run', 'history:after-run:0'),
    ];
    const target: ReplacementTarget = {
      ...TARGET,
      anchor: 'history:reply-run:1',
      reply_run_id: 'reply-run',
      withhold_through_reply_run_id: 'tail-run',
    };
    expect(replacementWithheldRange(entries, target)).toEqual({ start: 3, end: 9 });
    expect(replacementWithheldEntries(entries, { start: 3, end: 9 }).map((item) => item.message.id))
      .toEqual([
        'history:reply-run:1',
        'history:reply-run:2',
        'interleaved-user',
        'history:between-run:0',
        'history:tail-run:0',
        'later-user',
        'history:tail-run:1',
      ]);
    expect(resolveActiveReplacementDescriptor({ ...REPLACEMENT, target }, entries))
      .toEqual({ ...REPLACEMENT, target });
  });

  it('withholds only the target reply when reply and boundary run ids are equal', () => {
    const target: ReplacementTarget = {
      ...TARGET,
      anchor: 'history:reply-run:1',
      reply_run_id: 'reply-run',
      withhold_through_reply_run_id: 'reply-run',
    };
    const entries = [
      entry('reply-run', 'target-user', 'user'),
      entry('reply-run', 'history:reply-run:1'),
      entry('reply-run', 'history:reply-run:2'),
      entry('after-run', 'history:after-run:0'),
    ];
    expect(replacementWithheldRange(entries, target)).toEqual({ start: 1, end: 2 });
  });

  it('withholds a trailing retired user-only old tail after the declared reply boundary', () => {
    const target: ReplacementTarget = {
      ...TARGET,
      anchor: 'history:reply-run:1',
      reply_run_id: 'reply-run',
      withhold_through_reply_run_id: 'reply-run',
    };
    const entries = [
      entry('prefix-run', 'u0', 'user'),
      entry('reply-run', 'u1', 'user'),
      entry('reply-run', 'history:reply-run:1'),
      entry('failed-later-run', 'u2-image', 'user'),
    ];
    expect(replacementWithheldRange(entries, target)).toEqual({ start: 2, end: 3 });
    expect(replacementWithheldEntries(entries, { start: 2, end: 3 }).map((item) => item.message.id))
      .toEqual(['history:reply-run:1', 'u2-image']);
    expect(resolveActiveReplacementDescriptor({ ...REPLACEMENT, target }, entries))
      .toEqual({ ...REPLACEMENT, target });

    const multipleTrailingUsers = [
      ...entries,
      entry('another-unanswered-run', 'u3-text', 'user'),
      entry('third-unanswered-run', 'u4-attachment', 'user'),
    ];
    expect(replacementWithheldRange(multipleTrailingUsers, target)).toEqual({ start: 2, end: 5 });
    expect(replacementWithheldEntries(multipleTrailingUsers, { start: 2, end: 5 })
      .map((item) => item.message.id))
      .toEqual(['history:reply-run:1', 'u2-image', 'u3-text', 'u4-attachment']);
  });

  it('keeps a user and newer visible reply after the boundary, rather than treating them as a trailing old tail', () => {
    const target: ReplacementTarget = {
      ...TARGET,
      anchor: 'history:reply-run:1',
      reply_run_id: 'reply-run',
      withhold_through_reply_run_id: 'reply-run',
    };
    const entries = [
      entry('root-run', 'u0', 'user'),
      entry('root-run', 'history:root-run:0'),
      entry('reply-run', 'u1', 'user'),
      entry('reply-run', 'history:reply-run:1'),
      entry('newer-run', 'newer-user', 'user'),
      entry('newer-run', 'history:newer-run:0'),
    ];
    expect(replacementWithheldRange(entries, target)).toEqual({ start: 3, end: 3 });
    expect(entries.slice(3).map((item) => item.message.id)).toEqual([
      'history:reply-run:1',
      'newer-user',
      'history:newer-run:0',
    ]);
  });

  it.each([
    ['the target run is absent', [
      entry('other-run', 'history:other-run:0'),
    ]],
    ['the anchor is missing', [
      entry('reply-run', 'history:reply-run:2'),
      entry('tail-run', 'history:tail-run:0'),
    ]],
    ['the anchor is a user row', [
      entry('reply-run', 'history:reply-run:1', 'user'),
      entry('tail-run', 'history:tail-run:0'),
    ]],
    ['the boundary run is absent', [
      entry('reply-run', 'history:reply-run:1'),
      entry('other-run', 'history:other-run:0'),
    ]],
    ['the boundary has no assistant row', [
      entry('reply-run', 'history:reply-run:1'),
      entry('tail-run', 'tail-user', 'user'),
    ]],
    ['the boundary is before the target', [
      entry('tail-run', 'history:tail-run:0'),
      entry('reply-run', 'history:reply-run:1'),
    ]],
  ])('rejects active target when %s', (_label, entries) => {
    const target = {
      ...TARGET,
      reply_run_id: 'reply-run',
      anchor: 'history:reply-run:1',
      withhold_through_reply_run_id: 'tail-run',
    };
    expect(replacementWithheldRange(entries, target)).toBeNull();
    expect(resolveActiveReplacementDescriptor({ ...REPLACEMENT, target }, entries))
      .toBe(UNKNOWN_REPLACEMENT_DESCRIPTOR);
  });

  it('leaves ordinary and unknown descriptors alone during active-branch validation', () => {
    const ordinary: ReplacementDescriptor = { version: 1, kind: 'ordinary', target: null };
    expect(resolveActiveReplacementDescriptor(ordinary, [])).toBe(ordinary);
    expect(resolveActiveReplacementDescriptor(UNKNOWN_REPLACEMENT_DESCRIPTOR, [])).toBe(
      UNKNOWN_REPLACEMENT_DESCRIPTOR,
    );
  });
});
