const MENU_ID = 'comfymui-save-reference';

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'ComfyMUI 레퍼런스 보관함에 저장',
      contexts: ['image'],
    });
  });
});

function inferSite(pageUrl) {
  try {
    const host = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, '');
    if (host.includes('instagram.com')) return 'Instagram';
    if (host.includes('pinterest.')) return 'Pinterest';
    if (host === 'x.com' || host.endsWith('.x.com') || host.includes('twitter.com')) return 'X';
    if (host.includes('threads.net')) return 'Threads';
    return host;
  } catch {
    return '';
  }
}

async function getConfig() {
  const data = await chrome.storage.local.get(['serverUrl', 'token', 'defaultCollection']);
  return {
    serverUrl: String(data.serverUrl || '').trim().replace(/\/+$/, ''),
    token: String(data.token || '').trim(),
    defaultCollection: String(data.defaultCollection || '').trim(),
  };
}

function flashBadge(text, color) {
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
  setTimeout(() => chrome.action.setBadgeText({ text: '' }), 2500);
}

async function showPageToast(tabId, message, isError = false) {
  if (!tabId) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      args: [message, isError],
      func: (msg, err) => {
        const id = 'comfymui-clipper-toast';
        const existing = document.getElementById(id);
        if (existing) existing.remove();
        const el = document.createElement('div');
        el.id = id;
        el.textContent = msg;
        Object.assign(el.style, {
          position: 'fixed',
          top: '18px',
          right: '18px',
          zIndex: '2147483647',
          padding: '10px 14px',
          borderRadius: '10px',
          background: err ? '#991b1b' : '#1c1d18',
          color: '#f5f5f0',
          fontSize: '12px',
          fontWeight: '600',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          boxShadow: '0 8px 24px rgba(0,0,0,0.25)',
          transition: 'opacity 0.2s ease',
        });
        document.body.appendChild(el);
        setTimeout(() => {
          el.style.opacity = '0';
          setTimeout(() => el.remove(), 220);
        }, 2200);
      },
    });
  } catch {
    // Ignore restricted pages
  }
}

async function uploadImageToComfyMUI({ imageUrl, pageUrl, title, collection }) {
  const { serverUrl, token, defaultCollection } = await getConfig();
  if (!serverUrl || !token) {
    throw new Error('확장 아이콘을 눌러 ComfyMUI 서버 주소와 토큰을 먼저 설정해 주세요');
  }

  const imgRes = await fetch(imageUrl, { credentials: 'include' });
  if (!imgRes.ok) {
    throw new Error(`이미지를 가져오지 못했어요 (HTTP ${imgRes.status})`);
  }
  const blob = await imgRes.blob();
  const sourceSite = inferSite(pageUrl || imageUrl);
  const col = collection || sourceSite || defaultCollection || '기본';

  const params = new URLSearchParams();
  if (title) params.set('title', title.slice(0, 140));
  if (col) params.set('collection', col.slice(0, 40));
  if (pageUrl) params.set('sourceUrl', pageUrl);
  if (sourceSite) params.set('sourceSite', sourceSite);

  const res = await fetch(`${serverUrl}/api/references?${params}`, {
    method: 'POST',
    headers: {
      'Content-Type': blob.type || 'application/octet-stream',
      'X-ComfyMUI-Token': token,
    },
    body: blob,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error?.message || `업로드 실패 (HTTP ${res.status})`);
  }
  return body;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !info.srcUrl) return;
  try {
    const result = await uploadImageToComfyMUI({
      imageUrl: info.srcUrl,
      pageUrl: info.pageUrl || tab?.url || '',
      title: tab?.title || '',
    });
    if (result.deduplicated) {
      flashBadge('OK', '#4d6b2a');
      await showPageToast(tab?.id, '이미 ComfyMUI 보관함에 있는 이미지예요');
    } else {
      flashBadge('+1', '#4d6b2a');
      await showPageToast(tab?.id, `ComfyMUI 보관함(${result.item?.collection || '기본'})에 저장했어요`);
    }
  } catch (err) {
    flashBadge('!', '#b91c1c');
    await showPageToast(tab?.id, err.message || '저장에 실패했어요', true);
  }
});
