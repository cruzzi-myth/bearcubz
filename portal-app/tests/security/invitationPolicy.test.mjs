import { assert, importCompiled, report } from './runner.mjs';

const mod = await importCompiled(new URL('../../../supabase/functions/_shared/invitationPolicy.ts', import.meta.url).pathname);
const { findPhase01Recipient, findPhase01RecipientByKey, parseRecipientAllowlist, MAX_RECIPIENTS, revisedProposalReady, classifyEmailError, sendCooldownDecision } = mod;

// Every person, address, id and hash below is made up. Real recipients live in a function secret, never here.
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const OLD = 'a'.repeat(64);
const one = { key: 'artist-a', email: 'artist-a@example.com', collaborationId: A, artistName: 'Artist A', collaborationTitle: 'PROJECT A' };
const two = { key: 'artist-b', email: 'Artist-B@Example.com ', collaborationId: B, artistName: 'Artist B', collaborationTitle: 'PROJECT B', supersededProposalSha256: OLD };
const parse = (value) => parseRecipientAllowlist(typeof value === 'string' ? value : JSON.stringify(value));

const good = parse([one, two]);
assert('a well-formed secret is accepted', good.ok === true && good.recipients.length === 2);
const list = good.ok ? good.recipients : [];
assert('addresses are trimmed and lower-cased', list[1]?.email === 'artist-b@example.com');
assert('no condition is recorded as null', list[0]?.supersededProposalSha256 === null && list[1]?.supersededProposalSha256 === OLD);

assert('an exact pair is authorized', findPhase01Recipient(list, 'artist-a@example.com', A) !== null);
assert('email match is case/whitespace-insensitive', findPhase01Recipient(list, '  ARTIST-B@EXAMPLE.COM ', B) !== null);
assert('one artist is NOT authorized for the other collaboration', findPhase01Recipient(list, 'artist-a@example.com', B) === null && findPhase01Recipient(list, 'artist-b@example.com', A) === null);
assert('an unrelated address is rejected', findPhase01Recipient(list, 'someone@example.com', A) === null);
assert('an unlisted collaboration is rejected for every address', list.every((r) => findPhase01Recipient(list, r.email, OTHER) === null));
assert('a key chooses exactly its recipient', findPhase01RecipientByKey(list, 'artist-b')?.collaborationId === B);
assert('unknown, empty and prototype-like keys choose nobody', ['nobody', '', '__proto__', 'constructor'].every((k) => findPhase01RecipientByKey(list, k) === null));
assert('an empty list approves nobody', findPhase01Recipient([], 'artist-a@example.com', A) === null);

// Fails closed.
assert('a missing secret is NOT_SET', [undefined, null, '', '   '].every((v) => parseRecipientAllowlist(v).reason === 'NOT_SET'));
const bad = {
  'not JSON': 'not json',
  'not a list': { ...one },
  'an empty list': [],
  'too many entries': Array.from({ length: MAX_RECIPIENTS + 1 }, (_, i) => ({ ...one, key: `k${i}` })),
  'an oversized value': JSON.stringify([one]) + ' '.repeat(20_000),
  'a null entry': [null],
  'a bad key': [{ ...one, key: 'Not A Key' }],
  'duplicate keys': [one, { ...two, key: one.key }],
  'a bad address': [{ ...one, email: 'not-an-address' }],
  'a bad collaboration id': [{ ...one, collaborationId: 'abc' }],
  'a blank artist name': [{ ...one, artistName: '  ' }],
  'a missing title': [{ ...one, collaborationTitle: undefined }],
  'an unreadable proposal hash (must not mean "no condition")': [{ ...two, supersededProposalSha256: 'oops' }],
  'one bad entry beside a good one': [one, { ...two, email: 'x' }],
};
for (const [name, value] of Object.entries(bad)) {
  const result = parse(value);
  assert(`rejected as a whole: ${name}`, result.ok === false && result.reason === 'INVALID' && !('recipients' in result));
}
assert('a rejection never echoes a value', !JSON.stringify(parse([{ ...one, collaborationId: 'abc' }])).includes('example.com'));

const mk = (o) => ({ asset_type: 'proposal_pdf', is_active: true, upload_status: 'ready', security_status: 'clean', security_review_status: 'approved', file_sha256: 'abc', ...o });
assert('original proposal alone is NOT ready', revisedProposalReady(OLD, [mk({ file_sha256: OLD })]) === false);
assert('revised + original both active is NOT ready (original not replaced)', revisedProposalReady(OLD, [mk({ file_sha256: OLD }), mk()]) === false);
assert('revised active, original inactive IS ready', revisedProposalReady(OLD, [mk({ file_sha256: OLD, is_active: false }), mk()]) === true);
assert('revised but not security-approved is NOT ready', revisedProposalReady(OLD, [mk({ security_review_status: 'pending' })]) === false);
assert('revised but not clean is NOT ready', revisedProposalReady(OLD, [mk({ security_status: 'pending' })]) === false);
assert('revised but still uploading is NOT ready', revisedProposalReady(OLD, [mk({ upload_status: 'verifying' })]) === false);
assert('no proposal at all is NOT ready', revisedProposalReady(OLD, []) === false);
assert('a recipient without that condition is unaffected', revisedProposalReady(null, []) === true);

assert('rate limit is classified and actionable', classifyEmailError({ code: 'over_email_send_rate_limit', message: 'email rate limit exceeded' }).code === 'EMAIL_RATE_LIMITED');
assert('shared-SMTP team-only restriction maps to SMTP_NOT_CONFIGURED', classifyEmailError({ message: 'Email address not authorized' }).code === 'SMTP_NOT_CONFIGURED');
assert('provider failure maps to SMTP_REJECTED', classifyEmailError({ message: 'Error sending magic link email' }).code === 'SMTP_REJECTED');
assert('unknown error maps to generic, leaks nothing', classifyEmailError({ message: 'weird internal secret xyz' }).message.includes('xyz') === false);
assert('failure messages never suggest bypassing the limit', !/bypass(?!ed)/i.test(classifyEmailError({ code: 'over_email_send_rate_limit' }).message));

const now = 1_000_000_000;
assert('no prior attempt allows send', sendCooldownDecision(null, now) === 'allow');
assert('in-flight request blocks a second click', sendCooldownDecision({ status: 'requested', atMs: now - 10_000 }, now) === 'in-flight');
assert('stale "requested" (crashed attempt) allows retry', sendCooldownDecision({ status: 'requested', atMs: now - 10 * 60_000 }, now) === 'allow');
assert('recent successful send blocks duplicate', sendCooldownDecision({ status: 'sent', atMs: now - 60_000 }, now) === 'recently-sent');
assert('old successful send allows an intentional resend', sendCooldownDecision({ status: 'sent', atMs: now - 60 * 60_000 }, now) === 'allow');
assert('failed attempt allows retry immediately', sendCooldownDecision({ status: 'failed', atMs: now - 1000 }, now) === 'allow');

report('invitationPolicy');
