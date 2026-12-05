// Invitation Phase 01 — Send Invitation panel + invited-artist journey.
// Dev project, disposable identities only. No real email is sent: the one
// Send click targets a collaboration that does not exist on dev, which the
// function rejects BEFORE any mail is requested.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';
import { assertSafeToRunIntegrationTests } from '../integration/_guard.mjs';
import { loadBrowserDataset } from '../integration/browser-dataset.mjs';
import { signInForBrowser, seedSessionAndReload, authStorageKey } from './_session.mjs';
import { callEdgeFunction, bearerFor } from '../integration/_functions.mjs';
import { testEmail } from '../integration/fixtures.mjs';
import { check, summary } from './_harness.mjs';

assertSafeToRunIntegrationTests();
if (!process.env.SUPABASE_URL.includes('gcbonlvbgyhsgfayvlvz')) throw new Error('Wrong development target');
const U = process.env.SUPABASE_URL;
const A = process.env.SUPABASE_ANON_KEY;
const dataset = loadBrowserDataset();
const admin = createClient(U, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const anon = createClient(U, A, { auth: { persistSession: false } });
const adminSession = await signInForBrowser(anon, dataset.identities.admin.email, dataset.password);
const PASSWORD = 'Signal-Portal-Test-Fixture-1!';

// Real recipients are not in this (public) repository. Set PORTAL_INVITATION_ALLOWLIST on the DEVELOPMENT
// function to two made-up recipients, one with a proposal condition and one without; the panel must show
// exactly what the server returns.
const approved = await callEdgeFunction(U, A, 'portal-admin-send-invitation', { authHeader: `Bearer ${adminSession.access_token}`, body: { op: 'recipients' } });
const recipients = approved.status === 200 ? approved.body.recipients : [];
const plain = recipients.find((r) => !r.supersededProposalSha256);
const gated = recipients.find((r) => r.supersededProposalSha256);
if (!plain || !gated) throw new Error('The development recipient list needs one recipient without a proposal condition and one with it.');
if (recipients.some((r) => !/@example\.(com|org|net)$|\.(test|invalid)$/.test(r.email))) throw new Error('Development recipients must be made-up addresses.');
let createdGateCollaboration = false;

const collabId = crypto.randomUUID();
const otherCollabId = crypto.randomUUID();
const TITLE = 'K16W-INVITED-PROJECT';
const OTHER_TITLE = 'K16W-OTHER-PRIVATE-PROJECT';
const email = testEmail('k16w-invitee');
let uid;
const browser = await chromium.launch({ headless: true });
const path = (p) => new URL(p.url()).pathname;

// magicLink=true reproduces what the browser receives after the emailed
// link is verified: the real session tokens in the URL hash (implicit
// flow), with NO pre-existing stored session.
async function open(session, p, viewport, magicLink = false) {
  const context = await browser.newContext(viewport ? { viewport } : {});
  const page = await context.newPage();
  if (magicLink) {
    const hash = `#access_token=${session.access_token}&refresh_token=${session.refresh_token}&expires_in=3600&token_type=bearer&type=magiclink`;
    await page.goto(`http://localhost:5173${p}${hash}`);
    await page.waitForTimeout(3500);
    return { context, page };
  }
  const hash = '';
  await seedSessionAndReload(page, U, session, '/');
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [authStorageKey(U), JSON.stringify(session)]);
  await page.goto(`http://localhost:5173${p}${hash}`);
  await page.waitForTimeout(2500);
  return { context, page };
}

try {
  // ---- Command Center panel ----
  await check('Command Center: Send Invitation panel offers exactly the recipients the server approves, in order', async () => {
    const { context, page } = await open(adminSession, '/admin?tab=invitations');
    await page.getByRole('button', { name: /Invitations/ }).first().click().catch(() => {});
    await page.waitForTimeout(800);
    const opts = await page.locator('#send-artist option').allTextContents();
    await context.close();
    return opts.join('|') === recipients.map((r) => r.artistName).join('|');
  });
  await check('Command Center: shows the exact email + collaboration to confirm; Send is disabled until confirmed', async () => {
    const { context, page } = await open(adminSession, '/admin?tab=invitations');
    await page.getByRole('button', { name: /Invitations/ }).first().click().catch(() => {});
    await page.waitForTimeout(800);
    await page.locator('#send-artist').selectOption(plain.key);
    const emailTxt = await page.getByTestId('send-email').innerText();
    const collabTxt = await page.getByTestId('send-collab').innerText();
    const send = page.getByRole('button', { name: 'Send Invitation', exact: true });
    const before = await send.isDisabled();
    await page.getByLabel(/I confirm this email address/).check();
    const after = await send.isDisabled();
    await page.locator('#send-artist').selectOption(gated.key);
    const nextEmail = await page.getByTestId('send-email').innerText();
    const nextCollab = await page.getByTestId('send-collab').innerText();
    const resetDisabled = await send.isDisabled();
    await context.close();
    return emailTxt === plain.email && collabTxt === plain.collaborationTitle && before && !after && nextEmail === gated.email && nextCollab === gated.collaborationTitle && resetDisabled;
  });
  await check('Command Center: a failed send is reported as an error, never as "Email sent" (dev lacks the production collaboration, rejected before any mail)', async () => {
    const { context, page } = await open(adminSession, '/admin?tab=invitations');
    await page.getByRole('button', { name: /Invitations/ }).first().click().catch(() => {});
    await page.waitForTimeout(800);
    await page.getByLabel(/I confirm this email address/).check();
    await page.getByRole('button', { name: 'Send Invitation', exact: true }).click();
    await page.locator('.sp-admin__status-msg').first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    const text = await page.locator('body').innerText();
    await context.close();
    return /does not exist/i.test(text) && !/Email sent — accepted/i.test(text);
  });

  // ---- invited-artist journey ----
  await admin.from('collaborations').insert([
    { id: collabId, title: TITLE, artist_display_name: 'K16W', created_by: adminSession.user.id, status: 'draft' },
    { id: otherCollabId, title: OTHER_TITLE, artist_display_name: 'K16W-OTHER', created_by: adminSession.user.id, status: 'draft' },
  ]);
  const created = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (created.error) throw created.error;
  uid = created.data.user.id;
  const inv = await callEdgeFunction(U, A, 'portal-admin-create-invitation', { authHeader: `Bearer ${adminSession.access_token}`, body: { email, collaborationId: collabId } });
  const artistSession = await signInForBrowser(anon, email, PASSWORD);

  await check('journey: before sign-in there is no membership', async () => {
    const { data } = await admin.from('collaboration_members').select('collaboration_id').eq('user_id', uid);
    return inv.body.ok === true && (data?.length ?? 0) === 0;
  });
  await check('journey: arriving via the sign-in link accepts the invitation and lands on /artist with the assigned project selected', async () => {
    const { context, page } = await open(artistSession, '/', undefined, true);
    await page.waitForURL((u) => u.pathname === '/artist', { timeout: 15000 }).catch(() => {});
    const onArtist = path(page) === '/artist';
    const tiles = await page.getByRole('heading', { name: TITLE }).count();
    await context.close();
    return onArtist && tiles >= 1;
  });
  await check('journey: membership was created for the authenticated user only, for the invited collaboration only', async () => {
    const { data } = await admin.from('collaboration_members').select('collaboration_id, status').eq('user_id', uid);
    return data?.length === 1 && data[0].collaboration_id === collabId && data[0].status === 'active';
  });
  await check('journey: the other private collaboration is never shown', async () => {
    const { context, page } = await open(artistSession, '/artist');
    const text = await page.locator('body').innerText();
    await context.close();
    return !text.includes(OTHER_TITLE);
  });
  await check('journey: direct URL to the other collaboration is denied', async () => {
    const { context, page } = await open(artistSession, `/collaboration/${otherCollabId}/listen`);
    await page.getByText(/isn't available to your account|not available/i).first().waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    const text = await page.locator('body').innerText();
    await context.close();
    return /isn't available to your account|not available/i.test(text) && !text.includes(OTHER_TITLE);
  });
  await check('journey: the artist has no Command Center access (/admin and /dashboard redirect to /artist, no admin link)', async () => {
    const { context, page } = await open(artistSession, '/admin');
    await page.waitForURL((u) => u.pathname === '/artist', { timeout: 12000 }).catch(() => {});
    const redirectedAdmin = path(page) === '/artist';
    const { context: c3, page: p3 } = await open(artistSession, '/dashboard');
    await p3.waitForURL((u) => u.pathname === '/artist', { timeout: 12000 }).catch(() => {});
    const redirectedDash = path(p3) === '/artist';
    const adminLinks = await p3.locator('a[href="/admin"]').count();
    await context.close();
    await c3.close();
    return redirectedAdmin && redirectedDash && adminLinks === 0;
  });
  await check('journey: replayed acceptance creates no duplicate membership', async () => {
    const userClient = createClient(U, A, { auth: { persistSession: false } });
    await userClient.auth.setSession({ access_token: artistSession.access_token, refresh_token: artistSession.refresh_token });
    await userClient.rpc('accept_artist_invitation');
    const { data } = await admin.from('collaboration_members').select('collaboration_id').eq('user_id', uid);
    return data?.length === 1;
  });
  await check('returning artist: a later sign-in opens the workspace directly with no invitation', async () => {
    const fresh = await signInForBrowser(anon, email, PASSWORD);
    const { context, page } = await open(fresh, '/artist');
    const ok = (await page.getByRole('heading', { name: TITLE }).count()) >= 1;
    await context.close();
    return ok;
  });
  await check('sign out then sign back in works', async () => {
    const { context, page } = await open(artistSession, '/artist');
    await page.evaluate(([k]) => localStorage.removeItem(k), [authStorageKey(U)]);
    await page.reload();
    await page.waitForTimeout(1500);
    await page.waitForURL((u) => u.pathname === '/', { timeout: 10000 }).catch(() => {});
    const signedOut = new URL(page.url()).pathname === '/' && (await page.locator('#artist-email').count()) === 1;
    const back = await signInForBrowser(anon, email, PASSWORD);
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [authStorageKey(U), JSON.stringify(back)]);
    await page.goto('http://localhost:5173/artist');
    await page.waitForTimeout(2500);
    const again = (await page.getByRole('heading', { name: TITLE }).count()) >= 1;
    await context.close();
    return signedOut && again;
  });
  await check('mobile 390x844: invited artist reaches their workspace and the chamber nav works', async () => {
    const fresh = await signInForBrowser(anon, email, PASSWORD);
    const { context, page } = await open(fresh, '/artist', { width: 390, height: 844 });
    const heading = (await page.getByRole('heading', { name: TITLE }).count()) >= 1;
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
    await page.locator('nav.sp-chamber-nav button', { hasText: 'Listening Chamber' }).click();
    await page.waitForTimeout(1200);
    const inChamber = path(page).includes(`/collaboration/${collabId}/listen`);
    await context.close();
    return heading && !overflow && inChamber;
  });

  // ---- A revised two-page proposal, rendered by the real Proposal Chamber ----
  // K16W_REVISED_PDF: a local two-page PDF kept outside the repository.
  const REVISED_PDF = process.env.K16W_REVISED_PDF ?? `${homedir()}/.k16w-no-revised-proposal`;
  if (!existsSync(REVISED_PDF)) {
    console.log('SKIP revised-proposal render check (set K16W_REVISED_PDF)');
  } else {
    const pdfBytes = readFileSync(REVISED_PDF);
    const bearer = `Bearer ${adminSession.access_token}`;
    const up = await callEdgeFunction(U, A, 'portal-admin-request-upload-url', {
      authHeader: bearer,
      body: { collaborationId: collabId, assetType: 'proposal_pdf', mimeType: 'application/pdf', fileSizeBytes: pdfBytes.length, displayLabel: 'Revised vocal collaboration proposal' },
    });
    await fetch(up.body.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: pdfBytes });
    await callEdgeFunction(U, A, 'portal-admin-confirm-upload', { authHeader: bearer, body: { assetId: up.body.assetId } });
    await callEdgeFunction(U, A, 'portal-admin-review-asset', { authHeader: bearer, body: { assetId: up.body.assetId, decision: 'approve' } });
    await check('revised proposal: scanned, security-approved and ready before the artist can see it', async () => {
      const { data } = await admin.from('collaboration_assets').select('security_status, security_review_status, upload_status, file_sha256').eq('id', up.body.assetId).single();
      return data.security_status === 'clean' && data.security_review_status === 'approved' && data.upload_status === 'ready' && data.file_sha256 !== gated.supersededProposalSha256;
    });
    await check('revised proposal: opens in the Proposal Chamber and BOTH pages render', async () => {
      const fresh = await signInForBrowser(anon, email, PASSWORD);
      const { context, page } = await open(fresh, `/collaboration/${collabId}/proposal`);
      await page.getByRole('button', { name: 'View' }).first().click();
      await page.locator('.sp-pdf__canvas-viewport canvas').first().waitFor({ state: 'visible', timeout: 15000 });
      const p1 = await page.locator('.sp-pdf__page-indicator').first().textContent();
      const box1 = await page.locator('.sp-pdf__canvas-viewport canvas').first().boundingBox();
      await page.getByRole('button', { name: 'Next page' }).click();
      await page.waitForFunction(() => /Page 2 of 2/.test(document.querySelector('.sp-pdf__page-indicator')?.textContent ?? ''), null, { timeout: 8000 });
      const box2 = await page.locator('.sp-pdf__canvas-viewport canvas').first().boundingBox();
      await context.close();
      return /Page 1 of 2/.test(p1) && box1.width > 0 && box1.height > 0 && box2.width > 0 && box2.height > 0;
    });
  }

  // ---- A gated recipient's eligibility is computed from REAL asset records (not a static note) ----
  const gateId = gated.collaborationId;
  const existingGate = await admin.from('collaborations').select('id').eq('id', gateId).maybeSingle();
  if (existingGate.data) {
    console.log('SKIP proposal-gate panel checks (dev already has a collaboration with the gated recipient’s id)');
  } else {
    const inserted = await admin.from('collaborations').insert({ id: gateId, title: 'K16W gate fixture', artist_display_name: 'K16W-GATE', created_by: adminSession.user.id, status: 'draft' });
    createdGateCollaboration = !inserted.error;
    const openPanel = async () => {
      const o = await open(adminSession, '/admin?tab=invitations');
      await o.page.getByRole('button', { name: /Invitations/ }).first().click().catch(() => {});
      await o.page.waitForTimeout(800);
      return o;
    };
    await check('proposal gate: the gated recipient is shown as BLOCKED with the real reason while no revised proposal exists, and Send stays disabled', async () => {
      const { context, page } = await openPanel();
      await page.locator('#send-artist').selectOption(gated.key);
      await page.getByTestId('proposal-gate').waitFor({ state: 'visible', timeout: 15000 });
      const msg = await page.getByTestId('proposal-gate').innerText();
      const checkbox = page.getByLabel(/I confirm this email address/);
      const boxDisabled = await checkbox.isDisabled();
      const sendDisabled = await page.getByRole('button', { name: 'Send Invitation', exact: true }).isDisabled();
      await context.close();
      return /Blocked/i.test(msg) && boxDisabled && sendDisabled;
    });
    await check('proposal gate: the BACKEND agrees and refuses the gated send (rejected before any email is requested)', async () => {
      const r = await callEdgeFunction(U, A, 'portal-admin-send-invitation', { authHeader: `Bearer ${adminSession.access_token}`, body: { recipientKey: gated.key } });
      return r.status === 409 && r.body.error === 'REVISED_PROPOSAL_NOT_READY';
    });
    await check('proposal gate: a recipient without the condition is never subject to it', async () => {
      const { context, page } = await openPanel();
      await page.locator('#send-artist').selectOption(plain.key);
      await page.waitForTimeout(800);
      const gateCount = await page.getByTestId('proposal-gate').count();
      await context.close();
      return gateCount === 0;
    });
    if (existsSync(REVISED_PDF)) {
      const pdfBytes2 = readFileSync(REVISED_PDF);
      const bearer2 = `Bearer ${adminSession.access_token}`;
      const up2 = await callEdgeFunction(U, A, 'portal-admin-request-upload-url', {
        authHeader: bearer2,
        body: { collaborationId: gateId, assetType: 'proposal_pdf', mimeType: 'application/pdf', fileSizeBytes: pdfBytes2.length, displayLabel: 'Revised vocal collaboration proposal' },
      });
      await fetch(up2.body.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: pdfBytes2 });
      await callEdgeFunction(U, A, 'portal-admin-confirm-upload', { authHeader: bearer2, body: { assetId: up2.body.assetId } });
      await callEdgeFunction(U, A, 'portal-admin-review-asset', { authHeader: bearer2, body: { assetId: up2.body.assetId, decision: 'approve' } });
      await check('proposal gate: once a revised proposal is active, scanned clean and security-approved, the gated recipient becomes ELIGIBLE (Send offered after confirmation; NOT clicked)', async () => {
        const { context, page } = await openPanel();
        await page.locator('#send-artist').selectOption(gated.key);
        await page.getByTestId('proposal-gate').waitFor({ state: 'visible', timeout: 15000 });
        const msg = await page.getByTestId('proposal-gate').innerText();
        const checkbox = page.getByLabel(/I confirm this email address/);
        const enabledBox = !(await checkbox.isDisabled());
        await checkbox.check();
        const sendEnabled = !(await page.getByRole('button', { name: 'Send Invitation', exact: true }).isDisabled());
        const emailTxt = await page.getByTestId('send-email').innerText();
        const collabTxt = await page.getByTestId('send-collab').innerText();
        await context.close();
        return /verified/i.test(msg) && !/Blocked/i.test(msg) && enabledBox && sendEnabled && emailTxt === gated.email && collabTxt === gated.collaborationTitle;
      });
    }
  }

  // ---- expired / revoked do not grant access ----
  for (const kind of ['revoked', 'expired']) {
    await check(`${kind} invitation grants no access`, async () => {
      const e = testEmail(`k16w-${kind}`);
      const u = await admin.auth.admin.createUser({ email: e, password: PASSWORD, email_confirm: true });
      const made = await callEdgeFunction(U, A, 'portal-admin-create-invitation', { authHeader: `Bearer ${adminSession.access_token}`, body: { email: e, collaborationId: collabId } });
      if (kind === 'revoked') await admin.from('artist_invitations').update({ status: 'revoked', revoked_at: new Date().toISOString() }).eq('id', made.body.invitationId);
      else await admin.from('artist_invitations').update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', made.body.invitationId);
      const s = await signInForBrowser(anon, e, PASSWORD);
      const { context, page } = await open(s, '/', undefined, true);
      await page.waitForTimeout(2000);
      const { data } = await admin.from('collaboration_members').select('collaboration_id').eq('user_id', u.data.user.id);
      const text = await page.locator('body').innerText();
      await context.close();
      await admin.from('artist_invitations').delete().eq('id', made.body.invitationId);
      await admin.auth.admin.deleteUser(u.data.user.id);
      return (data?.length ?? 0) === 0 && !text.includes(TITLE);
    });
  }
} finally {
  await browser.close();
  await admin.from('artist_invitations').delete().ilike('email', '%k16w-%');
  // Only what this run created: never a collaboration that was already there.
  const made = [collabId, otherCollabId, ...(createdGateCollaboration ? [gated.collaborationId] : [])];
  await admin.from('collaboration_assets').delete().in('collaboration_id', made);
  await admin.from('collaboration_members').delete().in('collaboration_id', [collabId, otherCollabId]);
  await admin.from('collaborations').delete().in('id', made);
  if (uid) await admin.auth.admin.deleteUser(uid);
}
summary('Signal Portal browser suite (Invitation Phase 01 — Send Invitation panel + invited-artist journey)');
