// The Command Center's live proposal gate (frontend) must agree with the
// backend's revisedProposalReady() on EVERY case — the backend is the
// authority, the frontend only decides what to show/offer.
import { assert, importCompiled, report } from './runner.mjs';
const be = await importCompiled(new URL('../../../supabase/functions/_shared/invitationPolicy.ts', import.meta.url).pathname);
const fe = await importCompiled(new URL('../../src/features/admin/lib/proposalGate.ts', import.meta.url).pathname);

// Made-up hashes. The real superseded hash arrives with the recipient, from the server.
const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);
const GATED = OLD; // a recipient that carries the condition
const UNGATED = null;

assert('neither module has a built-in hash', !('SUPERSEDED_PROPOSAL_SHA256' in be) && !('SUPERSEDED_PROPOSAL_SHA256' in fe));

const row = (o = {}) => ({ assetType: 'proposal_pdf', isActive: true, uploadStatus: 'ready', securityStatus: 'clean', securityReviewStatus: 'approved', fileSha256: NEW, ...o });
const toBackend = (r) => ({ asset_type: r.assetType, is_active: r.isActive, upload_status: r.uploadStatus, security_status: r.securityStatus, security_review_status: r.securityReviewStatus, file_sha256: r.fileSha256 });

const cases = {
  'typical ready state: revised active+ready+clean+approved, original gone': { gate: GATED, rows: [row(), row({ assetType: 'audio_full', fileSha256: 'a' }), row({ assetType: 'track_cover', fileSha256: 'b' })], expect: true },
  'revised ready, original present but inactive': { gate: GATED, rows: [row({ fileSha256: OLD, isActive: false }), row()], expect: true },
  'original proposal only (still active)': { gate: GATED, rows: [row({ fileSha256: OLD })], expect: false },
  'revised AND original both active': { gate: GATED, rows: [row({ fileSha256: OLD }), row()], expect: false },
  'revised not security-approved': { gate: GATED, rows: [row({ securityReviewStatus: 'pending' })], expect: false },
  'revised review status null': { gate: GATED, rows: [row({ securityReviewStatus: null })], expect: false },
  'revised not scanned clean (error)': { gate: GATED, rows: [row({ securityStatus: 'error' })], expect: false },
  'revised infected': { gate: GATED, rows: [row({ securityStatus: 'infected' })], expect: false },
  'revised still verifying': { gate: GATED, rows: [row({ uploadStatus: 'verifying' })], expect: false },
  'revised is inactive': { gate: GATED, rows: [row({ isActive: false })], expect: false },
  'revised has no recorded hash': { gate: GATED, rows: [row({ fileSha256: null })], expect: false },
  'no proposal at all': { gate: GATED, rows: [], expect: false },
  'a non-proposal asset with a clean hash does not count': { gate: GATED, rows: [row({ assetType: 'audio_full' })], expect: false },
  'a recipient without the condition is unaffected': { gate: UNGATED, rows: [], expect: true },
};
for (const [name, c] of Object.entries(cases)) {
  const f = fe.proposalGate(c.gate, c.rows).ready;
  const b = be.revisedProposalReady(c.gate, c.rows.map(toBackend));
  assert(`parity + expected (${c.expect ? 'ELIGIBLE' : 'BLOCKED'}): ${name}`, f === b && f === c.expect);
}
assert('blocked results always carry an explanatory message', ['ORIGINAL_STILL_ACTIVE', 'NO_VERIFIED_REVISION'].every((k) => typeof fe.PROPOSAL_GATE_MESSAGE[k] === 'string' && fe.PROPOSAL_GATE_MESSAGE[k].length > 20));
assert('original-still-active is reported distinctly', fe.proposalGate(GATED, [row({ fileSha256: OLD })]).reason === 'ORIGINAL_STILL_ACTIVE');
report('proposalGateParity');
