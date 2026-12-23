// イントロクイズ用 Spotify 連携（PKCE認証 + Web Playback SDK + Web API）
// クライアントIDは先生の端末のlocalStorageにだけ保存します（秘密の鍵は使いません）
(function () {
  const LS = 'intro-spotify-v1';
  const SCOPES = 'streaming user-read-email user-read-private user-read-playback-state user-modify-playback-state user-library-read playlist-read-private playlist-read-collaborative';
  const REDIRECT = location.origin + '/intro';
  let cfg = {};
  try { cfg = JSON.parse(localStorage.getItem(LS)) || {}; } catch {}
  const saveCfg = () => { try { localStorage.setItem(LS, JSON.stringify(cfg)); } catch {} };

  const Sp = {
    redirectUri: REDIRECT,
    ready: false,          // ブラウザ内プレーヤーの準備ができたか
    sdkDeviceId: null,
    playing: false,
    onChange: () => {},    // 状態が変わったら画面側で再描画
    get clientId() { return cfg.clientId || ''; },
    get loggedIn() { return !!cfg.refresh; },
    get deviceId() { return cfg.deviceId || Sp.sdkDeviceId; },
    setDevice(id) { cfg.deviceId = id || null; saveCfg(); Sp.onChange(); },
    setClientId(id) { cfg.clientId = id.trim(); saveCfg(); Sp.onChange(); },
    logout() { cfg = { clientId: cfg.clientId }; saveCfg(); Sp.onChange(); },
  };

  // ---- 認証（PKCE：秘密の鍵を使わない安全な方式） ----
  const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  Sp.login = async function () {
    if (!cfg.clientId) { alert('先にクライアントIDを入力してください'); return; }
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    sessionStorage.setItem('sp-verifier', verifier);
    const q = new URLSearchParams({ client_id: cfg.clientId, response_type: 'code', redirect_uri: REDIRECT,
      code_challenge_method: 'S256', code_challenge: challenge, scope: SCOPES });
    location.href = 'https://accounts.spotify.com/authorize?' + q;
  };
  async function tokenRequest(params) {
    const r = await fetch('https://accounts.spotify.com/api/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.clientId, ...params }) });
    if (!r.ok) throw new Error('token ' + r.status);
    const j = await r.json();
    cfg.access = j.access_token; cfg.expires = Date.now() + (j.expires_in - 60) * 1000;
    if (j.refresh_token) cfg.refresh = j.refresh_token;
    saveCfg();
  }
  async function handleRedirect() {
    const p = new URLSearchParams(location.search);
    if (!p.get('code')) return;
    history.replaceState(null, '', '/intro');
    try {
      await tokenRequest({ grant_type: 'authorization_code', code: p.get('code'), redirect_uri: REDIRECT,
        code_verifier: sessionStorage.getItem('sp-verifier') || '' });
    } catch (e) { alert('Spotifyへの接続に失敗しました。クライアントIDと登録したURLを確認してください。'); }
  }
  async function token() {
    if (!cfg.refresh) return null;
    if (!cfg.access || Date.now() > cfg.expires) {
      try { await tokenRequest({ grant_type: 'refresh_token', refresh_token: cfg.refresh }); }
      catch { Sp.logout(); return null; }
    }
    return cfg.access;
  }
  Sp.token = token;

  async function api(method, path, body) {
    const t = await token(); if (!t) throw new Error('not logged in');
    const r = await fetch('https://api.spotify.com/v1' + path, { method,
      headers: { Authorization: 'Bearer ' + t, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    if (r.status === 204) return null;
    const txt = await r.text();
    if (!r.ok) throw new Error(`Spotify ${r.status}: ${txt.slice(0, 120)}`);
    try { return txt ? JSON.parse(txt) : null; } catch { return null; }   // 再生などの操作はJSONでない返事が来ることがある
  }

  // ---- 曲の検索 ----
  Sp.search = async function (q) {
    const j = await api('GET', '/search?' + new URLSearchParams({ q, type: 'track', limit: '10', market: 'from_token' }));
    return (j.tracks?.items || []).map(t => ({
      name: t.name, artist: t.artists.map(a => a.name).join('、'), uri: t.uri,
      img: (t.album.images.at(-2) || t.album.images[0] || {}).url || '' }));
  };

  // ---- プレイリストの曲をすべて取得（URLでもIDでも可） ----
  Sp.playlist = async function (urlOrId) {
    if (urlOrId === 'liked' || /collection\/tracks/.test(urlOrId)) return likedTracks();   // お気に入りの曲
    const id = (String(urlOrId).match(/playlist[/:]([A-Za-z0-9]+)/) || [, String(urlOrId).trim()])[1];
    const out = [];
    let path = `/playlists/${id}/items?limit=50&market=from_token`, triedOld = false;
    while (path && out.length < 500) {
      let j;
      try { j = await api('GET', path); }
      catch (e) {   // 古い呼び方（/tracks）しか使えない場合に備える
        if (triedOld || out.length) throw e;
        triedOld = true; path = `/playlists/${id}/tracks?limit=50&market=from_token`; continue;
      }
      (j.items || []).forEach(it => {
        const t = it.item || it.track;
        if (t && t.type === 'track' && t.uri && !t.is_local) out.push({
          name: t.name, artist: t.artists.map(a => a.name).join('、'), uri: t.uri,
          img: (t.album.images.at(-2) || t.album.images[0] || {}).url || '' });
      });
      path = j.next ? j.next.replace('https://api.spotify.com/v1', '') : null;
    }
    return out;
  };

  // ---- お気に入りの曲（最大500曲） ----
  async function likedTracks() {
    const out = [];
    let path = '/me/tracks?limit=50&market=from_token';
    while (path && out.length < 500) {
      const j = await api('GET', path);
      (j.items || []).forEach(it => { const t = it.track; if (t && t.uri && !t.is_local) out.push({
        name: t.name, artist: t.artists.map(a => a.name).join('、'), uri: t.uri,
        img: (t.album.images.at(-2) || t.album.images[0] || {}).url || '' }); });
      path = j.next ? j.next.replace('https://api.spotify.com/v1', '') : null;
    }
    return out;
  }

  // ---- 再生する端末の一覧（このPC／スマホのSpotifyアプリなど） ----
  Sp.devices = async function () { return (await api('GET', '/me/player/devices')).devices || []; };

  // ---- 再生・一時停止 ----
  // Spotifyへの指示は1つずつ順番に送る。「流して」の返事を待つ間に「止めて」が来ても、必ず後から止めるため
  let wantOn = false;       // 最後に出した指示が「流す」か（返事を待っている間も true）
  let stopUntil = 0;        // 止めた直後の3秒間：遅れて鳴り始めたら止め直す
  let seq = 0, last = Promise.resolve();
  function order(on, path, body) {
    const my = ++seq, prev = last;
    wantOn = on; if (!on) stopUntil = Date.now() + 3000;
    const run = (async () => {
      await Promise.race([prev, new Promise(r => setTimeout(r, 5000))]);   // 前の指示の返事を待つ（通信が固まっても5秒まで）
      if (my !== seq) return;   // 待つ間に新しい指示が出ていたら、古い指示は送らない
      try { await api('PUT', path + '?device_id=' + encodeURIComponent(Sp.deviceId || ''), body); }
      catch (e) { if (on && my === seq) wantOn = false; throw e; }
      if (on && my === seq) { Sp.playing = true; Sp.onChange(); }
    })();
    last = run.catch(() => {});
    return run;
  }
  Sp.play = async function (uri) {   // 曲の最初から再生
    if (Sp.player) { try { Sp.player.activateElement().catch(() => {}); } catch {} }
    await order(true, '/me/player/play', { uris: [uri], position_ms: 0 });
  };
  Sp.pause = async function () {
    if (!Sp.playing && !wantOn) return;
    Sp.playing = false; Sp.onChange();
    try { await order(false, '/me/player/pause'); } catch {}
  };
  Sp.resume = async function () {    // 止めた所から続きを再生
    await order(true, '/me/player/play');
  };

  // ---- このブラウザをSpotifyの再生端末にする（PC/Macのブラウザのみ） ----
  window.onSpotifyWebPlaybackSDKReady = () => {
    if (!cfg.refresh) return;
    const player = new Spotify.Player({ name: 'イントロクイズ', volume: 0.9,
      getOAuthToken: cb => token().then(t => t && cb(t)) });
    player.addListener('ready', ({ device_id }) => { Sp.sdkDeviceId = device_id; Sp.ready = true; Sp.onChange(); });
    player.addListener('not_ready', () => { Sp.ready = false; Sp.onChange(); });
    player.addListener('player_state_changed', s => {
      if (!s) return;
      if (!s.paused && !wantOn && Date.now() < stopUntil) { player.pause(); return; }   // 止めた後に遅れて鳴り始めた
      Sp.playing = !s.paused; Sp.onChange();
    });
    player.connect();
    Sp.player = player;
  };

  Sp.init = async function () {
    await handleRedirect();
    if (cfg.refresh) {
      const s = document.createElement('script');
      s.src = 'https://sdk.scdn.co/spotify-player.js';
      document.head.appendChild(s);
    }
    Sp.onChange();
  };
  window.Sp = Sp;
})();
