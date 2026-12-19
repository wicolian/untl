let role = 'guest', me = '', tab = '', note = '', err = '', rejecting = '', demoDraft = false;
let data = {participants:[],submissions:[],proof:[],demos:[],claims:[],scores:[],cards:[],settings:[]};
let draft = null, dirty = false, shot1 = null, shot2 = null, shot1Name = '', shot2Name = '', ticking = false;
const nowIso = () => new Date().toISOString().slice(0, 16);
const fmt = (s) => { if (!s) return ''; const d = new Date(String(s).length <= 16 ? s + 'Z' : s); return isNaN(d.getTime()) ? String(s) : d.toLocaleString(undefined, {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'}); };
const ended = () => nowIso() > cfg.ends;
const judgeOf = () => cfg.judges.find((j) => j.email === me);
const until = () => { const ms = new Date(cfg.ends + 'Z').getTime() - Date.now(); if (ms <= 0) return 'Event ended'; const d = Math.floor(ms / 86400000), h = Math.floor(ms % 86400000 / 3600000), m = Math.floor(ms % 3600000 / 60000); return d > 0 ? d + 'd ' + h + 'h left' : h + 'h ' + m + 'm left'; };
const myPart = () => data.participants.find((p) => String(p.email || '').toLowerCase() === me);
const mySub = () => data.submissions.find((s) => String(s.email || '').toLowerCase() === me);
const critName = (id) => (cfg.rubric.find((c) => c.id === id) || {name:id}).name;
const challengeOf = (id) => cfg.challenges.find((c) => c.id === id) || {title:id, credits:0, opens:''};
const subDraft = (s) => ({title:(s && s.title) || '', overview:(s && s.overview) || '', repo:(s && s.repo) || '', video:(s && s.video) || '', builders:(s && s.builders) || '', track:(s && s.track) || (myPart() && myPart().track) || '', agent:(s && s.agent) || '', model:(s && s.model) || (myPart() && myPart().model_option) || '', socials:(s && s.socials) || '', intro_video:(s && s.intro_video) || '', proof_id:(s && s.proof_id) || ''});
const isComplete = (s) => !!s && ['title','overview','repo','video','builders','track','agent','model','proof_id'].every((k) => String(s[k] || '').trim() !== '') && String(s.overview || '').length <= 180;

async function boot() {
  try {
    const owner = await t.call('publish_results', {action:'whoami'}).then(() => true, () => false);
    me = ((window.untl && window.untl.user && window.untl.user.email) || '').toLowerCase();
    if (owner) role = 'owner';
    else if (me && judgeOf()) role = 'judge';
    else if (me) role = 'builder';
    else role = 'guest';
    if (!ticking) { ticking = true; setInterval(() => { const el = document.getElementById('count'); if (el) { el.textContent = until(); el.className = 'count' + (ended() ? ' over' : ''); } }, 20000); }
    await load();
  } catch (e) { root.innerHTML = '<p class="err">' + esc(e.message) + '</p>'; }
}
async function load() {
  try {
    const names = role === 'owner' ? ['participants','submissions','proof','demos','claims','scores','cards','settings']
      : role === 'judge' ? ['cards','scores']
      : role === 'builder' ? ['participants','submissions','demos','claims','cards'] : [];
    const out = await Promise.all(names.map((n) => t.read(n).catch(() => [])));
    data = {participants:[],submissions:[],proof:[],demos:[],claims:[],scores:[],cards:[],settings:[]};
    names.forEach((n, i) => { data[n] = out[i] || []; });
    if (role === 'builder' && (!draft || !dirty)) draft = subDraft(mySub());
    if (!tab) tab = role === 'owner' ? 'overview' : role === 'judge' ? 'judging' : role === 'builder' ? 'dashboard' : 'register';
    draw('');
  } catch (e) { draw(e.message); }
}
async function call(fn, input, done) {
  try {
    const out = await t.call(fn, Object.assign({}, input, {at: nowIso()}));
    note = typeof done === 'function' ? done(out) : done; err = ''; dirty = false; shot1 = null; shot2 = null; shot1Name = ''; shot2Name = '';
    await load();
  } catch (e) { err = e.message; note = ''; draw(err); }
}
function shrink(file, cb) {
  if (!file) return;
  if (!/^image\//.test(file.type || '')) { cb('Choose an image file (PNG, JPEG or WebP).', null); return; }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        let w = 200, q = 0.55, out = '';
        for (let i = 0; i < 10; i++) {
          const h = Math.max(1, Math.round(w * img.height / Math.max(1, img.width)));
          canvas.width = w; canvas.height = h;
          const g = canvas.getContext('2d');
          g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.drawImage(img, 0, 0, w, h);
          out = canvas.toDataURL('image/jpeg', q);
          if (out.length <= 1700) break;
          w = Math.max(48, Math.round(w * 0.8)); q = Math.max(0.25, q * 0.85);
        }
        if (out.length > 1900) cb('That image could not be shrunk enough. Pick a smaller screenshot.', null);
        else cb(null, out);
      } catch (e) { cb('Could not read that image. Pick a PNG or JPEG screenshot.', null); }
    };
    img.onerror = () => cb('Choose an image file (PNG, JPEG or WebP).', null);
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
}
const chip = (text, cls) => '<span class="chip' + (cls ? ' ' + cls : '') + '">' + esc(text) + '</span>';
const statusChip = (s) => s === 'approved' ? chip('Approved', 'good') : s === 'rejected' ? chip('Rejected', 'bad') : chip('Pending review', 'warn');
const verifyChip = (v) => v === 'verified' ? chip('Verified', 'good') : v === 'needs_info' ? chip('Needs info', 'warn') : chip('Under review', 'warn');
const readyChip = (s) => !s ? chip('Not started') : s.submitted ? chip('Submitted', 'good') : s.ready ? chip('Ready to submit', 'good') : chip('Not ready', 'warn');
const link = (u, label) => /^https:\/\//i.test(String(u || '')) ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + esc(label) + '</a>' : esc(label);
const options = (list, cur) => '<option value="">Choose</option>' + list.map((v) => '<option' + (v === cur ? ' selected' : '') + '>' + esc(v) + '</option>').join('');

const CSS = '<style>.hero{display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;align-items:flex-start;margin-bottom:14px}.chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.chip{display:inline-flex;align-items:center;height:24px;padding:0 9px;border:1px solid var(--border);border-radius:999px;font-size:12px;font-weight:500}.chip.good{border-color:var(--primary);color:var(--primary)}.chip.warn{border-color:var(--input);color:var(--muted-foreground)}.chip.bad{border-color:var(--destructive);color:var(--destructive)}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}.stat{padding:12px 14px;border:1px solid var(--border);border-radius:var(--radius-md);display:grid;gap:2px;min-width:0}.stat b{font-size:20px;font-weight:600;font-variant-numeric:tabular-nums}.stat span{font-size:12px;color:var(--muted-foreground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.count{font-size:13px;font-weight:500;padding:6px 10px;border:1px solid var(--border);border-radius:var(--radius-md);background:var(--muted);white-space:nowrap}.count.over{color:var(--destructive)}.list{list-style:none;margin:0;padding:0;border:1px solid var(--border);border-radius:var(--radius-md)}.item{display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:flex-start;padding:12px 14px;border-bottom:1px solid var(--border)}.item:last-child{border-bottom:0}.item-main{display:grid;gap:3px;min-width:0;flex:1 1 220px}.item-main b{font-weight:500}.item-side{display:flex;gap:6px;flex-wrap:wrap;align-items:center;justify-content:flex-end}.sub{font-size:12px;color:var(--muted-foreground)}.proof{flex-basis:100%;display:grid;gap:8px;padding:10px;border:1px dashed var(--input);border-radius:var(--radius-md);background:var(--muted)}.shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:8px}.shots figure{margin:0;display:grid;gap:4px}.shots img{width:100%;border-radius:var(--radius-md);border:1px solid var(--border);background:var(--card)}.shots figcaption{font-size:12px;color:var(--muted-foreground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.locked{opacity:.55}.rubric{display:grid;gap:6px}.rubric div{display:flex;justify-content:space-between;gap:12px;font-size:13px;padding:8px 12px;border:1px solid var(--border);border-radius:var(--radius-md)}form.score-form{display:block}.crit{display:grid;grid-template-columns:minmax(120px,1fr) 96px 2fr 54px;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--border)}.crit:last-of-type{border-bottom:0}.crit input{height:34px}.crit b{font-weight:500;font-size:13px}.crit .sub{display:block}.score-form button{margin-top:12px}.proof form .shots{grid-column:1/-1}.shots img{max-height:140px;object-fit:cover}input[type=file]{height:auto;padding:6px 8px;font-size:13px}.card-row{display:grid;gap:10px;padding:14px;border:1px solid var(--border);border-radius:var(--radius-md);margin-bottom:10px}.bar{height:8px;border-radius:999px;background:var(--muted);overflow:hidden}.bar i{display:block;height:100%;background:var(--primary);border-radius:999px}.counter{font-size:12px;color:var(--muted-foreground);justify-self:end}button.ghost{border-color:transparent;background:transparent}button:disabled{opacity:.5;cursor:not-allowed}@media (max-width:640px){.crit{grid-template-columns:1fr 1fr}.crit .sub{grid-column:1/-1}}</style>';

function headerHtml() {
  const who = role === 'owner' ? 'Organizer view' : role === 'judge' ? 'Judge: ' + judgeOf().name : role === 'builder' ? 'Signed in as ' + me : 'Public page';
  return '<div class="hero"><div><div class="chips">' + chip(who) + chip('Ends ' + fmt(cfg.ends)) + '</div></div><span id="count" class="count' + (ended() ? ' over' : '') + '">' + esc(until()) + '</span></div>';
}
function tabsHtml(list) {
  return '<div class="tabs" role="tablist">' + list.map((k) => '<button role="tab" aria-selected="' + (tab === k[0]) + '" data-tab="' + k[0] + '">' + esc(k[1]) + '</button>').join('') + '</div><div class="gap">';
}
function messages(error) {
  let html = '';
  if (error) html += '<p class="err" role="alert">' + esc(error) + '</p>';
  else if (note) html += '<p class="ok" role="status">' + esc(note) + '</p>';
  note = '';
  return html;
}

function ownerOverview() {
  const total = data.participants.length, pending = data.participants.filter((p) => p.status === 'pending').length;
  const approved = data.participants.filter((p) => p.status === 'approved').length;
  const subs = data.submissions.filter((s) => s.submitted === true).length;
  const granted = data.claims.filter((c) => c.status === 'granted').length;
  const pub = (data.settings.find((s) => s.key === 'published') || {}).value === 'yes';
  let html = '<div class="grid">' +
    '<div class="stat"><span>Applications</span><b>' + total + '</b></div>' +
    '<div class="stat"><span>Waiting review</span><b>' + pending + '</b></div>' +
    '<div class="stat"><span>Approved</span><b>' + approved + '</b></div>' +
    '<div class="stat"><span>Submitted projects</span><b>' + subs + '</b></div>' +
    '<div class="stat"><span>Community demos</span><b>' + data.demos.length + ' / ' + cfg.demo_goal + '</b></div>' +
    '<div class="stat"><span>Claims granted</span><b>' + granted + ' / ' + data.claims.length + '</b></div>' +
    '<div class="stat"><span>Results</span><b>' + (pub ? 'Published' : 'Draft') + '</b></div></div>';
  if (!total && !data.submissions.length) {
    html += '<div class="empty gap"><p>No applications yet.</p><p class="muted">Load fictional sample builders, projects, demos and scores to try the portal, or share the app with builders.</p><button class="primary" id="sample">Load sample data</button></div>';
  }
  html += '<h2 class="gap">Event setup</h2><ul class="list">' +
    '<li class="item"><div class="item-main"><b>Tracks</b><span class="sub">' + esc(cfg.tracks.join(', ')) + '</span></div></li>' +
    '<li class="item"><div class="item-main"><b>Model options</b><span class="sub">' + esc(cfg.models.join(', ')) + '</span></div></li>' +
    '<li class="item"><div class="item-main"><b>Judges</b><span class="sub">' + esc(cfg.judges.map((j) => j.name + ' (' + j.email + ')').join(', ')) + '</span></div></li>' +
    '<li class="item"><div class="item-main"><b>Row rule</b><span class="sub">Set Access to "Each person sees rows where email matches their email" so builders see only their own rows and proof stays with organizers.</span></div></li></ul>';
  html += '<h2 class="gap">Rubric</h2><div class="rubric">' + cfg.rubric.map((c) => '<div><span>' + esc(c.name) + '</span><b>' + c.weight + '%</b></div>').join('') + '</div>';
  return html;
}

function ownerApplications() {
  if (!data.participants.length) return '<div class="empty"><p>No applications yet.</p><p class="muted">Applications show here as builders register. Load sample data from Overview to try it.</p></div>';
  const order = {pending:0, approved:1, rejected:2};
  const rows = data.participants.slice().sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3) || String(a.created).localeCompare(String(b.created)));
  return '<ul class="list">' + rows.map((p) => {
    const meta = [p.country, p.track, p.model_option, 'Team of ' + p.team_size + (p.team_name ? ' (' + p.team_name + ')' : '')].filter(Boolean).join(' · ');
    return '<li class="item"><div class="item-main"><b>' + esc(p.name) + ' <span class="sub">' + esc(p.email) + '</span></b><span class="sub">' + esc(meta) + '</span>' +
      (p.team_members ? '<span class="sub">Members: ' + esc(p.team_members) + '</span>' : '') +
      (p.links ? '<span class="sub">' + link(p.links, p.links) + '</span>' : '') +
      (p.reason ? '<span class="sub">Reason: ' + esc(p.reason) + '</span>' : '') +
      '<span class="sub">Applied ' + esc(fmt(p.created)) + '</span></div><div class="item-side">' + statusChip(p.status) + verifyChip(p.verification) +
      (p.status !== 'approved' ? '<button class="sm" data-act="approve" data-id="' + p.id + '">Approve</button>' : '') +
      (p.status !== 'rejected' ? '<button class="sm" data-reject="' + p.id + '">Reject</button>' : '') +
      (p.verification !== 'verified' ? '<button class="sm" data-act="verified" data-id="' + p.id + '">Verify</button>' : '') +
      (p.verification !== 'needs_info' ? '<button class="sm" data-act="needs_info" data-id="' + p.id + '">Needs info</button>' : '') +
      '</div>' +
      (rejecting === p.id ? '<form class="proof" id="reject-form"><label class="full">Reason for rejecting ' + esc(p.name) + '<textarea name="reason" required maxlength="300"></textarea></label><div class="row"><button class="primary" type="submit">Reject application</button><button type="button" id="cancel-reject">Cancel</button></div></form>' : '') +
      '</li>';
  }).join('') + '</ul>';
}

function ownerSubmissions() {
  if (!data.submissions.length) return '<div class="empty"><p>No projects yet.</p><p class="muted">Builders save drafts and submit here. Load sample data from Overview to see a full list.</p></div>';
  const rows = data.submissions.slice().sort((a, b) => Number(b.submitted === true) - Number(a.submitted === true) || String(b.submitted_at || '').localeCompare(String(a.submitted_at || '')));
  return '<p class="muted">Usage proof uploads are visible only to organizers.</p><ul class="list">' + rows.map((s) => {
    const proofs = data.proof.filter((p) => p.uploader === s.email).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const pr = proofs[0];
    return '<li class="item"><div class="item-main"><b>' + esc(s.title || 'Untitled project') + ' <span class="sub">' + esc(s.email) + '</span></b>' +
      '<span class="sub">' + esc(s.overview || 'No overview yet.') + '</span>' +
      '<span class="sub">' + esc([s.builders, s.track, s.agent, s.model].filter(Boolean).join(' · ')) + '</span>' +
      '<span class="sub">' + (s.repo ? link(s.repo, 'Repo') + ' · ' : '') + (s.video ? link(s.video, 'Demo video') + ' · ' : '') + (s.socials ? esc(s.socials) : '') + '</span>' +
      '<span class="sub">' + (s.submitted ? 'Submitted ' + esc(fmt(s.submitted_at)) : 'Draft') + '</span></div>' +
      '<div class="item-side">' + readyChip(s) + '</div>' +
      '<div class="proof"><b>Private usage proof</b>' + (pr
        ? '<span class="sub">Account ID: ' + esc(pr.id_number) + ' · uploaded ' + esc(fmt(pr.at)) + '</span><div class="shots">' +
          (pr.shot1 ? '<figure><img src="' + esc(pr.shot1) + '" alt="Usage proof screenshot 1"><figcaption>' + esc(pr.shot1_name || 'Screenshot 1') + '</figcaption></figure>' : '') +
          (pr.shot2 ? '<figure><img src="' + esc(pr.shot2) + '" alt="Usage proof screenshot 2"><figcaption>' + esc(pr.shot2_name || 'Screenshot 2') + '</figcaption></figure>' : '') + '</div>'
        : '<span class="sub">' + (s.proof_id ? 'Account ID ' + esc(s.proof_id) + ' on file.' : 'No proof uploaded yet.') + '</span>') + '</div></li>';
  }).join('') + '</ul>';
}

function leaderboard() {
  const subs = data.submissions.filter((s) => s.submitted === true);
  const rows = [];
  for (const s of subs) {
    let total = 0, count = 0, judges = 0;
    const seen = {};
    for (const c of cfg.rubric) {
      const list = data.scores.filter((x) => x.submission === s.id && x.criterion === c.id);
      if (list.length) { const avg = list.reduce((a, x) => a + Number(x.score || 0), 0) / list.length; total += avg / 10 * c.weight; count++; list.forEach((x) => { seen[x.email] = true; }); }
    }
    if (count) rows.push({s, weighted: Math.round(total * 10) / 10, count, judges: Object.keys(seen).length});
  }
  rows.sort((a, b) => b.weighted - a.weighted || String(a.s.title || '').localeCompare(String(b.s.title || '')));
  return rows;
}
function ownerJudging() {
  const pub = (data.settings.find((s) => s.key === 'published') || {}).value === 'yes';
  const board = leaderboard();
  let html = '<h2>Rubric</h2><div class="rubric">' + cfg.rubric.map((c) => '<div><span>' + esc(c.name) + '</span><b>' + c.weight + '%</b></div>').join('') + '</div>';
  html += '<h2 class="gap">Judges</h2><ul class="list">' + cfg.judges.map((j) => '<li class="item"><div class="item-main"><b>' + esc(j.name) + ' <span class="sub">' + esc(j.email) + '</span></b><span class="sub">' + esc(j.focus || 'Judge') + '</span></div></li>').join('') + '</ul>';
  html += '<div class="row gap"><button id="sync">Sync judge sheets</button><span class="sub">Copies every submitted project to each judge\'s sheet.</span></div>';
  html += '<h2 class="gap">Leaderboard</h2>' + (board.length
    ? '<div class="wrap"><table><thead><tr><th>#</th><th>Project</th><th>Builder</th><th class="n">Judges</th><th class="n">Weighted score</th></tr></thead><tbody>' +
      board.map((x, i) => '<tr><td><span class="rank' + (i === 0 ? ' top' : '') + '">' + (i + 1) + '</span></td><td class="w">' + esc(x.s.title || 'Untitled') + '</td><td>' + esc(x.s.email) + '</td><td class="n">' + x.judges + '</td><td class="n">' + x.weighted.toFixed(1) + '</td></tr>').join('') + '</tbody></table></div>'
    : '<p class="muted">No scores yet. Sync the judge sheets, then judges sign in and score each criterion.</p>');
  const scored = data.scores.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (scored.length) {
    html += '<h2 class="gap">Scores</h2><div class="wrap"><table><thead><tr><th>Project</th><th>Criterion</th><th>Judge</th><th class="n">Score</th><th>Note</th></tr></thead><tbody>' +
      scored.slice(0, 80).map((x) => { const s = data.submissions.find((y) => y.id === x.submission) || {}; return '<tr><td>' + esc(s.title || x.submission) + '</td><td>' + esc(critName(x.criterion)) + '</td><td>' + esc(x.judge_name || x.email) + '</td><td class="n">' + esc(x.score) + '/10</td><td class="w">' + esc(x.note) + '</td></tr>'; }).join('') + '</tbody></table></div>';
  }
  html += '<h2 class="gap">Publish</h2><div class="row">' + (pub
    ? '<span class="chip good">Results published</span><button id="unpublish">Unpublish results</button>'
    : '<button class="primary" id="publish">Publish results</button><span class="sub">Writes each builder\'s rank and score to their dashboard.</span>') + '</div>';
  return html;
}
function ownerActivities() {
  let html = '<h2>Community demos</h2><p class="sub">' + data.demos.length + ' of ' + cfg.demo_goal + ' goal</p><div class="bar"><i style="width:' + Math.min(100, Math.round(data.demos.length / cfg.demo_goal * 100)) + '%"></i></div>';
  html += data.demos.length ? '<ul class="list gap">' + data.demos.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).map((d) => '<li class="item"><div class="item-main"><b>' + esc(d.title) + ' <span class="sub">' + esc(d.email) + '</span></b><span class="sub">' + esc(d.seconds) + 's · ' + esc(fmt(d.at)) + (d.note ? ' · ' + esc(d.note) : '') + '</span></div><div class="item-side">' + link(d.url, 'Watch') + '</div></li>').join('') + '</ul>' : '<p class="muted">No demo takes yet.</p>';
  html += '<h2 class="gap">Challenge claims</h2>' + (data.claims.length ? '<ul class="list">' + data.claims.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).map((c) => {
    const ch = challengeOf(c.challenge);
    return '<li class="item"><div class="item-main"><b>' + esc(ch.title) + ' <span class="sub">' + esc(c.email) + '</span></b><span class="sub">' + esc(c.note) + '</span><span class="sub">' + ch.credits + ' credits · ' + esc(fmt(c.at)) + (c.granted_at ? ' · granted ' + esc(fmt(c.granted_at)) : '') + '</span></div><div class="item-side">' + (c.status === 'granted' ? chip('Granted', 'good') : chip('Pending', 'warn') + '<button class="sm" data-grant="' + c.id + '">Grant ' + ch.credits + ' credits</button>') + '</div></li>';
  }).join('') + '</ul>' : '<p class="muted">No challenge entries yet.</p>');
  return html;
}

function registerForm(p) {
  const cur = p || {name:'', email: me, country:'', track:'', model_option:'', team_size:1, team_name:'', team_members:'', links:''};
  return '<form id="register">' +
    '<label>Name<input name="name" required maxlength="80" value="' + esc(cur.name) + '"></label>' +
    '<label>Email<input name="email" type="email" required maxlength="120" value="' + esc(cur.email) + '"' + (me ? ' readonly' : '') + '></label>' +
    '<label>Country<input name="country" required maxlength="60" value="' + esc(cur.country) + '"></label>' +
    '<label>Track<select name="track" required>' + options(cfg.tracks, cur.track) + '</select></label>' +
    '<label>Model option<select name="model_option" required>' + options(cfg.models, cur.model_option) + '</select></label>' +
    '<label>Team size, 1 to ' + cfg.max_team + '<input name="team_size" type="number" min="1" max="' + cfg.max_team + '" step="1" required value="' + esc(cur.team_size) + '"></label>' +
    '<label>Team name<input name="team_name" maxlength="80" value="' + esc(cur.team_name) + '"></label>' +
    '<label>Team members<input name="team_members" maxlength="400" placeholder="Names, up to 5 people" value="' + esc(cur.team_members) + '"></label>' +
    '<label class="full">Links<textarea name="links" maxlength="400" placeholder="https://your-project.example">' + esc(cur.links) + '</textarea></label>' +
    '<button class="primary" type="submit">' + (p && p.status !== 'approved' ? 'Update application' : 'Submit application') + '</button></form>';
}
function guestTab() {
  return '<div class="card gap"><h2>' + esc(cfg.event) + '</h2><p class="muted">Register to build. The organizer reviews each application, then you sign in with your email to submit a project and join the community activities.</p>' +
    '<div class="chips">' + cfg.tracks.map((x) => chip(x)).join('') + '</div></div>' + registerForm(null);
}

function builderDashboard() {
  const p = myPart(), s = mySub();
  if (!p) {
    return '<div class="empty"><p>Register to join the buildathon.</p><p class="muted">Your application goes to the organizer for review.</p></div>' + registerForm(null);
  }
  let html = '<div class="chips">' + statusChip(p.status) + verifyChip(p.verification) + readyChip(s) + chip(p.track) + chip(p.model_option) + '</div>';
  if (p.status === 'rejected') html += '<p class="err gap" role="alert">Application rejected: ' + esc(p.reason || 'No reason given.') + ' Update and resubmit below.</p>';
  html += '<div class="grid gap">' +
    '<div class="stat"><span>Team</span><b>' + esc(p.team_name || 'Solo') + '</b></div>' +
    '<div class="stat"><span>Members</span><b>' + esc(p.team_size) + '</b></div>' +
    '<div class="stat"><span>Readiness</span><b>' + (s && s.submitted ? 'Submitted' : s && s.ready ? 'Ready' : 'Not ready') + '</b></div>' +
    '<div class="stat"><span>Track</span><b>' + esc(p.track) + '</b></div></div>';
  html += '<p class="sub gap">' + (p.team_members ? 'Team members: ' + esc(p.team_members) : 'Solo builder') + '</p>';
  if (s) {
    html += '<h2 class="gap">Project</h2><ul class="list"><li class="item"><div class="item-main"><b>' + esc(s.title || 'Untitled project') + '</b><span class="sub">' + esc(s.overview || 'No overview yet.') + '</span><span class="sub">' + (s.submitted ? 'Submitted ' + esc(fmt(s.submitted_at)) : isComplete(s) ? 'Complete' : 'Incomplete') + '</span></div><div class="item-side">' + readyChip(s) + '</div></li></ul>';
  }
  const result = data.cards.find((c) => c.kind === 'result');
  if (result) html += '<h2 class="gap">Results</h2><p class="ok" role="status">Results are published. ' + esc(result.title) + ' ranked #' + esc(result.rank) + ' with a weighted score of ' + Number(result.weighted).toFixed(1) + '.</p>';
  if (p.status !== 'approved') html += '<h2 class="gap">' + (p.status === 'rejected' ? 'Resubmit application' : 'Your application') + '</h2>' + registerForm(p);
  html += '<div class="row gap"><button class="primary" data-tab="submission">Open project submission</button><button data-tab="activities">More activities</button></div>';
  return html;
}

function proofOnFile(s) {
  if (s && s.proof_id) return 'Proof on file: account ID ' + esc(s.proof_id) + (s.proof_at ? ', uploaded ' + esc(fmt(s.proof_at)) : '') + '. Only organizers can see the images.';
  return 'No proof uploaded yet. Enter the account ID and upload two screenshots. Only organizers can see them.';
}
function builderSubmission() {
  const p = myPart(), s = mySub();
  if (!p) return '<div class="empty"><p>Register first.</p><p class="muted">Your application must be approved before you can submit a project.</p></div>';
  const locked = ended();
  if (!draft) draft = subDraft(s);
  const dis = locked ? ' disabled' : '';
  const done = s && s.submitted === true;
  let html = locked ? '<p class="err" role="alert">The buildathon has ended. Submissions are locked.</p>' : '';
  if (done) html += '<p class="ok" role="status">Submitted ' + esc(fmt(s.submitted_at)) + '. Editing any field resets readiness and your submission until you submit again.</p>';
  html += '<form id="subform"' + (locked ? ' class="locked"' : '') + '>' +
    '<label>Project title<input name="title" maxlength="100" value="' + esc(draft.title) + '"' + dis + '></label>' +
    '<label>Track<select name="track"' + dis + '>' + options(cfg.tracks, draft.track) + '</select></label>' +
    '<label class="full">Overview, up to 180 characters<textarea name="overview" maxlength="180"' + dis + '>' + esc(draft.overview) + '</textarea><span class="counter" id="ov-count">' + draft.overview.length + ' / 180</span></label>' +
    '<label>Public repo URL<input name="repo" type="url" placeholder="https://" value="' + esc(draft.repo) + '"' + dis + '></label>' +
    '<label>Demo video URL<input name="video" type="url" placeholder="https://" value="' + esc(draft.video) + '"' + dis + '></label>' +
    '<label>Builders<input name="builders" maxlength="300" value="' + esc(draft.builders) + '"' + dis + '></label>' +
    '<label>Coding agent<select name="agent"' + dis + '>' + options(cfg.agents, draft.agent) + '</select></label>' +
    '<label>Model option<select name="model"' + dis + '>' + options(cfg.models, draft.model) + '</select></label>' +
    '<label>Social profiles<input name="socials" maxlength="400" placeholder="https://" value="' + esc(draft.socials) + '"' + dis + '></label>' +
    '<label>Builder intro video URL<input name="intro_video" type="url" placeholder="https://" value="' + esc(draft.intro_video) + '"' + dis + '></label>' +
    '</form>';
  html += '<h2 class="gap">Private usage proof</h2><p class="sub">' + proofOnFile(s) + '</p><div class="proof"><form id="proofform">' +
    '<label>Usage proof account ID<input name="proof_id" maxlength="80" value="' + esc(draft.proof_id) + '"' + dis + '></label>' +
    '<label>Proof screenshot 1<input name="shot1" type="file" accept="image/*"' + dis + '></label>' +
    '<label>Proof screenshot 2<input name="shot2" type="file" accept="image/*"' + dis + '></label>' +
    '<div class="shots" id="proof-preview">' + (shot1 ? '<figure><img src="' + esc(shot1) + '" alt="Screenshot 1 preview"><figcaption>' + esc(shot1Name || 'Screenshot 1') + '</figcaption></figure>' : '') + (shot2 ? '<figure><img src="' + esc(shot2) + '" alt="Screenshot 2 preview"><figcaption>' + esc(shot2Name || 'Screenshot 2') + '</figcaption></figure>' : '') + '</div>' +
    '<span class="sub">Images are shrunk in the browser before upload so the proof fits an app row.</span></form></div>';
  html += '<h2 class="gap">Readiness</h2><div class="chips">' + readyChip(s) + '<span class="sub" id="dirty-note">' + (dirty ? 'Unsaved changes reset readiness.' : 'Mark ready only when every field and the proof are complete.') + '</span></div>' +
    '<div class="row gap"><button id="save-changes" type="button"' + dis + '>Save changes</button><button id="mark-ready" type="button"' + dis + '>I\'m ready to submit</button><button class="primary" id="submit-project" type="button"' + (locked || !s || !s.ready || done || dirty ? ' disabled' : '') + '>Submit project</button></div>';
  return html;
}

function builderActivities() {
  const p = myPart(), s = mySub();
  if (!p) return '<div class="empty"><p>Register first to join the activities.</p></div>';
  const demos = data.demos.filter((d) => d.email === me);
  const claims = data.claims.filter((c) => c.email === me);
  let html = '<h2>Builder intro video</h2><form id="intro"><label class="full">Intro video URL<input name="intro_video" type="url" placeholder="https://" value="' + esc(s ? s.intro_video || '' : '') + '"' + (s ? '' : ' disabled') + '></label><button type="submit"' + (s ? '' : ' disabled') + '>Save intro video</button></form>' +
    '<p class="sub">' + (s ? 'Saving the intro video counts as editing, so readiness resets.' : 'Save your project first.') + '</p>';
  html += '<h2 class="gap">Community demos</h2><p class="sub">' + (role === 'owner' ? 'Community goal: ' + data.demos.length + ' of ' + cfg.demo_goal : 'Community goal: ' + cfg.demo_goal + ' takes. Your takes: ' + demos.length + ' of ' + cfg.max_takes) + '.</p>' +
    '<div class="bar"><i style="width:' + Math.min(100, Math.round((role === 'owner' ? data.demos.length : demos.length) / (role === 'owner' ? cfg.demo_goal : cfg.max_takes) * 100)) + '%"></i></div>';
  if (demos.length) html += '<ul class="list gap">' + demos.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).map((d) => '<li class="item"><div class="item-main"><b>' + esc(d.title) + '</b><span class="sub">' + esc(d.seconds) + 's · ' + esc(fmt(d.at)) + (d.note ? ' · ' + esc(d.note) : '') + '</span></div><div class="item-side">' + link(d.url, 'Watch') + '</div></li>').join('') + '</ul>';
  if (demos.length < cfg.max_takes) html += '<form id="demo" class="gap"><label>Demo title<input name="title" required maxlength="100"></label><label>Video URL<input name="url" type="url" required placeholder="https://"></label><label>Length in seconds, up to 180<input name="seconds" type="number" min="1" max="180" step="1" required></label><label class="full">What it shows<textarea name="note" maxlength="300"></textarea></label><button class="primary" type="submit">Post demo take</button></form>';
  else html += '<p class="muted">You posted all ' + cfg.max_takes + ' demo takes.</p>';
  html += '<h2 class="gap">Challenges</h2><ul class="list">' + cfg.challenges.map((c) => {
    const mine = claims.find((x) => x.challenge === c.id);
    const open = nowIso() >= c.opens;
    return '<li class="item"><div class="item-main"><b>' + esc(c.title) + '</b><span class="sub">' + c.credits + ' credits · opens ' + esc(fmt(c.opens)) + '</span>' + (c.detail ? '<span class="sub">' + esc(c.detail) + '</span>' : '') +
      (mine ? '<span class="sub">Your entry: ' + esc(mine.note) + '</span>' : '') + '</div><div class="item-side">' +
      (mine && mine.status === 'granted' ? chip('Granted', 'good') : !open ? chip('Opens ' + fmt(c.opens), 'warn') : chip('Open', 'good')) + '</div>' +
      (open && !(mine && mine.status === 'granted') ? '<form class="proof" data-claim="' + c.id + '"><label class="full">Your entry note<textarea name="note" required maxlength="400">' + esc(mine ? mine.note : '') + '</textarea></label><button type="submit" class="sm">' + (mine ? 'Update entry' : 'Submit entry') + '</button></form>' : '') + '</li>';
  }).join('') + '</ul>';
  if (claims.length) html += '<h2 class="gap">Claim history</h2><div class="wrap"><table><thead><tr><th>Challenge</th><th>Credits</th><th>Status</th><th>Submitted</th><th>Granted</th></tr></thead><tbody>' + claims.slice().sort((a, b) => String(b.at).localeCompare(String(a.at))).map((c) => { const ch = challengeOf(c.challenge); return '<tr><td>' + esc(ch.title) + '</td><td class="n">' + ch.credits + '</td><td>' + (c.status === 'granted' ? 'Granted' : 'Pending') + '</td><td>' + esc(fmt(c.at)) + '</td><td>' + esc(fmt(c.granted_at)) + '</td></tr>'; }).join('') + '</tbody></table></div>';
  return html;
}

function judgeTab() {
  const cards = data.cards.filter((c) => c.kind === 'judge');
  let html = '<h2>Rubric</h2><div class="rubric">' + cfg.rubric.map((c) => '<div><span>' + esc(c.name) + '</span><b>' + c.weight + '%</b></div>').join('') + '</div>' +
    '<p class="sub gap">Score each criterion from 1 to 10 with a short note. Results stay hidden until the organizer publishes them.</p>';
  if (!cards.length) return html + '<div class="empty"><p>No submissions on your judging sheet yet.</p><p class="muted">The organizer syncs judge sheets after builders submit.</p></div>';
  html += cards.map((c) => {
    const mine = data.scores.filter((s) => s.submission === c.submission);
    const scored = mine.length;
    return '<div class="card gap"><div class="chips"><b>' + esc(c.title || 'Untitled project') + '</b>' + chip('Scored ' + scored + ' of ' + cfg.rubric.length, scored === cfg.rubric.length ? 'good' : 'warn') + '</div>' +
      '<p class="sub">' + esc(c.overview || '') + '</p>' +
      '<p class="sub">' + esc([c.builders, c.track, c.agent, c.model].filter(Boolean).join(' · ')) + ' · ' + link(c.repo, 'Repo') + ' · ' + link(c.video, 'Demo video') + '</p>' +
      '<form class="score-form" data-score="' + c.submission + '">' + cfg.rubric.map((r) => {
        const cur = mine.find((x) => x.criterion === r.id) || {};
        return '<div class="crit"><span><b>' + esc(r.name) + '</b><span class="sub">' + r.weight + '% weight</span></span><input name="score_' + r.id + '" type="number" min="1" max="10" step="1" placeholder="1 to 10" value="' + esc(cur.score == null ? '' : cur.score) + '"><input name="note_' + r.id + '" maxlength="500" placeholder="Short note" value="' + esc(cur.note || '') + '"><span class="sub">' + (cur.score ? 'Saved' : '') + '</span></div>';
      }).join('') + '<button class="primary sm" type="submit">Save scores</button></form></div>';
  }).join('');
  return html;
}

function draw(error) {
  let html = CSS + headerHtml();
  const msg = messages(error || err); err = '';
  html += msg;
  if (role === 'owner') {
    html += tabsHtml([['overview','Overview'],['applications','Applications'],['submissions','Submissions'],['judging','Judging'],['activities','Activities']]);
    if (tab === 'overview') html += ownerOverview();
    else if (tab === 'applications') html += ownerApplications();
    else if (tab === 'submissions') html += ownerSubmissions();
    else if (tab === 'judging') html += ownerJudging();
    else html += ownerActivities();
  } else if (role === 'builder') {
    html += tabsHtml([['dashboard','Dashboard'],['submission','Project submission'],['activities','More activities']]);
    if (tab === 'dashboard') html += builderDashboard();
    else if (tab === 'submission') html += builderSubmission();
    else html += builderActivities();
  } else if (role === 'judge') {
    html += judgeTab();
  } else {
    html += guestTab();
  }
  html += '</div>';
  root.innerHTML = html;
  bind();
}

function subInput() {
  const f = root.querySelector('#subform');
  const v = f ? form(f) : {};
  const base = Object.assign({}, draft || {}, v);
  const pid = root.querySelector('#proofform input[name=proof_id]');
  if (pid) base.proof_id = pid.value;
  if (shot1 && shot2) { base.shot1 = shot1; base.shot2 = shot2; base.shot1_name = shot1Name; base.shot2_name = shot2Name; }
  return base;
}
function markDirty() {
  dirty = true;
  const n = root.querySelector('#dirty-note'); if (n) n.textContent = 'Unsaved changes reset readiness.';
  const b = root.querySelector('#submit-project'); if (b) b.disabled = true;
}
function bind() {
  root.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { tab = b.dataset.tab; note = ''; err = ''; draw(''); }; });
  const sample = root.querySelector('#sample'); if (sample) sample.onclick = () => call('load_sample', {}, 'Sample data loaded.');
  root.querySelectorAll('[data-act]').forEach((b) => { b.onclick = () => { const act = b.dataset.act; call('review_application', {id: b.dataset.id, decision: act === 'approve' ? 'approved' : undefined, verification: act === 'approve' ? undefined : act}, act === 'approve' ? 'Application approved.' : 'Verification updated.'); }; });
  root.querySelectorAll('[data-reject]').forEach((b) => { b.onclick = () => { rejecting = b.dataset.reject; draw(''); }; });
  const cancel = root.querySelector('#cancel-reject'); if (cancel) cancel.onclick = () => { rejecting = ''; draw(''); };
  const rf = root.querySelector('#reject-form'); if (rf) rf.onsubmit = (e) => { e.preventDefault(); const id = rejecting; rejecting = ''; call('review_application', {id, decision: 'rejected', reason: form(e.target).reason}, 'Application rejected.'); };
  const sync = root.querySelector('#sync'); if (sync) sync.onclick = () => call('publish_results', {action: 'sync'}, (o) => 'Judge sheets refreshed: ' + o.cards + ' cards for ' + o.submissions + ' projects.');
  const pub = root.querySelector('#publish'); if (pub) pub.onclick = () => call('publish_results', {action: 'publish'}, (o) => 'Results published for ' + o.ranked + ' projects.');
  const unpub = root.querySelector('#unpublish'); if (unpub) unpub.onclick = () => call('publish_results', {action: 'unpublish'}, 'Results unpublished.');
  root.querySelectorAll('[data-grant]').forEach((b) => { b.onclick = () => call('post_activity', {kind: 'grant', id: b.dataset.grant}, 'Claim granted.'); });
  const reg = root.querySelector('#register'); if (reg) reg.onsubmit = (e) => { e.preventDefault(); call('register', form(e.target), (o) => o.updated ? 'Application updated and sent for review.' : 'Application received. It waits for the organizer to review it.'); };
  const intro = root.querySelector('#intro'); if (intro) intro.onsubmit = (e) => { e.preventDefault(); const s = mySub() || {}; call('save_submission', Object.assign({}, subDraft(s), {intro_video: form(e.target).intro_video, ready: false}), 'Intro video saved. Readiness reset.'); };
  const demo = root.querySelector('#demo'); if (demo) demo.onsubmit = (e) => { e.preventDefault(); call('post_activity', Object.assign({kind: 'demo'}, form(e.target)), (o) => 'Demo take posted. Your takes: ' + o.takes + ' of ' + cfg.max_takes + '.'); };
  root.querySelectorAll('[data-claim]').forEach((f) => { f.onsubmit = (e) => { e.preventDefault(); call('post_activity', {kind: 'claim', challenge: f.dataset.claim, note: form(f).note}, 'Challenge entry saved.'); }; });
  const sf = root.querySelector('#subform');
  if (sf) {
    sf.addEventListener('input', (e) => {
      const f = form(sf); draft = Object.assign({}, draft, f);
      if (e.target.name === 'overview') { const c = root.querySelector('#ov-count'); if (c) c.textContent = f.overview.length + ' / 180'; }
      markDirty();
    });
  }
  const pf = root.querySelector('#proofform');
  if (pf) {
    pf.addEventListener('input', (e) => { if (e.target.name === 'proof_id') { draft.proof_id = e.target.value; markDirty(); } });
    pf.addEventListener('change', (e) => {
      const name = e.target.name, file = e.target.files && e.target.files[0];
      if (!file) return;
      shrink(file, (problem, dataUrl) => {
        if (problem) { err = problem; draw(err); return; }
        if (name === 'shot1') { shot1 = dataUrl; shot1Name = file.name; } else { shot2 = dataUrl; shot2Name = file.name; }
        draft.proof_id = root.querySelector('#proofform input[name=proof_id]').value;
        markDirty();
        const pv = root.querySelector('#proof-preview');
        if (pv) pv.innerHTML = (shot1 ? '<figure><img src="' + esc(shot1) + '" alt="Screenshot 1 preview"><figcaption>' + esc(shot1Name) + '</figcaption></figure>' : '') + (shot2 ? '<figure><img src="' + esc(shot2) + '" alt="Screenshot 2 preview"><figcaption>' + esc(shot2Name) + '</figcaption></figure>' : '');
      });
    });
  }
  const saveBtn = root.querySelector('#save-changes'); if (saveBtn) saveBtn.onclick = () => { const input = subInput(); draft = input; call('save_submission', Object.assign({}, input, {ready: false}), 'Changes saved. Readiness reset.'); };
  const readyBtn = root.querySelector('#mark-ready'); if (readyBtn) readyBtn.onclick = () => { const input = subInput(); draft = input; call('save_submission', Object.assign({}, input, {ready: true}), 'Saved. You are ready to submit.'); };
  const submitBtn = root.querySelector('#submit-project'); if (submitBtn) submitBtn.onclick = () => call('submit_project', {}, 'Project submitted.');
  root.querySelectorAll('[data-score]').forEach((f) => {
    f.onsubmit = async (e) => {
      e.preventDefault();
      const sub = f.dataset.score, vals = form(f);
      const todo = [];
      for (const r of cfg.rubric) {
        const sc = String(vals['score_' + r.id] || '').trim();
        if (!sc) continue;
        todo.push({submission: sub, criterion: r.id, score: Number(sc), note: vals['note_' + r.id] || ''});
      }
      if (!todo.length) { err = 'Enter at least one score.'; draw(err); return; }
      try {
        for (const item of todo) await t.call('score_submission', Object.assign({}, item, {at: nowIso()}));
        note = 'Saved ' + todo.length + ' scores.'; err = ''; await load();
      } catch (ex) { err = ex.message; draw(err); }
    };
  });
}
boot();
