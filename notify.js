// Runs on GitHub Actions. Sends phone notifications for the tournament.
const fs = require('fs');
const webpush = require('web-push');

const FBR = 'https://bs-club-tournament-default-rtdb.firebaseio.com';
const S = JSON.parse(fs.readFileSync('data.json', 'utf8'));
const PRIV = process.env.VAPID_PRIVATE;
if (!S.vapid || !PRIV) { console.log('No notification keys yet. Nothing to do.'); process.exit(0); }
webpush.setVapidDetails('mailto:tournament@example.com', S.vapid, PRIV);

const [owner, repo] = (process.env.GITHUB_REPOSITORY || '/').split('/');
const SITE = process.env.SITE_URL || (repo === owner + '.github.io'
  ? `https://${owner}.github.io/` : `https://${owner}.github.io/${repo}/`);

const key = t => String(t || '').replace('#', '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const TEAM = S.mode === 't' || S.mode === 'd';
const list = TEAM ? (S.teams || []) : (S.players || []);
const ent = id => list.find(x => x.id == id);
const tagsOf = p => !p ? [] : (p.m && p.m.length ? p.m.map(x => key(x.t)) : [key(p.t)]);
const gap = (+S.gap || 0) * 60000;
const now = Date.now(), H = 3600000;

async function jget(path) {
  const r = await fetch(FBR + path);
  return r.ok ? await r.json() : null;
}

(async () => {
  const subs = (await jget('/subs.json')) || {};
  const sent = (await jget('/sent.json')) || {};
  const byTag = {};
  Object.entries(subs).forEach(([id, v]) => {
    if (v && v.t && v.s) (byTag[v.t] = byTag[v.t] || []).push({ id, s: v.s });
  });

  async function notify(id, tags, title, body) {
    if (sent[id]) return;
    sent[id] = now;
    await fetch(FBR + '/sent/' + id + '.json', { method: 'PUT', body: JSON.stringify(now) });
    const payload = JSON.stringify({ title, body, url: SITE, tag: id });
    const seen = new Set();
    for (const t of tags) {
      for (const u of (byTag[t] || [])) {
        if (seen.has(u.id)) continue; seen.add(u.id);
        try { await webpush.sendNotification(u.s, payload); console.log('sent', id, t); }
        catch (e) {
          console.log('fail', id, t, e.statusCode);
          if (e.statusCode === 404 || e.statusCode === 410)
            await fetch(FBR + '/subs/' + u.id + '.json', { method: 'DELETE' });
        }
      }
    }
  }

  // 1) Check-in time: only people who have not checked in yet
  const ci = S.ciTimeIso ? +new Date(S.ciTimeIso) : 0;
  if (S.ciOpen && ci && now >= ci && now - ci < 12 * H) {
    for (const p of list) {
      if (p.c || p.dq) continue;
      await notify(`ci_${ci}_${p.id}`, tagsOf(p), '✅ Check-in time!',
        `Check-in for ${S.name} is open. Open the site and check in now.`);
    }
  }

  const k = S.ko;
  if (k) {
    const base = S.matchTimeIso ? +new Date(S.matchTimeIso) : 0;
    const last = k.length - 1;
    for (let r = 0; r < k.length; r++) {
      for (let i = 0; i < k[r].length; i++) {
        const m = k[r][i], A = ent(m.a), B = ent(m.b);

        // 2) Match start: both players, when the round time has come
        if (A && B && !m.w && base) {
          const tt = base + r * gap;
          if (now >= tt && now - tt < 6 * H) {
            const maps = m.maps && m.maps.length ? ' Maps: ' + m.maps.join(' · ') : '';
            await notify(`ms_${S.tid}_${r}_${i}_${A.id}`, tagsOf(A), '⚔️ Your match is starting!', `${A.n} vs ${B.n}.${maps}`);
            await notify(`ms_${S.tid}_${r}_${i}_${B.id}`, tagsOf(B), '⚔️ Your match is starting!', `${B.n} vs ${A.n}.${maps}`);
          }
        }

        // 3) Win: tell the winner right away and who comes next
        if (m.w && m.wt && now - m.wt < 24 * H) {
          const W = ent(m.w);
          if (W) {
            let body;
            if (r === last) body = `You are the champion of ${S.name}! 🎉`;
            else {
              const nx = k[r + 1][i >> 1], oppId = i % 2 ? nx.a : nx.b, O = ent(oppId);
              body = O ? `You won! Next match: vs ${O.n}. Be ready at the match time.`
                       : 'You won! Waiting for your next opponent. We will message you.';
            }
            await notify(`win_${S.tid}_${r}_${i}_${m.wt}`, tagsOf(W), '🏆 You won!', body);
          }
        }
      }
    }
  }

  // 4) Disqualification notice
  for (const p of list) {
    if (p.dq) await notify(`dq_${S.tid || 0}_${p.id}`, tagsOf(p), '🚫 Disqualified', `You were disqualified from ${S.name}. Contact the organizer.`);
  }
  console.log('done');
})().catch(e => { console.error(e); process.exit(1); });
