(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const $ = (id) => document.getElementById(id);

  const S = {
    session: null,
    user: null, houses: [], islands: [], islandPos: {},
    current: null, editingId: null, view: 'signin', formLoc: null
  };

  /* ---------------- helpers ---------------- */
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (_) {} },
    del(k) { try { localStorage.removeItem(k); } catch (_) {} }
  };

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => { t.hidden = true; }, 2600);
  }

  function busy(on) { $('loading').hidden = !on; }

  function norm(s) {
    return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function decodeJwt(t) {
    try {
      const p = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
      const json = decodeURIComponent(atob(p).split('').map(c =>
        '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
      return JSON.parse(json);
    } catch (_) { return {}; }
  }

  function dirUrl(h) {
    return 'https://www.google.com/maps/dir/?api=1&destination=' + h.lat + ',' + h.lng;
  }

  /* ---------------- theme: dark / light / system ---------------- */
  const THEMES = ['dark', 'light', 'system'];
  function applyTheme(mode) {
    const sys = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    document.documentElement.dataset.theme = mode === 'system' ? sys : mode;
    $('themeBtn').title = 'Theme: ' + mode;
    store.set('ial_theme', mode);
  }
  $('themeBtn').addEventListener('click', () => {
    const cur = store.get('ial_theme') || 'dark';
    const next = THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length];
    applyTheme(next);
    toast('Theme: ' + next);
  });
  applyTheme(store.get('ial_theme') || 'dark');

  /* ---------------- views & navigation ---------------- */
  const TITLES = { signin: 'Island Address Log', noaccess: 'Island Address Log', search: 'Island Address Log',
                   detail: 'House', form: 'Add house', deleted: 'Deleted houses' };
  const PARENT = { detail: 'search', form: null, deleted: 'search' };

  function show(view, title, push) {
    document.querySelectorAll('.view').forEach(v => { v.hidden = v.id !== 'v-' + view; });
    S.view = view;
    $('title').textContent = title || TITLES[view];
    const inner = view === 'detail' || view === 'form' || view === 'deleted';
    $('backBtn').hidden = !inner;
    $('menuBtn').hidden = !S.user;
    $('menu').hidden = true;
    if (push && inner) history.pushState({ v: view }, '');
    window.scrollTo(0, 0);
  }

  function goBack() {
    if (S.view === 'form') {
      if (S.editingId && S.current) openDetail(S.current, false); else show('search');
    } else if (PARENT[S.view]) {
      show(PARENT[S.view]);
      if (S.view === 'search') renderResults();
    }
  }
  $('backBtn').addEventListener('click', () => { history.state && history.state.v ? history.back() : goBack(); });
  window.addEventListener('popstate', () => { if (S.user) goBack(); });

  $('menuBtn').addEventListener('click', (e) => { e.stopPropagation(); $('menu').hidden = !$('menu').hidden; });
  document.addEventListener('click', (e) => { if (!$('menu').contains(e.target)) $('menu').hidden = true; });

  /* ---------------- sign-in (once per phone) ---------------- */
  const SKEY = 'ial_session', EKEY = 'ial_email';
  S.session = store.get(SKEY);
  let autoPrompt = !S.session;   // offer Google's pop-up only on a first visit

  function initGsi() {
    if (!window.google || !google.accounts || !google.accounts.id) { setTimeout(initGsi, 150); return; }
    google.accounts.id.initialize({ client_id: CFG.CLIENT_ID, callback: onCredential, auto_select: false });
    google.accounts.id.renderButton($('gsiBtn'), { theme: 'filled_black', size: 'large', shape: 'pill', text: 'signin_with' });
    if (autoPrompt && !S.session) { try { google.accounts.id.prompt(); } catch (_) {} }
  }

  async function onCredential(resp) {
    const t = resp && resp.credential;
    if (!t) return;
    const email = decodeJwt(t).email || '';
    store.set(EKEY, email);
    $('signinMsg').textContent = '';
    busy(true);
    try {
      const d = await post({ action: 'login', idToken: t });
      S.session = d.session;
      store.set(SKEY, d.session);
    } catch (e) {
      busy(false);
      if (e.code === 'forbidden') showNoAccess();
      else $('signinMsg').textContent = e.message;
      return;
    }
    busy(false);
    await loadAll(true);
  }

  function clearSession() {
    S.session = null; S.user = null; S.houses = [];
    store.del(SKEY);
  }

  function showNoAccess() {
    clearSession();
    $('noaccessEmail').textContent = store.get(EKEY) || '';
    show('noaccess');
  }

  function sessionExpired(msg) {
    clearSession();
    show('signin');
    $('signinMsg').textContent = msg || 'Please sign in again.';
  }

  function signOut() {
    autoPrompt = false;
    const key = S.session;
    clearSession();
    try { google.accounts.id.disableAutoSelect(); } catch (_) {}
    $('signinMsg').textContent = 'Signed out.';
    show('signin');
    if (key) post({ action: 'logout', session: key }).catch(() => {});
  }
  $('signOutBtn').addEventListener('click', signOut);
  $('otherAccountBtn').addEventListener('click', signOut);

  /* ---------------- API ---------------- */
  class ApiError extends Error { constructor(code, msg, data) { super(msg); this.code = code; this.data = data; } }

  async function post(payload) {
    const fd = new FormData();
    fd.append('payload', JSON.stringify(payload));
    let data;
    try {
      const res = await fetch(CFG.API_URL, { method: 'POST', body: fd });
      data = await res.json();
    } catch (e) {
      throw new ApiError('network', 'Could not reach the server. Check your connection.');
    }
    if (!data.ok) throw new ApiError(data.error, data.message || data.error, data);
    return data;
  }

  async function api(action, extra) {
    if (!S.session) { sessionExpired('Please sign in.'); throw new ApiError('auth', 'Sign in required'); }
    try {
      return await post(Object.assign({ action: action, session: S.session }, extra || {}));
    } catch (e) {
      if (e.code === 'auth') sessionExpired(e.message);
      throw e;
    }
  }

  async function loadAll(first) {
    busy(true);
    try {
      const d = await api('list');
      S.user = d.user; S.houses = d.houses || []; S.islands = d.islands || []; S.islandPos = d.islandPos || {};
      $('menuUser').textContent = S.user.email + ' · ' + S.user.role;
      const isEditor = S.user.role === 'Editor';
      $('addBtn').hidden = !isEditor;
      $('deletedBtn').hidden = !isEditor;
      fillIslands();
      if (first || S.view === 'search') { show('search'); renderResults(); goToIsland($('islandFilter').value); }
    } catch (e) {
      if (e.code === 'forbidden') {
        showNoAccess();
      } else if (e.code !== 'auth') {
        toast(e.message);
        if (first) { show('signin'); $('signinMsg').textContent = e.message; }
      }
    } finally { busy(false); }
  }
  $('refreshBtn').addEventListener('click', () => loadAll(false).then(() => toast('List updated')));

  /* ---------------- search ---------------- */
  function fillIslands() {
    const used = S.houses.map(h => h.island);
    const all = Array.from(new Set(S.islands.concat(used))).filter(Boolean).sort();
    const f = $('islandFilter'), keep = f.value;
    f.length = 1;
    all.forEach(i => f.add(new Option(i, i)));
    f.value = all.indexOf(keep) >= 0 ? keep : '';
    const fi = $('fIsland');
    fi.length = 0;
    fi.add(new Option('Select island…', ''));
    (S.islands.length ? S.islands : all).forEach(i => fi.add(new Option(i, i)));
    if (S.user && S.user.role === 'Editor') fi.add(new Option('＋ Add new island…', '__new__'));
  }

  let lastIsland = '';
  $('fIsland').addEventListener('focus', () => { lastIsland = $('fIsland').value; });
  $('fIsland').addEventListener('change', async () => {
    const sel = $('fIsland');
    if (sel.value !== '__new__') {
      lastIsland = sel.value;
      if (sel.value && !S.formLoc && formMap) islandPosition(sel.value).then(p => { if (p && !S.formLoc) formMap.setView(p, CFG.ISLAND_ZOOM || 15); });
      return;
    }
    sel.value = lastIsland;
    const name = (prompt('New island name (same style as the others, e.g. "Hdh. Kulhudhuffushi"):') || '').trim();
    if (!name) return;
    busy(true);
    try {
      const d = await api('addIsland', { name: name });
      S.islands = d.islands;
      S.islandPos = d.islandPos || S.islandPos;
      fillIslands();
      sel.value = d.island;
      lastIsland = d.island;
      toast(d.existed ? 'Already in the list — selected' : 'Island added');
    } catch (e) { if (e.code !== 'auth') $('formMsg').textContent = e.message; }
    finally { busy(false); }
  });

  function renderResults() {
    const q = norm($('q').value);
    const island = $('islandFilter').value;
    let list = S.houses.filter(h => (!island || h.island === island) && (!q || norm(h.house).indexOf(q) >= 0));
    list.sort((a, b) => {
      if (q) {   // names that start with the query first
        const as = norm(a.house).indexOf(q) === 0 ? 0 : 1, bs = norm(b.house).indexOf(q) === 0 ? 0 : 1;
        if (as !== bs) return as - bs;
      }
      return a.house.localeCompare(b.house) || a.island.localeCompare(b.island);
    });
    const ul = $('results');
    ul.textContent = '';
    const searching = !!q;
    ul.hidden = !searching;
    $('homeMap').hidden = searching;
    $('homeMsg').hidden = searching;
    $('count').textContent = searching ? list.length + (list.length === 1 ? ' match' : ' matches') : '';
    if (!searching) { if (homeMap) setTimeout(() => homeMap.invalidateSize(), 30); return; }
    if (!list.length) {
      ul.appendChild(el('li', 'empty', S.houses.length ? 'No house matches.' : 'No houses yet.'));
      return;
    }
    list.slice(0, 200).forEach(h => {
      const li = el('li');
      li.tabIndex = 0;
      li.appendChild(el('div', 'r-house', h.house));
      li.appendChild(el('div', 'r-island', h.island + (h.ward ? ' · ' + h.ward : '')));
      if (h.landmark) li.appendChild(el('div', 'r-landmark', h.landmark));
      li.addEventListener('click', () => openDetail(h, true));
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter') openDetail(h, true); });
      ul.appendChild(li);
    });
  }
  $('q').addEventListener('input', renderResults);
  $('islandFilter').addEventListener('change', () => { renderResults(); goToIsland($('islandFilter').value); });

  /* ---------------- home map: shows the chosen island, never saved houses ---------------- */
  let homeMap;
  const GEO_KEY = 'ial_geo';

  function cachedGeo() { try { return JSON.parse(store.get(GEO_KEY) || '{}'); } catch (_) { return {}; } }

  // Position for an island: Islands tab → middle of its saved houses → OpenStreetMap search
  async function islandPosition(name) {
    if (S.islandPos[name]) return S.islandPos[name];
    const own = S.houses.filter(h => h.island === name);
    if (own.length) {
      return [own.reduce((a, h) => a + h.lat, 0) / own.length, own.reduce((a, h) => a + h.lng, 0) / own.length];
    }
    const cache = cachedGeo();
    if (cache[name]) return cache[name];
    const bare = name.replace(/^[^.]{1,4}\.\s*/, '');            // "Ha. Dhidhoo" -> "Dhidhoo"
    try {
      const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=mv&q=' +
        encodeURIComponent(bare + ', Maldives');
      const r = await (await fetch(url, { headers: { 'Accept-Language': 'en' } })).json();
      if (r && r[0]) {
        const pos = [parseFloat(r[0].lat), parseFloat(r[0].lon)];
        cache[name] = pos; store.set(GEO_KEY, JSON.stringify(cache));
        return pos;
      }
    } catch (_) {}
    return null;
  }

  async function goToIsland(name) {
    if (!homeMap) homeMap = makeMap('homeMap');
    setTimeout(() => homeMap.invalidateSize(), 30);
    $('homeMsg').textContent = '';
    if (!name) {
      const pts = Object.keys(S.islandPos).map(k => S.islandPos[k]);
      if (pts.length > 1) homeMap.fitBounds(pts, { padding: [30, 30], maxZoom: 13 });
      else homeMap.setView(CFG.DEFAULT_CENTER || [4.2, 73.5], pts.length ? 14 : 10);
      return;
    }
    const pos = await islandPosition(name);
    if ($('islandFilter').value !== name) return;                // user picked another meanwhile
    if (pos) homeMap.setView(pos, CFG.ISLAND_ZOOM || 15);
    else $('homeMsg').textContent = 'Map position for ' + name + ' is not known yet. Add Lat and Lng for it in the Islands tab.';
  }

  /* ---------------- maps ---------------- */
  function makeMap(id) {
    const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: 'Imagery &copy; Esri' });
    const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' });
    const m = L.map(id, { layers: [sat], zoomControl: true });
    L.control.layers({ Satellite: sat, Street: street }, null, { position: 'topright' }).addTo(m);
    m.setView(CFG.DEFAULT_CENTER || [4.2, 73.5], CFG.DEFAULT_ZOOM || 15);
    return m;
  }
  let detailMap, detailMarker, formMap, formMarker;

  /* ---------------- detail ---------------- */
  function openDetail(h, push) {
    S.current = h;
    show('detail', h.house, push);
    $('dHouse').textContent = h.house;
    $('dIsland').textContent = h.island + (h.ward ? ' · ' + h.ward : '');
    $('dLandmark').textContent = h.landmark || '';
    $('dLandmark').hidden = !h.landmark;
    $('dMeta').textContent = h.updatedBy ? 'Last updated by ' + h.updatedBy +
      (h.updatedAt ? ' · ' + new Date(h.updatedAt).toLocaleDateString() : '') : '';
    $('dirBtn').href = dirUrl(h);
    $('editRow').hidden = !(S.user && S.user.role === 'Editor');
    if (!detailMap) detailMap = makeMap('detailMap');
    setTimeout(() => {
      detailMap.invalidateSize();
      detailMap.setView([h.lat, h.lng], 18);
      if (detailMarker) detailMarker.setLatLng([h.lat, h.lng]);
      else detailMarker = L.marker([h.lat, h.lng]).addTo(detailMap);
    }, 30);
  }

  $('editBtn').addEventListener('click', () => openForm(S.current));
  $('deleteBtn').addEventListener('click', async () => {
    const h = S.current;
    if (!confirm('Delete "' + h.house + ', ' + h.island + '"?\nIt can be restored from Deleted houses.')) return;
    busy(true);
    try {
      await api('delete', { id: h.id });
      S.houses = S.houses.filter(x => x.id !== h.id);
      toast('Deleted');
      show('search'); renderResults();
    } catch (e) { if (e.code !== 'auth') toast(e.message); }
    finally { busy(false); }
  });

  /* ---------------- add / edit form ---------------- */
  function setFormLoc(lat, lng, info) {
    S.formLoc = { lat: +(+lat).toFixed(6), lng: +(+lng).toFixed(6) };
    if (formMarker) formMarker.setLatLng([lat, lng]);
    else {
      formMarker = L.marker([lat, lng], { draggable: true }).addTo(formMap);
      formMarker.on('dragend', () => {
        const p = formMarker.getLatLng();
        setFormLoc(p.lat, p.lng, 'Pin moved');
      });
    }
    $('locInfo').textContent = (info ? info + ' · ' : '') + S.formLoc.lat + ', ' + S.formLoc.lng;
  }

  function openForm(h) {
    S.editingId = h ? h.id : null;
    show('form', h ? 'Edit house' : 'Add house', !h);
    if (h) history.replaceState({ v: 'form' }, '');
    $('formMsg').textContent = '';
    $('pasteInput').value = '';
    $('fHouse').value = h ? h.house : '';
    $('fIsland').value = h ? h.island : ($('islandFilter').value || '');
    $('fWard').value = h ? h.ward : '';
    $('fLandmark').value = h ? h.landmark : '';
    if (!formMap) {
      formMap = makeMap('formMap');
      formMap.on('click', (e) => setFormLoc(e.latlng.lat, e.latlng.lng, 'Pin placed'));
    }
    if (formMarker) { formMap.removeLayer(formMarker); formMarker = null; }
    S.formLoc = null;
    $('locInfo').textContent = 'Tap the map to place the pin';
    setTimeout(() => {
      formMap.invalidateSize();
      if (h) { formMap.setView([h.lat, h.lng], 18); setFormLoc(h.lat, h.lng, 'Saved location'); }
      else {
        formMap.setView(CFG.DEFAULT_CENTER || [4.2, 73.5], CFG.DEFAULT_ZOOM || 15);
        if ($('fIsland').value) islandPosition($('fIsland').value).then(p => { if (p && !S.formLoc) formMap.setView(p, CFG.ISLAND_ZOOM || 15); });
      }
    }, 30);
  }
  $('addBtn').addEventListener('click', () => openForm(null));

  $('gpsBtn').addEventListener('click', () => {
    if (!navigator.geolocation) { $('formMsg').textContent = 'GPS is not available on this device.'; return; }
    const b = $('gpsBtn');
    b.disabled = true; b.textContent = '◎ Locating…';
    navigator.geolocation.getCurrentPosition((pos) => {
      b.disabled = false; b.textContent = '◎ Use my location';
      const { latitude, longitude, accuracy } = pos.coords;
      formMap.setView([latitude, longitude], 19);
      setFormLoc(latitude, longitude, 'GPS ±' + Math.round(accuracy) + ' m');
      $('formMsg').textContent = accuracy > 30 ? 'GPS accuracy is low — check the pin on the map and drag it if needed.' : '';
    }, (err) => {
      b.disabled = false; b.textContent = '◎ Use my location';
      $('formMsg').textContent = err.code === 1
        ? 'Location permission denied. Allow it in your browser, or tap the map instead.'
        : 'Could not get your location. Tap the map to place the pin.';
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  });

  function parseLocation(text) {
    const s = String(text || '').trim();
    const pats = [
      /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,
      /[?&](?:q|query|destination|ll|center)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i,
      /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,
      /^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/
    ];
    for (const p of pats) {
      const m = s.match(p);
      if (m) {
        const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
        if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
      }
    }
    return null;
  }

  $('pasteBtn').addEventListener('click', () => {
    const v = $('pasteInput').value;
    const loc = parseLocation(v);
    if (!loc) {
      $('formMsg').textContent = /goo\.gl|maps\.app/.test(v)
        ? 'Short links can\'t be read. Open it in Google Maps, then copy the coordinates (long-press the pin).'
        : 'Could not find coordinates in that text.';
      return;
    }
    $('formMsg').textContent = '';
    formMap.setView([loc.lat, loc.lng], 18);
    setFormLoc(loc.lat, loc.lng, 'Pasted');
  });

  async function save(force) {
    const data = {
      house: $('fHouse').value.trim(), island: $('fIsland').value,
      ward: $('fWard').value.trim(), landmark: $('fLandmark').value.trim(),
      lat: S.formLoc && S.formLoc.lat, lng: S.formLoc && S.formLoc.lng
    };
    if (!data.house) { $('formMsg').textContent = 'Enter the house name.'; return; }
    if (!data.island) { $('formMsg').textContent = 'Select the island.'; return; }
    if (!S.formLoc) { $('formMsg').textContent = 'Set the location: GPS, tap the map, or paste.'; return; }
    $('formMsg').textContent = '';
    busy(true);
    try {
      const d = S.editingId
        ? await api('update', { id: S.editingId, data: data, force: !!force })
        : await api('add', { data: data, force: !!force });
      const h = d.house;
      S.houses = S.houses.filter(x => x.id !== h.id).concat([h]);
      fillIslands();
      toast(S.editingId ? 'Saved' : 'House added');
      S.editingId = null;
      openDetail(h, false);
      history.replaceState({ v: 'detail' }, '');
    } catch (e) {
      if (e.code === 'duplicate') {
        busy(false);
        const x = e.data.existing;
        if (confirm('"' + x.house + '" already exists on ' + x.island +
          (x.landmark ? ' (' + x.landmark + ')' : '') + '.\n\nSave this one anyway?')) { await save(true); return; }
      } else if (e.code !== 'auth') {
        $('formMsg').textContent = e.message;
      }
    } finally { busy(false); }
  }
  $('houseForm').addEventListener('submit', (e) => { e.preventDefault(); save(false); });

  /* ---------------- deleted ---------------- */
  $('deletedBtn').addEventListener('click', async () => {
    $('menu').hidden = true;
    busy(true);
    try {
      const d = await api('deleted');
      show('deleted', null, true);
      const ul = $('deletedList');
      ul.textContent = '';
      if (!d.houses.length) { ul.appendChild(el('li', 'empty', 'Nothing deleted.')); return; }
      d.houses.sort((a, b) => a.house.localeCompare(b.house)).forEach(h => {
        const li = el('li');
        li.style.cursor = 'default';
        li.appendChild(el('div', 'r-house', h.house));
        li.appendChild(el('div', 'r-island', h.island));
        li.appendChild(el('div', 'r-landmark', 'Deleted by ' + h.updatedBy));
        const row = el('div', 'row');
        const b = el('button', 'btn', 'Restore');
        b.addEventListener('click', async () => {
          busy(true);
          try {
            await api('restore', { id: h.id });
            S.houses.push(h);
            li.remove();
            toast('Restored');
          } catch (e) { if (e.code !== 'auth') toast(e.message); }
          finally { busy(false); }
        });
        row.appendChild(b);
        li.appendChild(row);
        ul.appendChild(li);
      });
    } catch (e) { if (e.code !== 'auth') toast(e.message); }
    finally { busy(false); }
  });

  /* ---------------- start ---------------- */
  if (!CFG.CLIENT_ID || /PASTE_/.test(CFG.CLIENT_ID) || !CFG.API_URL || /PASTE_/.test(CFG.API_URL)) {
    $('signinMsg').textContent = 'Setup needed: fill in config.js (see README).';
  }
  initGsi();
  if (S.session) loadAll(true);   // signed in before on this phone: go straight to the list

  // exposed for tests only
  window.__ial = { parseLocation, norm, homeView: () => homeMap && [homeMap.getCenter(), homeMap.getZoom()] };
})();
