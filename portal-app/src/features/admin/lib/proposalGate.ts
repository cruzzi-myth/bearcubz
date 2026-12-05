// Eligibility of a Phase 01 invitation that depends on a revised proposal.
// MUST stay equivalent to revisedProposalReady() in
// supabase/functions/_shared/invitationPolicy.ts — the backend is the
// authority (it re-checks on every send); this only decides what the
// Command Center shows and whether it offers the Send button. A parity test
// (tests/security/proposalGateParity.test.mjs) runs both against the same cases.
// Which proposal was superseded comes with the recipient from the server.

export interface ProposalAssetFacts {
  assetType: string;
  isActive: boolean;
  uploadStatus: string;
  securityStatus: string;
  securityReviewStatus: string | null;
  fileSha256: string | null;
}

export type ProposalGate = { ready: true } | { ready: false; reason: 'ORIGINAL_STILL_ACTIVE' | 'NO_VERIFIED_REVISION' };

export function proposalGate(superseded: string | null, assets: ProposalAssetFacts[]): ProposalGate {
  if (!superseded) return { ready: true };
  const proposals = assets.filter((a) => a.assetType === 'proposal_pdf' && a.isActive);
  if (proposals.some((a) => a.fileSha256 === superseded)) return { ready: false, reason: 'ORIGINAL_STILL_ACTIVE' };
  const verified = proposals.some(
    (a) =>
      a.fileSha256 !== null &&
      a.fileSha256 !== superseded &&
      a.uploadStatus === 'ready' &&
      a.securityStatus === 'clean' &&
      a.securityReviewStatus === 'approved',
  );
  return verified ? { ready: true } : { ready: false, reason: 'NO_VERIFIED_REVISION' };
}

export const PROPOSAL_GATE_MESSAGE: Record<'ORIGINAL_STILL_ACTIVE' | 'NO_VERIFIED_REVISION', string> = {
  ORIGINAL_STILL_ACTIVE: 'Blocked: the original proposal is still active. The revised proposal must replace it.',
  NO_VERIFIED_REVISION: 'Blocked: no revised proposal is active, scanned clean and security-approved yet.',
};
