const statusText = document.getElementById('statusText');
const popoutBtn = document.getElementById('popoutBtn');
const toggleSettingsBtn = document.getElementById('toggleSettingsBtn');
const settingsPanel = document.getElementById('settingsPanel');
const bundleInput = document.getElementById('bundleInput');
const serverUrlInput = document.getElementById('serverUrlInput');
const tokenInput = document.getElementById('tokenInput');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');
const settingsMsg = document.getElementById('settingsMsg');
const collectionInput = document.getElementById('collectionInput');
const rescanBtn = document.getElementById('rescanBtn');
const selectAllBtn = document.getElementById('selectAllBtn');
const grid = document.getElementById('grid');
const emptyState = document.getElementById('emptyState');
const actionMsg = document.getElementById('actionMsg');
const sendBtn = document.getElementById('sendBtn');

let config = { serverUrl: '', token: '' };
let activeTab = null;
let scanned = [];
let selectedUrls = new Set();
let sending = false;
const detachedParam = new URLSearchParams(location.search).get('detached');
const isDetached = detachedParam === '1';
const targetTabIdParam = Number(new URLSearchParams(location.search).get('tabId')) || 0;

function showMsg(el, text, isError = false) {
  if (!text) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = text;
  el.classList.toggle('err', isError);
  el.classList.remove('hidden');
}

function inferSite(url) {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    if (host.includes('instagram.com')) return 'Instagram';
    if (host.includes('pinterest.')) return 'Pinterest';
    if (host === 'x.com' || host.endsWith('.x.com') || host.includes('twitter.com')) return 'X';
    if (host.includes('threads.net')) return 'Threads';
    return host;
  } catch {
    return '';
  }
}

async function pingServer(serverUrl, token) {
  const res = await fetch(`${serverUrl.replace(/\/+$/, '')}/api/references/ping`, {
    headers: { 'X-ComfyMUI-Token': token },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error?.message || `HTTP ${res.status}`);
  }
  return body;
}

function updateSendButton() {
  const count = selectedUrls.size;
  sendBtn.disabled = sending || !config.serverUrl || !config.token || count === 0;
  sendBtn.textContent = sending
    ? '전송 중...'
    : `선택한 이미지 ComfyMUI로 보내기 (${count}장)`;
  selectAllBtn.textContent =
    scanned.length > 0 && selectedUrls.size === scanned.length ? '선택 해제' : '전체 선택';
}

function renderGrid() {
  grid.innerHTML = '';
  if (!scanned.length) {
    emptyState.classList.remove('hidden');
    grid.classList.add('hidden');
    updateSendButton();
    return;
  }
  emptyState.classList.add('hidden');
  grid.classList.remove('hidden');

  for (const item of scanned) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tile${selectedUrls.has(item.url) ? ' selected' : ''}`;
    btn.title = item.alt || `${item.width}×${item.height}`;

    const img = document.createElement('img');
    img.src = item.thumbUrl || item.url;
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    btn.appendChild(img);

    const check = document.createElement('span');
    check.className = 'check';
    check.textContent = selectedUrls.has(item.url) ? '✓' : '';
    btn.appendChild(check);

    if (item.width && item.height) {
      const dim = document.createElement('span');
      dim.className = 'dim';
      dim.textContent = `${item.width}×${item.height}`;
      btn.appendChild(dim);
    }

    btn.addEventListener('click', () => {
      if (sending) return;
      if (selectedUrls.has(item.url)) selectedUrls.delete(item.url);
      else selectedUrls.add(item.url);
      btn.classList.toggle('selected', selectedUrls.has(item.url));
      check.textContent = selectedUrls.has(item.url) ? '✓' : '';
      updateSendButton();
    });

    grid.appendChild(btn);
  }
  updateSendButton();
}

async function scanActiveTab() {
  showMsg(actionMsg, '');
  let tab = null;
  if (targetTabIdParam > 0) {
    try {
      tab = await chrome.tabs.get(targetTabIdParam);
    } catch {
      tab = null;
    }
  } else {
    const [queried] = await chrome.tabs.query({ active: true, currentWindow: true });
    tab = queried || null;
  }
  activeTab = tab;
  if (!tab?.id || !tab.url || !/^https?:\/\//i.test(tab.url)) {
    scanned = [];
    selectedUrls.clear();
    renderGrid();
    return;
  }

  const site = inferSite(tab.url);
  if (!collectionInput.value.trim()) {
    collectionInput.value = site || '기본';
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const parseBestSrc = (img) => {
          const srcset = img.getAttribute('srcset') || '';
          if (srcset) {
            let bestUrl = '';
            let bestScore = 0;
            for (const part of srcset.split(',')) {
              const tokens = part.trim().split(/\s+/);
              if (!tokens[0]) continue;
              const desc = tokens[1] || '';
              const score = desc.endsWith('w')
                ? parseFloat(desc)
                : desc.endsWith('x')
                  ? parseFloat(desc) * 1000
                  : 1;
              if (score >= bestScore) {
                bestScore = score;
                bestUrl = tokens[0];
              }
            }
            if (bestUrl) return bestUrl;
          }
          return img.currentSrc || img.src || '';
        };

        const ignoredPattern =
          /(?:profile_pic|s150x150|150x150|75x75|30x30|avatar|favicon|sprite|emoji|static\.cdninstagram\.com\/rsrc)/i;
        const found = [];
        const seen = new Set();

        for (const img of document.querySelectorAll('img')) {
          const rect = img.getBoundingClientRect();
          const w = img.naturalWidth || Math.round(rect.width);
          const h = img.naturalHeight || Math.round(rect.height);
          if (w < 150 || h < 150) continue;
          if (rect.width > 0 && rect.width < 80) continue;

          const url = parseBestSrc(img);
          if (!url || !/^https?:\/\//i.test(url)) continue;
          if (ignoredPattern.test(url)) continue;
          if (seen.has(url)) continue;
          seen.add(url);

          // Skip small circular avatars (Instagram profile headers)
          const style = getComputedStyle(img);
          if (style.borderRadius === '50%' && rect.width <= 120) continue;

          const linkEl = img.closest('a[href]');
          const sourceUrl = linkEl?.href || location.href;
          found.push({
            url,
            thumbUrl: img.currentSrc || img.src || url,
            width: w,
            height: h,
            alt: (img.alt || '').trim().slice(0, 140),
            sourceUrl,
          });
        }
        return found.slice(0, 120);
      },
    });
    scanned = Array.isArray(results?.[0]?.result) ? results[0].result : [];
    // Keep previously selected items still present, or pre-select nothing so user picks cleanly
    const validSet = new Set(scanned.map((s) => s.url));
    selectedUrls = new Set([...selectedUrls].filter((u) => validSet.has(u)));
    renderGrid();
  } catch (err) {
    scanned = [];
    selectedUrls.clear();
    renderGrid();
    showMsg(actionMsg, `이 페이지의 이미지를 읽지 못했어요: ${err.message}`, true);
  }
}

async function sendSelected() {
  if (sending || !selectedUrls.size) return;
  sending = true;
  updateSendButton();
  showMsg(actionMsg, '');

  const targets = scanned.filter((item) => selectedUrls.has(item.url));
  const collection = collectionInput.value.trim() || inferSite(activeTab?.url || '') || '기본';
  const sourceSite = inferSite(activeTab?.url || '');
  let saved = 0;
  let deduplicated = 0;
  let failed = 0;

  for (let i = 0; i < targets.length; i++) {
    const item = targets[i];
    sendBtn.textContent = `전송 중 (${i + 1}/${targets.length})...`;
    try {
      const imgRes = await fetch(item.url, { credentials: 'include' });
      if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status}`);
      const blob = await imgRes.blob();

      const params = new URLSearchParams();
      if (item.alt) params.set('title', item.alt);
      if (collection) params.set('collection', collection);
      if (item.sourceUrl) params.set('sourceUrl', item.sourceUrl);
      if (sourceSite) params.set('sourceSite', sourceSite);

      const uploadRes = await fetch(`${config.serverUrl}/api/references?${params}`, {
        method: 'POST',
        headers: {
          'Content-Type': blob.type || 'application/octet-stream',
          'X-ComfyMUI-Token': config.token,
        },
        body: blob,
      });
      const body = await uploadRes.json().catch(() => ({}));
      if (!uploadRes.ok) throw new Error(body?.error?.message || `HTTP ${uploadRes.status}`);
      if (body.deduplicated) deduplicated += 1;
      else saved += 1;
    } catch {
      failed += 1;
    }
  }

  sending = false;
  selectedUrls.clear();
  renderGrid();

  const summary = [];
  if (saved > 0) summary.push(`신규 ${saved}장 저장`);
  if (deduplicated > 0) summary.push(`중복 ${deduplicated}장 건너뜀`);
  if (failed > 0) summary.push(`실패 ${failed}장`);
  showMsg(actionMsg, summary.join(' · ') || '전송 완료', failed > 0 && saved === 0);

  if (saved > 0) {
    pingServer(config.serverUrl, config.token)
      .then((info) => {
        statusText.textContent = `연결됨 · 보관함 ${info.total}장`;
        statusText.className = 'subtitle ok';
      })
      .catch(() => {});
  }
}

bundleInput.addEventListener('input', () => {
  const raw = bundleInput.value.trim();
  if (!raw.startsWith('{')) return;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed.serverUrl === 'string') serverUrlInput.value = parsed.serverUrl.trim();
    if (typeof parsed.token === 'string') tokenInput.value = parsed.token.trim();
    showMsg(settingsMsg, '설정을 불러왔어요. 저장하고 연결 확인을 눌러 주세요');
  } catch {
    // Wait for valid JSON
  }
});

toggleSettingsBtn.addEventListener('click', () => {
  settingsPanel.classList.toggle('hidden');
});

saveSettingsBtn.addEventListener('click', async () => {
  const serverUrl = serverUrlInput.value.trim().replace(/\/+$/, '');
  const token = tokenInput.value.trim();
  if (!serverUrl || !token) {
    showMsg(settingsMsg, '서버 주소와 연결 토큰을 모두 입력해 주세요', true);
    return;
  }
  saveSettingsBtn.disabled = true;
  showMsg(settingsMsg, '연결 확인 중...');
  try {
    const info = await pingServer(serverUrl, token);
    config = { serverUrl, token };
    await chrome.storage.local.set(config);
    statusText.textContent = `연결됨 · 보관함 ${info.total}장`;
    statusText.className = 'subtitle ok';
    showMsg(settingsMsg, `연결 완료! 현재 ${info.total}장 보관 중`);
    bundleInput.value = '';
    setTimeout(() => settingsPanel.classList.add('hidden'), 800);
    updateSendButton();
  } catch (err) {
    statusText.textContent = '연결 확인 필요';
    statusText.className = 'subtitle err';
    showMsg(settingsMsg, `연결 실패: ${err.message}`, true);
  } finally {
    saveSettingsBtn.disabled = false;
  }
});

rescanBtn.addEventListener('click', () => void scanActiveTab());

selectAllBtn.addEventListener('click', () => {
  if (sending || !scanned.length) return;
  if (selectedUrls.size === scanned.length) {
    selectedUrls.clear();
  } else {
    selectedUrls = new Set(scanned.map((item) => item.url));
  }
  renderGrid();
});

sendBtn.addEventListener('click', () => void sendSelected());

popoutBtn?.addEventListener('click', async () => {
  const { clipperWindowSize } = await chrome.storage.local.get(['clipperWindowSize']);
  const width = Math.max(480, Number(clipperWindowSize?.width) || 880);
  const height = Math.max(540, Number(clipperWindowSize?.height) || 920);
  const tabIdQuery = activeTab?.id ? `&tabId=${activeTab.id}` : '';
  await chrome.windows.create({
    url: chrome.runtime.getURL(`popup.html?detached=1${tabIdQuery}`),
    type: 'popup',
    width,
    height,
  });
  window.close();
});

if (isDetached) {
  document.documentElement.classList.add('detached');
  document.body.classList.add('detached');
  popoutBtn?.classList.add('hidden');
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      void chrome.storage.local.set({
        clipperWindowSize: {
          width: window.outerWidth,
          height: window.outerHeight,
        },
      });
    }, 250);
  });
}

async function init() {
  const saved = await chrome.storage.local.get(['serverUrl', 'token']);
  config.serverUrl = String(saved.serverUrl || '').trim().replace(/\/+$/, '');
  config.token = String(saved.token || '').trim();
  serverUrlInput.value = config.serverUrl;
  tokenInput.value = config.token;

  if (!config.serverUrl || !config.token) {
    statusText.textContent = '연결 설정 필요';
    statusText.className = 'subtitle err';
    settingsPanel.classList.remove('hidden');
  } else {
    try {
      const info = await pingServer(config.serverUrl, config.token);
      statusText.textContent = `연결됨 · 보관함 ${info.total}장`;
      statusText.className = 'subtitle ok';
    } catch {
      statusText.textContent = '서버 연결 확인 필요';
      statusText.className = 'subtitle err';
      settingsPanel.classList.remove('hidden');
    }
  }
  await scanActiveTab();
}

void init();
