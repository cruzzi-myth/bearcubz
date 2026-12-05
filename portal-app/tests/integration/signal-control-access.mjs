// Signal Control backend authorization and library isolation against the real DEV project: row-level security, the real
// storage service and the real functions, tried with real signed-in sessions making direct requests.
//   node --env-file=<path>/.env.integration tests/integration/signal-control-access.mjs [manifest path]
// Needs migrations 20261129120000 and 20261130180000. Creates disposable accounts and tiny synthetic files, and removes
// exactly those afterwards.
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { anonKey, anonymous, createIdentities, destroy, service, supabaseUrl } from './signal-control-identities.mjs';

let passed = 0;
let failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed += 1; console.log('PASS', name); }
  else { failed += 1; console.log('FAIL', name, detail); }
};
const BUCKET = 'signal-control-media';
const PRESET = '990';
const manifestPath = process.argv[2] ?? join(tmpdir(), 'sc5-access-manifest.json');
const { identities, manifest, collaborationId } = await createIdentities(manifestPath);

try {
  // 989 and 990 are this test's own preset numbers: it refuses to run if either is already in use.
  const existing = await service.from('signal_control_assets').select('preset_id').in('preset_id', [PRESET, '989']);
  if (existing.error) throw new Error(`catalogue: ${existing.error.message}`);
  if (existing.data.length) throw new Error('preset id 989 or 990 already in use; refusing to touch it');

  // A second artist, so that one artist can be tried against another.
  const email = `sc5-artistb-${manifest.run}+signal-portal-test@signal-portal-test.invalid`;
  const password = `Sc5!${randomBytes(18).toString('base64url')}`;
  const made = await service.auth.admin.createUser({ email, password, email_confirm: true });
  if (made.error) throw new Error(`second artist: ${made.error.message}`);
  manifest.userIds.push(made.data.user.id);
  const clientB = anonymous();
  const signedB = await clientB.auth.signInWithPassword({ email, password });
  if (signedB.error) throw new Error(`second artist sign-in: ${signedB.error.message}`);
  identities.artistB = { uid: made.data.user.id, email, client: clientB };
  const memberB = await service.from('collaboration_members').insert({ collaboration_id: collaborationId, user_id: identities.artistB.uid, status: 'active', added_by: identities.admin.uid });
  if (memberB.error) throw new Error(`second artist membership: ${memberB.error.message}`);

  // ---------- each person's private file, created with the service role ----------
  const bytesOf = (n) => Buffer.alloc(4096, n);
  const FILES = {
    legacy: { path: `presets/${PRESET}/legacy-${manifest.run}.mp4`, bytes: bytesOf(1) },
    admin: { path: `u/${identities.admin.uid}/presets/${PRESET}/admin-${manifest.run}.mp4`, bytes: bytesOf(2), owner: 'admin' },
    artistA: { path: `u/${identities.artist.uid}/presets/${PRESET}/a-${manifest.run}.mp4`, bytes: bytesOf(3), owner: 'artist' },
    artistB: { path: `u/${identities.artistB.uid}/presets/${PRESET}/b-${manifest.run}.mp4`, bytes: bytesOf(4), owner: 'artistB' },
    operator: { path: `u/${identities.operator.uid}/presets/${PRESET}/op-${manifest.run}.mp4`, bytes: bytesOf(5), owner: 'operator' },
  };
  manifest.assetPresetIds.push(PRESET, '989');
  for (const [label, file] of Object.entries(FILES)) {
    manifest.objectPaths.push(file.path);
    const put = await service.storage.from(BUCKET).upload(file.path, file.bytes, { contentType: 'video/mp4' });
    if (put.error) throw new Error(`seed ${label}: ${put.error.message}`);
    if (file.owner) {
      const row = await service.from('signal_control_assets').insert({ owner_id: identities[file.owner].uid, preset_id: PRESET, video_path: file.path, bytes: file.bytes.length, duration_sec: 1, width: 16, height: 9 });
      if (row.error) throw new Error(`seed row ${label}: ${row.error.message}`);
    }
  }
  const objectIds = {};
  const all = await identities.admin.client.rpc('signal_control_admin_media');
  if (all.error) throw new Error(`media list: ${all.error.message}`);
  for (const [label, file] of Object.entries(FILES)) objectIds[label] = all.data.find((m) => m.path === file.path)?.object_id;

  const labelOf = (path) => Object.entries(FILES).find(([, f]) => f.path === path)?.[0] ?? `other:${path}`;
  const same = (a, b) => [...a].sort().join(' ') === [...b].sort().join(' ');
  const intact = async () => {
    for (const file of Object.values(FILES)) {
      const got = await service.storage.from(BUCKET).download(file.path);
      if (got.error || !Buffer.from(await got.data.arrayBuffer()).equals(file.bytes)) return false;
    }
    const rows = await service.from('signal_control_assets').select('owner_id, video_path, version').eq('preset_id', PRESET);
    return rows.data?.length === 4 && rows.data.every((r) => r.version === 1 && Object.values(FILES).some((f) => f.path === r.video_path && identities[f.owner]?.uid === r.owner_id));
  };

  // ---------- signed out, and no public address ----------
  const bucket = await service.storage.getBucket(BUCKET);
  check('the media bucket exists and is private', bucket.data?.public === false);
  check('no file has a working public URL', (await Promise.all(Object.values(FILES).map((f) => fetch(`${supabaseUrl}/storage/v1/object/public/${BUCKET}/${f.path}`)))).every((r) => r.status >= 400));
  const anon = anonymous();
  check('signed out: cannot call the access, listing or administration functions', (await Promise.all(['has_signal_control_access', 'signal_control_visible_media', 'signal_control_admin_list', 'signal_control_admin_media'].map((f) => anon.rpc(f)))).every((r) => Boolean(r.error)));
  const anonRows = await anon.from('signal_control_assets').select('*');
  check('signed out: reads no catalogue rows', Boolean(anonRows.error) || anonRows.data.length === 0);
  check('signed out: cannot sign or download any file', (await Promise.all(Object.values(FILES).map(async (f) => Boolean((await anon.storage.from(BUCKET).createSignedUrl(f.path, 60)).error) && Boolean((await anon.storage.from(BUCKET).download(f.path)).error)))).every(Boolean));

  // ---------- grants made the way the Command Center makes them ----------
  const grantA = await identities.admin.client.rpc('signal_control_admin_set', { target_user: identities.artist.uid, new_level: 'artist' });
  const grantB = await identities.admin.client.rpc('signal_control_admin_set', { target_user: identities.artistB.uid, new_level: 'artist' });
  check('administrator grants two authorized artists through the real function', !grantA.error && !grantB.error, `${grantA.error?.message ?? ''} ${grantB.error?.message ?? ''}`);

  const expectations = {
    admin: { access: true, reads: Object.keys(FILES) },
    artist: { access: true, reads: ['artistA'] },
    artistB: { access: true, reads: ['artistB'] },
    operator: { access: true, reads: ['operator'] },
    revokedOperator: { access: false, reads: [] },
    outsider: { access: false, reads: [] },
  };

  /** Every direct way in for one account, against every file. Returns what actually got through. */
  async function readable(role) {
    const { client } = identities[role];
    const result = { signed: [], download: [], listed: [], batch: [] };
    for (const [label, file] of Object.entries(FILES)) {
      const signed = await client.storage.from(BUCKET).createSignedUrl(file.path, 60);
      if (signed.data?.signedUrl) result.signed.push(label);
      const got = await client.storage.from(BUCKET).download(file.path);
      if (!got.error) result.download.push(label);
      const folder = file.path.split('/').slice(0, -1).join('/');
      const listing = await client.storage.from(BUCKET).list(folder);
      if (listing.data?.some((o) => file.path.endsWith(`/${o.name}`))) result.listed.push(label);
    }
    const batch = await client.storage.from(BUCKET).createSignedUrls(Object.values(FILES).map((f) => f.path), 60);
    for (const item of batch.data ?? []) if (item.signedUrl && !item.error) result.batch.push(labelOf(item.path));
    const rows = await client.from('signal_control_assets').select('video_path').eq('preset_id', PRESET);
    result.rows = (rows.data ?? []).map((r) => labelOf(r.video_path));
    const media = await client.rpc('signal_control_visible_media');
    result.visible = (media.data ?? []).map((m) => labelOf(m.path)).filter((l) => !l.startsWith('other:'));
    return result;
  }
  const matches = (got, reads) => {
    const rowLabels = reads.filter((l) => l !== 'legacy'); // the legacy file has no catalogue row
    return ['signed', 'download', 'listed', 'batch', 'visible'].every((way) => same(got[way], reads)) && same(got.rows, rowLabels);
  };

  for (const [role, { access, reads }] of Object.entries(expectations)) {
    const rpc = await identities[role].client.rpc('has_signal_control_access');
    check(`${role}: workstation access is ${access}`, !rpc.error && rpc.data === access, rpc.error?.message ?? String(rpc.data));
    const got = await readable(role);
    check(`${role}: signed URL, download, listing, batch signing, file list and catalogue give exactly [${reads.join(', ') || 'nothing'}]`, matches(got, reads), JSON.stringify(got));
  }

  // ---------- no writing by anyone but an administrator ----------
  for (const role of ['artist', 'artistB', 'operator', 'revokedOperator', 'outsider']) {
    const { client, uid } = identities[role];
    const targets = Object.entries(FILES).filter(([, f]) => f.owner !== role);
    const problems = [];
    for (const [label, file] of targets) {
      const mine = `u/${uid}/presets/${PRESET}/stolen-${label}-${role}-${manifest.run}.mp4`;
      manifest.objectPaths.push(mine);
      const attempts = {
        overwrite: await client.storage.from(BUCKET).update(file.path, Buffer.alloc(10), { contentType: 'video/mp4' }),
        upsert: await client.storage.from(BUCKET).upload(file.path, Buffer.alloc(10), { contentType: 'video/mp4', upsert: true }),
        move: await client.storage.from(BUCKET).move(file.path, mine),
        copy: await client.storage.from(BUCKET).copy(file.path, mine),
        uploadLink: await client.storage.from(BUCKET).createSignedUploadUrl(file.path, { upsert: true }),
      };
      for (const [way, r] of Object.entries(attempts)) if (!r.error) problems.push(`${way} ${label}`);
      await client.storage.from(BUCKET).remove([file.path]); // reports success even when nothing was allowed: checked below
    }
    const planted = `u/${identities.admin.uid}/presets/${PRESET}/planted-${role}-${manifest.run}.mp4`;
    const own = `u/${uid}/presets/${PRESET}/new-${role}-${manifest.run}.mp4`;
    manifest.objectPaths.push(planted, own);
    if (!(await client.storage.from(BUCKET).upload(planted, bytesOf(9), { contentType: 'video/mp4' })).error) problems.push('planted a file in the administrator’s library');
    if (!(await client.storage.from(BUCKET).upload(own, bytesOf(9), { contentType: 'video/mp4' })).error) problems.push('uploaded without the scanning pipeline');
    await client.from('signal_control_assets').update({ version: 99 }).eq('preset_id', PRESET);
    await client.from('signal_control_assets').update({ owner_id: uid }).eq('preset_id', PRESET);
    await client.from('signal_control_assets').delete().eq('preset_id', PRESET);
    if (!(await client.from('signal_control_assets').insert({ owner_id: identities.admin.uid, preset_id: '989' })).error) problems.push('inserted a row for the administrator');
    if (!(await client.from('signal_control_assets').insert({ owner_id: uid, preset_id: '989' })).error) problems.push('inserted a row');
    check(`${role}: every direct attempt to change, move, copy, take or delete files and rows is refused`, problems.length === 0 && (await intact()), problems.join(', ') || 'a file or row changed');
    const adminCalls = await Promise.all([
      client.rpc('signal_control_admin_list'), client.rpc('signal_control_admin_media'), client.rpc('signal_control_admin_find', { lookup_email: identities.admin.email }),
      client.rpc('signal_control_admin_set', { target_user: uid, new_level: 'operator' }), client.rpc('signal_control_admin_share', { p_object_id: objectIds.admin, target_user: uid, allow: true }),
    ]);
    check(`${role}: every administration function refuses`, adminCalls.every((r) => /NOT_ADMIN/.test(r.error?.message ?? '')), adminCalls.map((r) => r.error?.message ?? 'allowed').join(' | '));
    const direct = await Promise.all([client.from('signal_control_operators').select('*'), client.from('signal_control_shares').select('*'), client.from('signal_control_shares').insert({ object_id: objectIds.admin, shared_with: uid }), client.from('signal_control_operators').insert({ user_id: uid })]);
    check(`${role}: the permission and share tables cannot be read or written directly`, direct.every((r) => Boolean(r.error)));
  }

  // ---------- explicit sharing, through the real function and the real storage service ----------
  const shareAdmin = (target, allow) => identities.admin.client.rpc('signal_control_admin_share', { p_object_id: objectIds.admin, target_user: identities[target].uid, allow });
  const shared = await shareAdmin('artist', true);
  check('administrator shares one private file with artist A', !shared.error, shared.error?.message);
  check('artist A now reads exactly their own file and the shared one', matches(await readable('artist'), ['artistA', 'admin']), JSON.stringify(await readable('artist')));
  check('artist B and the visual operator gain nothing from it', matches(await readable('artistB'), ['artistB']) && matches(await readable('operator'), ['operator']));
  const link = await identities.artist.client.storage.from(BUCKET).createSignedUrl(FILES.admin.path, 60);
  const ranged = await fetch(link.data.signedUrl, { headers: { Range: 'bytes=100-199' } });
  check('the shared file plays through a signed URL with byte ranges (206)', ranged.status === 206 && (await ranged.arrayBuffer()).byteLength === 100, `status ${ranged.status}`);
  const tamper = await identities.artist.client.storage.from(BUCKET).update(FILES.admin.path, Buffer.alloc(10), { contentType: 'video/mp4' });
  await identities.artist.client.storage.from(BUCKET).remove([FILES.admin.path]);
  await identities.artist.client.from('signal_control_assets').delete().eq('video_path', FILES.admin.path);
  check('a shared file is read-only: artist A cannot change or delete it', Boolean(tamper.error) && (await intact()));
  const unshared = await shareAdmin('artist', false);
  check('removing the share stops new access at once', !unshared.error && matches(await readable('artist'), ['artistA']));
  const old = await fetch(link.data.signedUrl, { headers: { Range: 'bytes=0-9' } });
  check('measured limit: a playback link issued before the removal keeps working until it expires', old.status === 206, `status ${old.status}`);

  // ---------- losing access ----------
  await shareAdmin('artist', true);
  await service.from('collaboration_members').update({ status: 'revoked' }).eq('collaboration_id', collaborationId).eq('user_id', identities.artist.uid);
  check('an artist removed from their collaboration loses own and shared files at once', (await identities.artist.client.rpc('has_signal_control_access')).data === false && matches(await readable('artist'), []));
  await service.from('collaboration_members').update({ status: 'active' }).eq('collaboration_id', collaborationId).eq('user_id', identities.artist.uid);
  const restrict = await identities.admin.client.rpc('signal_control_admin_set', { target_user: identities.artist.uid, new_level: 'restricted' });
  check('restricting an artist closes everything for their existing session', !restrict.error && matches(await readable('artist'), []));
  await identities.admin.client.rpc('signal_control_admin_set', { target_user: identities.artist.uid, new_level: 'artist' });
  check('granting again shares nothing that was shared before', matches(await readable('artist'), ['artistA']));

  // ---------- administrator's full access ----------
  const adminPath = `u/${identities.artistB.uid}/presets/${PRESET}/by-admin-${manifest.run}.mp4`;
  manifest.objectPaths.push(adminPath);
  const up = await identities.admin.client.storage.from(BUCKET).upload(adminPath, bytesOf(6), { contentType: 'video/mp4' });
  const bSees = await identities.artistB.client.storage.from(BUCKET).download(adminPath);
  const rm = await identities.admin.client.storage.from(BUCKET).remove([adminPath]);
  check('administrator can add to an artist’s library (the artist then reads it) and delete it', !up.error && !bSees.error && !rm.error && rm.data.length === 1);
  const badPath = await identities.admin.client.from('signal_control_assets').update({ video_path: FILES.artistB.path }).eq('preset_id', PRESET).eq('owner_id', identities.admin.uid);
  check('the database refuses a row that names another person’s folder, even from an administrator', Boolean(badPath.error));

  // ---------- no bleed into the portal ----------
  for (const [role, canSee] of [['artist', true], ['artistB', true], ['operator', false], ['outsider', false]]) {
    const collab = await identities[role].client.from('collaborations').select('id').eq('id', collaborationId);
    check(`isolation — ${role} ${canSee ? 'still sees their own' : 'sees no'} collaboration workspace`, (collab.data?.length ?? 0) === (canSee ? 1 : 0), collab.error?.message);
  }
  check('no Signal Control level makes anyone a portal administrator', (await Promise.all(['artist', 'artistB', 'operator'].map((r) => identities[r].client.rpc('is_portal_admin')))).every((r) => r.data === false));
  void anonKey;
} finally {
  const problems = await destroy(manifest, manifestPath);
  console.log(problems.length ? `CLEANUP PROBLEMS: ${problems.join(' | ')}` : 'cleanup: every created user, row and object removed');
  if (problems.length) process.exitCode = 1;
}
console.log(`\nsignal-control-access: ${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
