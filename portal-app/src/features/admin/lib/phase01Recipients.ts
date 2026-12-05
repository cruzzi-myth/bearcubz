// Invitation Phase 01 — who the Send Invitation panel may offer.
//
// There is deliberately no data here. Recipients are personal data, this repository is public and everything
// in src/ is shipped to every visitor's browser. The list comes from the server at run time, to signed-in
// administrators only (portal-admin-send-invitation, op 'recipients'), which also enforces it on every send.
export interface Phase01Recipient {
  key: string;
  artistName: string;
  email: string;
  collaborationId: string;
  collaborationTitle: string;
  /** When set, the send is gated on a revised proposal (see proposalGate.ts). */
  supersededProposalSha256: string | null;
}
