/* Uitgaven met je eigen Google Drive, zonder Google-script. Wordt enkel geladen voor wie zich met Google aanmeldt.
   Ze zoekt in je Drive je eigen sheet "uitgaven (JAAR)", ook als "Kopie van ...", en maakt er pas een als die er niet is.
   Je uitgavensheets komen samen in een map "Uitgaven". Rechten: je sheets lezen en bewaren, en van je andere bestanden enkel
   de naam en de plaats, niet de inhoud (om je sheet te vinden en in de map te zetten).
   api(wat, p, body) antwoordt net als het onderdeel "fin" van het Google-script van de journal. */
window.FinGoogle = (() => {
  'use strict';
  const CLIENT = '715663813866-t1ef7n3mmps21136r5dmigfd8i1k1uko.apps.googleusercontent.com';
  const RECHT = ['https://www.googleapis.com/auth/spreadsheets', 'https://www.googleapis.com/auth/drive.metadata', 'https://www.googleapis.com/auth/drive.file'];
  const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets', DRIVE = 'https://www.googleapis.com/drive/v3/files';
  const M = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
  const lees = k => { try { return localStorage.getItem(k); } catch { return null; } }, zet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };

  /* ---- aanmelden ---- */
  let gis = null, client = null;
  const laad = () => gis || (gis = new Promise((ja, nee) => {
    const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = () => ja();
    s.onerror = () => { gis = null; s.remove(); nee(new Error('Google is niet bereikbaar. Heb je internet?')); }; document.head.append(s);
  }));
  const token = () => { try { const t = JSON.parse(lees('fin-gtoken')); return t && t.tot > Date.now() + 60e3 ? t.t : ''; } catch { return ''; } };
  async function login() {   // rechtstreeks vanuit een klik, anders houdt de browser het venster tegen
    if (!window.google || !google.accounts) await laad();
    const r = await new Promise((ja, nee) => {
      client = google.accounts.oauth2.initTokenClient({ client_id: CLIENT, scope: RECHT.join(' '), include_granted_scopes: false, login_hint: lees('fin-gmail') || undefined, callback: ja,
        error_callback: e => nee(new Error(e && e.type === 'popup_failed_to_open' ? 'Je browser hield het venster van Google tegen.' : 'Het aanmelden is niet afgerond.')) });
      client.requestAccessToken({ prompt: '' });
    });
    if (r.error) throw new Error(r.error === 'access_denied' ? 'Google gaf geen toegang.' : 'Aanmelden lukte niet (' + r.error + ').');
    if (!google.accounts.oauth2.hasGrantedAllScopes(r, ...RECHT)) throw new Error('Vink bij Google alle vakjes aan, anders vindt de app je sheet niet.');
    return { t: r.access_token, tot: Date.now() + (r.expires_in || 3600) * 1000 };
  }
  function bewaarToken(t) {
    zet('fin-google', '1'); zet('fin-gtoken', JSON.stringify(t));
    // je adres enkel op dit toestel, zodat Google de volgende keer niet opnieuw vraagt welke account
    if (!lees('fin-gmail')) vraag('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)').then(d => zet('fin-gmail', d.user.emailAddress)).catch(() => {});
  }

  /* ---- vragen aan Google ---- */
  const wacht = t => Object.assign(new Error(t), { wacht: true });   // wacht: niets verloren, straks opnieuw
  async function vraag(url, method = 'GET', body) {
    const t = token(); if (!t) throw wacht('Meld je opnieuw aan met Google.');
    const r = await fetch(url, { method, headers: { Authorization: 'Bearer ' + t, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (r.ok) return r.status === 204 ? {} : r.json();
    let f = {}; try { f = (await r.json()).error || {}; } catch {}
    const reden = JSON.stringify(f);
    if (r.status === 401) { zet('fin-gtoken', null); throw wacht('Meld je opnieuw aan met Google.'); }
    if (/SERVICE_DISABLED|accessNotConfigured/.test(reden)) throw wacht('Google Sheets staat nog niet aan voor deze app.');
    if (r.status === 429 || r.status >= 500 || /rateLimitExceeded/i.test(reden)) throw wacht('Google is even bezet. Probeer het zo opnieuw.');
    throw Object.assign(new Error(f.message ? 'Google: ' + String(f.message).slice(0, 160) : 'Google gaf fout ' + r.status), { status: r.status });
  }
  const A1 = (tab, r) => `'${String(tab).replace(/'/g, "''")}'!${r}`;
  const waarden = async (id, ranges) => (await vraag(`${SHEETS}/${id}/values:batchGet?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER&` + ranges.map(r => 'ranges=' + encodeURIComponent(r)).join('&'))).valueRanges.map(v => v.values || []);
  const formules = async (id, range) => (await vraag(`${SHEETS}/${id}/values/${encodeURIComponent(range)}?valueRenderOption=FORMULA`)).values || [];
  const schrijf = (id, range, rij) => vraag(`${SHEETS}/${id}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, 'PUT', { values: [rij] });   // RAW: tekst wordt nooit een formule
  const wijzigSheet = (id, requests) => vraag(`${SHEETS}/${id}:batchUpdate`, 'POST', { requests });

  /* ---- de sheet van een jaar: opzoeken of leeg aanmaken ---- */
  const vanJaar = (n, j) => /uitgaven/i.test(n) && new RegExp(`(^|\\D)${j || '20\\d\\d'}(\\D|$)`).test(n);   // "uitgaven (2027)", "Kopie van uitgaven (2027)", "Dorien Uitgaven 2027"
  const naamVan = j => `uitgaven (${j})`, sleutel = j => 'fin-gsheet-' + j, keuze = j => 'fin-gkeuze-' + j, SHEET = 'application/vnd.google-apps.spreadsheet', bezig = {}, META = {};
  async function zoek(j) {
    if (lees(sleutel(j))) return lees(sleutel(j));
    // enkel wat van jou is: een sheet die iemand met je deelt, blijft ongemoeid
    const q = `trashed = false and mimeType = '${SHEET}' and (('me' in owners and name contains 'uitgaven') or appProperties has { key='uitgavenJaar' and value='${j}' })`;
    const gekozen = f => (f.appProperties && f.appProperties.uitgavenJaar === String(j) ? +f.appProperties.uitgavenGekozen || 1 : 0);   // op een ander toestel gekozen: die gaat voor
    const l = (await vraag(`${DRIVE}?q=${encodeURIComponent(q)}&orderBy=modifiedTime desc&pageSize=200&fields=files(id,name,appProperties)`)).files.filter(f => gekozen(f) || vanJaar(f.name, j));
    const eerst = f => (gekozen(f) ? -gekozen(f) : f.name.trim().toLowerCase() === naamVan(j) ? 0 : 1); let f = null;
    for (const x of l.sort((a, b) => eerst(a) - eerst(b)).slice(0, 6)) if ((await meta(x.id)).some(s => M.includes(s.naam.toLowerCase()))) { f = x; break; }   // enkel een sheet met maandtabbladen
    if (f) { zet(sleutel(j), f.id); if (gekozen(f)) zet(keuze(j), '1'); } return f ? f.id : '';
  }
  const heeftMaanden = async id => (await meta(id, true)).some(s => M.includes(s.naam.toLowerCase()));
  // de sheets waaruit je kan kiezen, ook die iemand met je deelt en die je mag bewerken
  async function lijst(alle) {
    const l = (await vraag(`${DRIVE}?q=${encodeURIComponent(`trashed = false and mimeType = '${SHEET}'` + (alle ? '' : " and name contains 'uitgaven'"))}&orderBy=modifiedTime desc&pageSize=100&fields=files(id,name,modifiedTime,ownedByMe,owners(displayName),capabilities(canEdit))`)).files;
    const nu = Object.keys(localStorage).filter(k => /^fin-gsheet-\d{4}$/.test(k)).map(k => [k.slice(-4), lees(k)]);
    return l.filter(f => !f.capabilities || f.capabilities.canEdit !== false).map(f => ({ id: f.id, naam: f.name, gewijzigd: f.modifiedTime, vanMij: f.ownedByMe !== false, eigenaar: ((f.owners || [])[0] || {}).displayName || '', jaar: +(/(?:^|\D)(20\d\d)(?!\d)/.exec(f.name) || [])[1] || 0, voor: nu.filter(x => x[1] === f.id).map(x => x[0]) }));
  }
  async function koppel(j, id) {
    if (!await heeftMaanden(id)) throw new Error('In die sheet staan geen maanden (jan, feb, ...). Kies een andere.');
    zet(sleutel(j), id); zet(keuze(j), '1'); gebundeld = false;
    vraag(`${DRIVE}/${id}?fields=id`, 'PATCH', { appProperties: { uitgavenJaar: String(j), uitgavenGekozen: String(Date.now()) } }).catch(() => {});   // zodat je andere toestellen dezelfde nemen
  }
  async function twijfel() {
    const l = await lijst(), dit = new Date().getFullYear();
    for (const j of [dit, dit + 1]) {
      if (lees(keuze(j))) continue; const k = []; for (const f of l.filter(f => vanJaar(f.naam, j)).slice(0, 6)) if (await heeftMaanden(f.id).catch(() => false)) k.push(f);
      if (k.length > 1) return { jaar: j, lijst: k };
    }
    return null;
  }
  // al je uitgavensheets samen in de map "Uitgaven". Enkel wat los in Mijn Drive staat: wat je zelf ergens in een map zette, blijft daar.
  let gebundeld = false;
  async function bundel() {
    if (gebundeld) return; gebundeld = true;
    try {
      const zoekQ = (q, velden) => vraag(`${DRIVE}?q=${encodeURIComponent("trashed = false and 'me' in owners and " + q)}&orderBy=createdTime&pageSize=200&fields=files(${velden})`).then(d => d.files);
      const [wortel, sheets] = await Promise.all([vraag(`${DRIVE}/root?fields=id`), zoekQ("mimeType = 'application/vnd.google-apps.spreadsheet' and name contains 'uitgaven'", 'id,name,parents')]);
      const los = sheets.filter(f => vanJaar(f.name) && (f.parents || []).includes(wortel.id)); if (!los.length) return;
      const MAP = 'application/vnd.google-apps.folder', er = (await zoekQ(`mimeType = '${MAP}' and name = 'Uitgaven'`, 'id'))[0], map = er || await vraag(`${DRIVE}?fields=id`, 'POST', { name: 'Uitgaven', mimeType: MAP });
      for (const f of los) await vraag(`${DRIVE}/${f.id}?addParents=${map.id}&removeParents=${wortel.id}&fields=id`, 'PATCH', {});
    } catch { gebundeld = false; }   // enkel orde in je Drive: de app werkt ook zonder, volgende keer opnieuw
  }
  // per jaar één tegelijk: de maand en de categorieën worden samen opgevraagd en mogen geen twee sheets maken
  const bestand = (j, maak) => bezig[j + !!maak] || (bezig[j + !!maak] = (async () => {
    const id = await zoek(j); if (id || !maak) return id;
    let vorig = null; const v = await zoek(j - 1);
    if (v) { const [ov, me] = await waarden(v, [A1('overzicht', 'C1:P'), A1('jan', 'J6:J11')]); vorig = { blokken: blokkenUit(ov), meth: me.map(r => String(r[0] || '').trim()).filter(Boolean) }; }
    const leeg = sjabloon(j, vorig);
    if (v) { const n = (await vraag(`${DRIVE}/${v}?fields=name`)).name.replace(/^(kopie van|copy of)\s+/i, ''); if (vanJaar(n, j - 1)) leeg.properties.title = n.replace(String(j - 1), j); }   // zelfde naam als vorig jaar
    const d = await vraag(SHEETS + '?fields=spreadsheetId', 'POST', leeg); zet(sleutel(j), d.spreadsheetId); gebundeld = false; setTimeout(bundel, 1500);
    return d.spreadsheetId;
  })().finally(() => { delete bezig[j + !!maak]; }));
  async function meta(id, vers) {
    if (!META[id] || vers) META[id] = (await vraag(`${SHEETS}/${id}?fields=sheets.properties(sheetId,title)`)).sheets.map(s => ({ gid: s.properties.sheetId, naam: s.properties.title }));
    return META[id];
  }

  /* ---- de lege sheet, met dezelfde indeling als die van Kwinten ---- */
  const UIT = ['🚗 auto', '⛽ tanken', '🅿️ parkeren', '🚆 transport', '🏠 wonen', '🛒 boodschappen', '🍽️ eten & drinken', '🎬 entertainment', '👕 kleding', '🛍️ winkelen', '🎁 cadeaus', '❤️ gezondheid', '🧴 verzorging', '🏋️ sport', '🐾 huisdieren', '📱 telecom & internet', '💼 werk', '📚 opleiding', '💰 belastingen', '🏦 bank & administratie', '🚫 boetes', '🛏️ accommodatie', '🛡️ verzekeringen', '🔄️ overschrijving'];
  const IN = ['💼 loon', '💶 vergoedingen', '📈 interesten', '💸 terugbetalingen'], METH = ['kaart', 'cash', 'Edenred', 'eco'];
  const K = i => String.fromCharCode(65 + i), serie = (j, m, d) => Math.round(Date.UTC(j, m, d) / 864e5) + 25569;
  function sjabloon(jaar, vorig) {
    const v = x => (x === '' || x == null ? {} : { userEnteredValue: typeof x === 'number' ? { numberValue: x } : x[0] === '=' ? { formulaValue: x } : { stringValue: x } });
    const KOP = { textFormat: { bold: true }, backgroundColorStyle: { rgbColor: { red: .93, green: .9, blue: .85 } } }, kop = x => ({ ...v(x), userEnteredFormat: KOP });
    const oud = (re, st) => { const b = vorig && vorig.blokken.find(b => re.test(b.naam)); return b ? b.rijen.map(r => r.naam) : st; };
    const uit = oud(/^uitgaven/i, UIT), groot = oud(/^grote/i, []), inn = oud(/^inkomst/i, IN), rek = oud(/^rekening/i, ['💰 spaarrekening']), meth = (vorig && vorig.meth.length ? vorig.meth : METH).slice(0, 6);
    const vast = ((vorig && vorig.blokken.find(b => /^vaste/i.test(b.naam))) || { rijen: [] }).rijen;
    // overzicht: per blok een regel per categorie, met de som van elke maand
    const R = [[], ['', '', '', '', ...M.map(m => m.toUpperCase())]], plek = [], rij = (naam, cellen) => R.push(['', '', `=SUM(E${R.length + 1}:P${R.length + 1})`, naam, ...cellen]);
    const blok = (naam, namen, leeg, min = '') => {
      R.push(['', '', naam]); plek.push(R.length - 1);
      [...namen, ...Array(leeg).fill('')].forEach(n => { const r = R.length + 1; rij(n, M.map(m => `=IF($D${r}="";"";${min}SUMIF(${m}!$F$4:$F;$D${r};${m}!$D$4:$D))`)); }); R.push([]);
    };
    blok('uitgaven', uit, 3); blok('grote aankopen / onverwachte kosten', groot, Math.max(3, 8 - groot.length));
    R.push(['', '', 'vaste kosten']); plek.push(R.length - 1); vast.forEach(r => rij(r.naam, r.m.map(n => n || ''))); R.push([], []);
    blok('inkomsten', inn, 3); blok('rekeningen', rek, 0, '-');
    const eur = { numberFormat: { type: 'NUMBER', pattern: '#,##0.00' } }, dag = { numberFormat: { type: 'DATE', pattern: 'dd/mm/yyyy' } };
    const breedte = (sheetId, van, tot, px) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: van, endIndex: tot }, properties: { pixelSize: px }, fields: 'pixelSize' } });
    const rows = (R, n, kopRijen = [], fmt = {}) => Array.from({ length: n }, (_, i) => ({ values: Array.from({ length: Math.max(fmt.kol || 0, (R[i] || []).length) }, (_, c) => { const x = (R[i] || [])[c]; return kopRijen.includes(i) && x ? kop(x) : { ...v(x), ...(fmt[c] && i >= fmt.van ? { userEnteredFormat: fmt[c] } : {}) }; }) }));
    const ovFmt = { van: 2, kol: 16, 2: eur }; for (let c = 4; c < 16; c++) ovFmt[c] = eur;
    const kolommen = l => l.map(px => ({ pixelSize: px }));
    const sheets = [{ properties: { sheetId: 1, title: 'overzicht', gridProperties: { rowCount: Math.max(100, R.length + 20), columnCount: 16, frozenRowCount: 2 } }, data: [{ rowData: rows(R, R.length, [1, ...plek], ovFmt), columnMetadata: kolommen([20, 20, 110, 230, ...M.map(() => 85)]) }] }];
    M.forEach((m, i) => {
      const N = 500, T = [[], [], ['', 'datum', 'aan / van', 'bedrag', 'status', 'categorie', 'notitie', '', '', 'betaalmethodes', 'totaal']], zetCel = (r, c, x) => { (T[r - 1] = T[r - 1] || [])[c] = x; };
      // wat er nog op stond: vul je dat in bij een maand, dan loopt het in de volgende maanden vanzelf door
      meth.forEach((x, k) => { const r = 4 + k; zetCel(r, 1, serie(jaar, i, 1)); zetCel(r, 2, 'resterend bedrag ' + x); zetCel(r, 3, i ? `=IF(${M[i - 1]}!$D${r}="";"";${M[i - 1]}!$K${r + 2})` : ''); zetCel(r, 4, x); });
      zetCel(5, 9, 'pending'); for (let k = 0; k < 6; k++) zetCel(6 + k, 9, i ? `=IF(jan!$J${6 + k}="";"";jan!$J${6 + k})` : meth[k] || '');
      for (let r = 5; r < 12; r++) zetCel(r, 10, `=IF($J${r}="";"";SUMIF($E$4:$E;$J${r};$D$4:$D))`);
      const bereik = (a, b, x) => ({ sheetId: 10 + i, startRowIndex: 3, endRowIndex: N, startColumnIndex: a, endColumnIndex: b, ...x });
      sheets.push({
        properties: { sheetId: 10 + i, title: m, gridProperties: { rowCount: N, columnCount: 14, frozenRowCount: 3 } },
        data: [{ rowData: rows(T, N, [2], { van: 3, kol: 11, 1: dag, 3: eur, 10: eur }), columnMetadata: kolommen([20, 95, 220, 95, 95, 190, 220, 20, 20, 130, 100]) }],
        _v: bereik,
      });
    });
    // keuzelijsten in de sheet zelf
    sheets.slice(1).forEach(s => { const mag = (van) => ({ condition: { type: 'ONE_OF_RANGE', values: [{ userEnteredValue: van }] }, strict: false, showCustomUi: true });
      s.data[0].rowData.slice(3).forEach(r => { r.values[4].dataValidation = mag('=jan!$J$5:$J$11'); r.values[5].dataValidation = mag(`=overzicht!$D$4:$D$${R.length}`); }); delete s._v; });
    return { properties: { title: naamVan(jaar), locale: 'nl_BE', timeZone: 'Europe/Brussels' }, sheets };
  }

  /* ---- lezen ---- */
  const getal = x => (typeof x === 'number' ? Math.round(x * 100) / 100 : null), tekst = x => String(x == null ? '' : x), cent = n => Math.round((+n || 0) * 100);
  const datum = d => (typeof d === 'number' ? new Date(Math.round((d - 25569) * 864e5)).toISOString().slice(0, 10) : tekst(d));
  const kopRij = v => v.slice(0, 15).findIndex(r => tekst(r[0]).trim().toLowerCase() === 'datum') + 1;
  function rijenUit(v) {   // v: kolommen B tot K, of tot L (wat je zelf natelde)
    const kop = kopRij(v), rijen = [], saldo = [], alle = []; if (!kop) return { kop, rijen, saldo, alle };
    const heeft = {};
    for (let i = kop; i < v.length; i++) {
      const r = v[i]; if (!tekst(r[0]) && !tekst(r[1]) && !tekst(r[2])) continue;
      const start = /^resterend/i.test(tekst(r[1])); if (start && typeof r[2] === 'number') heeft[tekst(r[3]).toLowerCase()] = 1;
      rijen.push({ rij: i + 1, datum: datum(r[0]), wie: tekst(r[1]), bedrag: getal(r[2]), status: tekst(r[3]), cat: tekst(r[4]), notitie: tekst(r[5]), start });
    }
    for (let i = kop; i < Math.min(v.length, kop + 12); i++) {   // een saldo zonder beginbedrag zegt niets: dan niet tonen
      const n = tekst(v[i][8]).trim(), b = v[i][9]; if (!n) { if (alle.length) break; continue; }
      const x = { rij: i + 1, naam: n, bedrag: getal(b), teld: getal(v[i][10]) }; alle.push(x);
      if (n.toLowerCase() === 'pending' ? b : heeft[n.toLowerCase()]) saldo.push(x);
    }
    return { kop, rijen, saldo, alle };
  }
  function blokkenUit(v) {   // v: kolommen C tot P van het tabblad overzicht
    const blokken = []; let blok = null;
    v.forEach((r, i) => {
      const kop = typeof r[0] === 'string' ? r[0].trim() : '', naam = tekst(r[1]), m = M.map((_, k) => getal(r[2 + k]));
      if (kop && !naam.trim()) { blok = { naam: kop, rij: i + 1, rijen: [] }; blokken.push(blok); return; }
      if (!blok || !naam.trim() || (getal(r[0]) === null && m.every(n => n === null))) return;
      blok.rijen.push({ rij: i + 1, naam, totaal: getal(r[0]) || 0, m });
    });
    return blokken.filter(b => b.rijen.length || /^(vaste|grote|inkomst)/i.test(b.naam));
  }
  const kaal = ({ gid, blokken }) => ({ gid, kan: ['naam'], blokken });   // kan: wat de app hier nog mag aanpassen
  async function overzicht(id) {
    const s = (await meta(id)).find(x => x.naam.trim().toLowerCase() === 'overzicht'); if (!s) throw new Error('Het tabblad overzicht staat niet meer in je sheet.');
    const v = (await waarden(id, [A1(s.naam, 'C1:P')]))[0]; return { gid: s.gid, blokken: blokkenUit(v), leeg: r => !(v[r - 1] || []).some(x => x !== '') };
  }
  async function info(jaar, id) {
    if (!id) return { jaar, tabs: [], url: '', cats: [...UIT, ...IN, '💰 spaarrekening'], status: [...METH, 'pending'], meth: METH, catTel: {}, wies: [] };
    const alle = await meta(id, true), ov = alle.find(s => s.naam.trim().toLowerCase() === 'overzicht'), rest = alle.filter(s => s !== ov);
    const v = await waarden(id, [...rest.map(s => A1(s.naam, 'B1:K')), ...(ov ? [A1(ov.naam, 'C1:P')] : [])]), tabs = [], catTel = {}, wies = {}; let meth = null;
    rest.forEach((s, i) => {
      if (!kopRij(v[i])) return; const maand = M.indexOf(s.naam.toLowerCase()), { rijen, kop } = rijenUit(v[i]); tabs.push({ naam: s.naam, gid: s.gid, maand });
      if (maand === 0) { const l = v[i].slice(kop, kop + 12).map(r => tekst(r[8]).trim()), a = l.findIndex(Boolean), b = l.indexOf('', a); meth = a < 0 ? null : l.slice(a, b < 0 ? undefined : b).filter(x => x.toLowerCase() !== 'pending'); }
      rijen.forEach(r => {
        if (r.start) return; if (r.cat) catTel[r.cat] = (catTel[r.cat] || 0) + 1;
        const w = r.wie.trim().toLowerCase(); if (!w) return; const o = wies[w];
        if (!o || o.datum <= r.datum) wies[w] = { wie: r.wie.trim(), cat: r.cat, status: r.status, datum: r.datum, n: ((o || {}).n || 0) + 1 }; else o.n++;
      });
    });
    const cats = ov ? blokkenUit(v[rest.length]).filter(b => !/^vaste/i.test(b.naam)).flatMap(b => b.rijen.map(r => r.naam)) : [];
    meth = meth && meth.length ? meth : METH;
    return { jaar, url: url(id), tabs, cats: cats.length ? cats : Object.keys(catTel), status: [...meth, 'pending'], meth, catTel, wies: Object.values(wies) };
  }
  const url = id => `https://docs.google.com/spreadsheets/d/${id}/edit`;

  /* ---- bewaren ---- */
  function rijVan(b) {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(b.datum || ''), n = Number(b.bedrag); if (!d || !isFinite(n)) throw new Error('datum of bedrag ongeldig');
    return [serie(+d[1], d[2] - 1, +d[3]), tekst(b.wie).slice(0, 200), cent(n) / 100, tekst(b.status).slice(0, 60), tekst(b.cat).slice(0, 100), tekst(b.notitie).slice(0, 500)];
  }
  async function overzichtZet(id, wat, b) {
    const o = await overzicht(id), rij = +b.rij || 0, blok = o.blokken.find(x => (wat === 'beginbedrag' ? /^rekening/i : /^vaste/i).test(x.naam)); if (!blok) throw new Error('blok niet gevonden in overzicht');
    const nu = blok.rijen.find(r => r.rij === rij), dim = (soort, van) => ({ [soort]: { range: { sheetId: o.gid, dimension: 'ROWS', startIndex: van, endIndex: van + 1 }, ...(soort === 'insertDimension' ? { inheritFromBefore: false } : {}) } });
    if (rij) { const w = b.was || {}, m0 = w.m || []; if (!nu || nu.naam !== tekst(w.naam) || cent(nu.totaal) !== cent(w.totaal) || nu.m.some((n, i) => cent(n) !== cent(m0[i]))) throw new Error('veranderd'); }
    const cel = (r, c, w) => ({ updateCells: { start: { sheetId: o.gid, rowIndex: r - 1, columnIndex: c }, rows: [{ values: w.map(x => (x === '' ? {} : { userEnteredValue: typeof x === 'number' ? { numberValue: x } : x.f ? { formulaValue: x.f } : { stringValue: x } })) }], fields: 'userEnteredValue' } }), doe = [];
    if (wat === 'beginbedrag') {
      if (!nu || !/spaar/i.test(nu.naam) || typeof b.bedrag !== 'number' || !isFinite(b.bedrag)) throw new Error('beginbedrag ongeldig');
      doe.push(cel(rij, 2, [{ f: `=SUM(E${rij}:P${rij})+(${cent(b.bedrag)})/100` }]));
    } else if (wat === 'vastwis') { if (!nu) throw new Error('rij ongeldig'); doe.push(blok.rijen.length > 1 ? dim('deleteDimension', rij - 1) : cel(rij, 2, Array(14).fill(''))); }
    else {
      const naam = tekst(b.naam).slice(0, 100), m = b.m; if (!naam.trim() || !Array.isArray(m) || m.length !== 12 || m.some(n => n !== null && !Number.isFinite(n))) throw new Error('naam of bedragen ongeldig');
      const r = rij || (blok.rijen.length ? blok.rijen[blok.rijen.length - 1].rij : blok.rij) + 1;
      // zoals het script: op de lege regel eronder als er daarna nog een vrij is, anders een regel ertussen
      if (!rij && !(o.leeg(r) && o.leeg(r + 1))) doe.push(dim('insertDimension', r - 1), { repeatCell: { range: { sheetId: o.gid, startRowIndex: r - 1, endRowIndex: r, startColumnIndex: 2, endColumnIndex: 16 }, cell: { userEnteredFormat: { numberFormat: { type: 'NUMBER', pattern: '#,##0.00' } } }, fields: 'userEnteredFormat.numberFormat' } });
      doe.push(cel(r, 2, [{ f: `=SUM(E${r}:P${r})` }, naam, ...m.map(n => (n ? cent(n) / 100 : ''))]));
    }
    await wijzigSheet(id, doe); return overzicht(id);
  }
  // een naam onder "grote aankopen" of "inkomsten", zoals finNaamZet in het script: uitgaven met de oude naam krijgen meteen ook de nieuwe
  async function naamZet(id, wat, b) {
    const o = await overzicht(id), rij0 = +b.rij || 0, is = b.blok === 'in' ? /^inkomst/i : /^grote/i, blok = o.blokken.find(x => is.test(x.naam)), klein = x => tekst(x).toLowerCase(); if (!blok) throw new Error('blok niet gevonden in overzicht');
    const nu = blok.rijen.find(r => r.rij === rij0), oud = nu ? nu.naam : '', plek = []; if (rij0 ? !nu || oud !== tekst(b.was) : wat === 'naamwis') throw new Error('veranderd');
    const elders = o.blokken.some(x => x !== blok && !/^vaste/i.test(x.naam) && x.rijen.some(r => klein(r.naam) === klein(oud)));   // dezelfde naam in twee blokken: enkel ontvangsten bij inkomsten, enkel uitgaven bij de rest
    if (rij0) {
      const tabs = (await meta(id, true)).filter(s => s.gid !== o.gid), v = await waarden(id, tabs.map(s => A1(s.naam, 'B1:G')));
      tabs.forEach((s, i) => { const kop = kopRij(v[i]); if (kop) v[i].forEach((r, k) => { if (k >= kop && klein(r[4]) === klein(oud) && !(elders && (r[2] > 0) !== (b.blok === 'in'))) plek.push([s.gid, k]); }); });
    }
    const cel = (sheetId, r, c, x) => ({ updateCells: { start: { sheetId, rowIndex: r, columnIndex: c }, rows: [{ values: [x ? { userEnteredValue: { stringValue: x } } : {}] }], fields: 'userEnteredValue' } });
    if (wat === 'naamwis') { if (plek.length) throw new Error('Er staan nog uitgaven of inkomsten bij.'); await wijzigSheet(id, [cel(o.gid, rij0 - 1, 3, '')]); return overzicht(id); }
    const naam = tekst(b.naam).trim().slice(0, 100); let rij = rij0; const doe = [];
    if (!naam || /^[=+\-<>'@]/.test(naam) || /[*?~]/.test(naam)) throw new Error('Die naam kan niet in je sheet. Begin met een letter, zonder * of ?.');
    if (o.blokken.some(x => !/^vaste/i.test(x.naam) && x.rijen.some(r => r.rij !== rij && klein(r.naam).trim() === klein(naam)))) throw new Error('Die naam staat al in je overzicht.');
    if (!rij) {   // de eerste regel die zijn formules al heeft maar nog geen naam, anders een regel erbij, boven de laatste zodat de som in de titel ze meetelt
      const f = await formules(id, A1((await meta(id)).find(s => s.gid === o.gid).naam, 'C1:E')); let laatste = 0;
      for (let i = blok.rij; i < f.length; i++) { const r = f[i] || [], kop = tekst(r[0]).trim(); if (kop && kop[0] !== '=' && isNaN(kop) && !tekst(r[1]).trim()) break; if (!/SUMIF/i.test(tekst(r[2]))) continue; laatste = i + 1; if (!tekst(r[1]).trim()) { rij = i + 1; break; } }
      if (!laatste) throw new Error('Dat blok heeft geen regel met formules in je sheet.');
      if (!rij) {
        rij = laatste > blok.rij + 1 ? laatste : laatste + 1; const bron = rij === laatste ? laatste + 1 : laatste, ber = r => ({ sheetId: o.gid, startRowIndex: r - 1, endRowIndex: r, startColumnIndex: 2, endColumnIndex: 16 });
        doe.push({ insertDimension: { range: { sheetId: o.gid, dimension: 'ROWS', startIndex: rij - 1, endIndex: rij }, inheritFromBefore: false } }, { copyPaste: { source: ber(bron), destination: ber(rij), pasteType: 'PASTE_NORMAL' } });
      }
    }
    doe.push(cel(o.gid, rij - 1, 3, naam), ...plek.map(([gid, r]) => cel(gid, r, 5, naam)));
    await wijzigSheet(id, doe); return overzicht(id);   // alles in één keer: ofwel lukt het helemaal, ofwel verandert er niets
  }
  // een maand met zijn lichte vakjes: wat er nog op stond (kolom D, soms een formule) en wat je natelde (kolom L)
  async function leesTab(id, s) {
    const [[v], f] = await Promise.all([waarden(id, [A1(s.naam, 'B1:L')]), formules(id, A1(s.naam, 'D1:D27'))]), r = rijenUit(v);
    r.rijen.forEach(x => { if (x.start && tekst((f[x.rij - 1] || [])[0])[0] === '=') x.f = true; }); return r;
  }
  const alsTab = (naam, s, r) => ({ tab: naam, gid: s.gid, rijen: r.rijen, saldo: r.saldo, tellers: r.alle, teller: true });
  async function tellerZet(id, s, b) {
    const t = await leesTab(id, s), k = tekst(b.naam).toLowerCase(), was = b.was || {}, c = n => (typeof n === 'number' ? cent(n) : null), doe = [];
    const st = t.rijen.find(r => r.start && r.status.toLowerCase() === k), x = t.alle.find(x => x.naam.toLowerCase() === k); if (st && st.f && 'start' in b) throw new Error('Dat bedrag rekent je sheet zelf uit.');
    for (const [sl, r, kol, nu] of [['start', st, 3, st && st.bedrag], ['teld', x, 11, x && x.teld]]) {
      if (!(sl in b)) continue; if (!r || (b[sl] !== null && !Number.isFinite(b[sl]))) throw new Error('bedrag ongeldig'); if (c(nu) !== c(was[sl])) throw new Error('veranderd');
      doe.push({ updateCells: { start: { sheetId: s.gid, rowIndex: r.rij - 1, columnIndex: kol }, rows: [{ values: [b[sl] === null ? {} : { userEnteredValue: { numberValue: cent(b[sl]) / 100 } }] }], fields: 'userEnteredValue' } });
    }
    if (doe.length) await wijzigSheet(id, doe); return leesTab(id, s);
  }
  // een kopie van de sheet heeft soms enkel "jan": de maand waarin je iets ingeeft komt erbij als lege kopie van jan
  async function maakMaand(id, jaar, naam) {
    const i = M.indexOf(naam), alle = await meta(id, true), klaar = alle.find(s => s.naam.toLowerCase() === naam); if (klaar) return klaar;
    const jan = alle.find(s => s.naam.toLowerCase() === 'jan'), ov = alle.find(s => s.naam.trim().toLowerCase() === 'overzicht'); if (i < 1 || !jan) throw new Error(`Het tabblad ${naam} staat niet in je sheet.`);
    const [v] = await waarden(id, [A1(jan.naam, 'B1:K')]), { kop, rijen } = rijenUit(v), gid = 202700 + i + Math.floor(Math.random() * 1e6) * 100, zet1 = (sheetId, r, c, w) => ({ updateCells: { start: { sheetId, rowIndex: r - 1, columnIndex: c }, rows: w.map(rij => ({ values: rij.map(x => (x === '' ? {} : { userEnteredValue: typeof x === 'number' ? { numberValue: x } : { formulaValue: x } })) })), fields: 'userEnteredValue' } });
    if (!kop) throw new Error('Het tabblad jan heeft geen kolom "datum" meer.');
    const plaats = Math.max(...alle.map((s, k) => (M.indexOf(s.naam.toLowerCase()) >= 0 && M.indexOf(s.naam.toLowerCase()) < i ? k + 1 : 0)));
    const doe = [{ duplicateSheet: { sourceSheetId: jan.gid, insertSheetIndex: plaats, newSheetId: gid, newSheetName: naam } }];
    let eerste = true; rijen.forEach(r => { if (r.start) { doe.push(zet1(gid, r.rij, 1, [[eerste ? serie(jaar, i, 1) : `=B${rijen[0].rij}`]]), zet1(gid, r.rij, 3, [['']])); eerste = false; } else doe.push(zet1(gid, r.rij, 1, [Array(6).fill('')])); });
    doe.push(zet1(gid, kop + 1, 11, Array(9).fill([''])));   // kolom L: wat je zelf natelde in jan
    if (ov) {   // het overzicht leest de nieuwe maand met dezelfde formules als jan
      const f = (await vraag(`${SHEETS}/${id}/values/${encodeURIComponent(A1(ov.naam, 'E1:E'))}?valueRenderOption=FORMULA`)).values || [];
      f.forEach((c, r) => { const x = tekst(c[0]); if (x[0] === '=' && /\bjan!/i.test(x)) doe.push(zet1(ov.gid, r + 1, 4 + i, [[x.replace(/\bjan!/gi, naam + '!')]])); });
    }
    await wijzigSheet(id, doe); return (await meta(id, true)).find(s => s.naam === naam);
  }
  // één wijziging tegelijk: anders kiezen twee uitgaven dezelfde lege rij
  let rijtje = Promise.resolve(); const omBeurten = f => { const p = rijtje.then(f, f); rijtje = p.catch(() => {}); return p; };
  async function doe(wat, jaar, p, b) {
    const id = await bestand(jaar, wat === 'nieuw'), leeg = { rijen: [], saldo: [] };   // pas een nieuwe sheet als je iets ingeeft en er nog geen is
    if (wat === 'info') {
      if (id) { const f = await vraag(`${DRIVE}/${id}?fields=trashed`); if (f.trashed) throw Object.assign(new Error('weg'), { status: 404 }); setTimeout(bundel, 1500); }
      return info(jaar, id);
    }
    if (!id && wat === 'tab' && jaar >= new Date().getFullYear()) return { tab: p.tab, ...leeg };
    if (!id) throw new Error(`Voor ${jaar} is er nog geen sheet.`);
    if (wat === 'overzicht') return { ...kaal(await overzicht(id)), jaar: String(jaar), url: url(id) };
    if (['vast', 'vastwis', 'beginbedrag'].includes(wat)) return { ...kaal(await omBeurten(() => overzichtZet(id, wat, b))), jaar: String(jaar), url: url(id) };
    if (['naam', 'naamwis'].includes(wat)) return { ...kaal(await omBeurten(() => naamZet(id, wat, b))), jaar: String(jaar), url: url(id) };
    const naam = tekst(b ? b.tab : p.tab), vind = l => l.find(x => x.naam === naam) || l.find(x => x.naam.toLowerCase() === naam);
    let s = vind(await meta(id)) || vind(await meta(id, true));
    if (!s && wat === 'tab' && M.includes(naam)) return { tab: naam, ...leeg };
    if (!s && wat === 'nieuw' && M.includes(naam)) s = await omBeurten(() => maakMaand(id, jaar, naam));
    if (!s) throw new Error(`Het tabblad ${naam} staat niet in je sheet.`);
    if (wat === 'tab') return alsTab(naam, s, await leesTab(id, s));
    if (wat === 'teller') return alsTab(naam, s, await omBeurten(() => tellerZet(id, s, b)));
    return omBeurten(async () => {
      const v = (await waarden(id, [A1(s.naam, 'B1:G')]))[0], kop = kopRij(v), rij = +b.rij; if (!kop) throw new Error(`Het tabblad ${naam} heeft geen kolom "datum" meer.`);
      if (wat === 'nieuw') {
        // al eens verstuurd zonder antwoord? dan staat ze misschien al op de rij van toen: niet dubbel zetten
        const w = rijVan(b), k = 'fin-poging', oud = JSON.parse(lees(k) || 'null'), rij0 = oud && oud.uid === b.uid && v[oud.rij - 1];
        if (rij0 && w.every((x, i) => (typeof x === 'number' ? cent(x) === cent(rij0[i]) : x === tekst(rij0[i])))) return { ok: true, dubbel: true, rij: oud.rij };
        const r = Math.max(kop, v.findLastIndex(r => tekst(r[0]) || tekst(r[1]) || tekst(r[2])) + 1) + 1;
        if (b.uid) zet(k, JSON.stringify({ uid: b.uid, rij: r })); await schrijfNieuw(id, s, r, w); return { ok: true, rij: r };
      }
      if (!(rij > kop)) throw new Error('rij ongeldig');
      const nu = v[rij - 1] || []; if (b.was && (tekst(nu[1]) !== tekst(b.was.wie) || cent(nu[2]) !== cent(b.was.bedrag))) throw new Error('veranderd');
      if (wat === 'wijzig') await schrijf(id, A1(s.naam, `B${rij}:G${rij}`), rijVan(b));
      else if (wat === 'wis') await wijzigSheet(id, [{ deleteRange: { range: { sheetId: s.gid, startRowIndex: rij - 1, endRowIndex: rij, startColumnIndex: 1, endColumnIndex: 7 }, shiftDimension: 'ROWS' } }]);
      else throw new Error('onbekend');
      return { ok: true };
    });
  }
  async function schrijfNieuw(id, s, r, w) {
    try { await schrijf(id, A1(s.naam, `B${r}:G${r}`), w); }
    catch (e) { if (!/exceeds grid/i.test(e.message)) throw e; await wijzigSheet(id, [{ appendDimension: { sheetId: s.gid, dimension: 'ROWS', length: 200 } }]); await schrijf(id, A1(s.naam, `B${r}:G${r}`), w); }
  }
  async function api(wat, p = {}, b = null) {
    const jaar = +String(p.jaar || new Date().getFullYear()).replace(/\D/g, '').slice(0, 4);
    try { return await doe(wat, jaar, p, b); }
    catch (e) {   // je gooide de sheet weg of ze is verhuisd: opnieuw zoeken
      if (e.status !== 404 || !lees(sleutel(jaar))) throw e;
      zet(sleutel(jaar), null); return doe(wat, jaar, p, b);
    }
  }
  return { laad, login, bewaarToken, token, api, sjabloon, lijst, koppel, twijfel, houd: j => zet(keuze(j), '1') };
})();
