const LAST_UPDATED = 'December 7, 2026';
const CONTACT_EMAIL = 'cloimism@gmail.com';
const SITE_URL = 'https://mypins.cloimism.com';

const SHARED_CSS = `
:root {
  --paper: #f6f4ef;
  --surface: #ffffff;
  --ink: #1b1d19;
  --muted: #5b6156;
  --line: #e2e0d8;
  --olive: #3f5a2c;
  --lime: #d8ef9f;
  --radius: 16px;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--paper);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Noto Sans KR", "Apple SD Gothic Neo", sans-serif;
  line-height: 1.65;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--olive); text-decoration: underline; text-underline-offset: 3px; }
a:hover { opacity: 0.8; }
header {
  border-bottom: 1px solid var(--line);
  background: rgba(255, 255, 255, 0.9);
  backdrop-filter: blur(8px);
  position: sticky;
  top: 0;
  z-index: 10;
}
.nav {
  max-width: 880px;
  margin: 0 auto;
  padding: 14px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.brand {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-weight: 700;
  font-size: 15px;
  color: var(--ink);
  text-decoration: none;
}
.brand-badge {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--ink);
  color: var(--lime);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 800;
}
.nav-links {
  display: flex;
  align-items: center;
  gap: 16px;
  font-size: 13px;
  font-weight: 600;
}
.nav-links a {
  color: var(--muted);
  text-decoration: none;
  padding: 5px 8px;
  border-radius: 8px;
}
.nav-links a:hover, .nav-links a[aria-current="page"] {
  color: var(--ink);
  background: var(--paper);
}
main {
  max-width: 880px;
  margin: 0 auto;
  padding: 36px 20px 64px;
}
.hero {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 32px 28px;
  margin-bottom: 20px;
}
.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--olive);
  background: rgba(216, 239, 159, 0.45);
  padding: 4px 10px;
  border-radius: 999px;
  margin-bottom: 14px;
}
h1 {
  margin: 0 0 10px;
  font-size: clamp(24px, 3.6vw, 32px);
  line-height: 1.25;
  letter-spacing: -0.02em;
}
.lead {
  margin: 0;
  color: var(--muted);
  font-size: 15px;
}
.lead-ko {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 14px;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 14px;
  margin: 20px 0;
}
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 22px 22px;
}
.card h2 {
  margin: 0 0 8px;
  font-size: 16px;
  line-height: 1.35;
}
.card p, .card li {
  margin: 0;
  font-size: 14px;
  color: var(--muted);
}
.section {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 26px 26px;
  margin-bottom: 16px;
}
.section h2 {
  margin: 0 0 10px;
  font-size: 18px;
  letter-spacing: -0.01em;
}
.section h3 {
  margin: 18px 0 6px;
  font-size: 15px;
}
.section p {
  margin: 0 0 10px;
  font-size: 14px;
  color: var(--muted);
}
.section p:last-child { margin-bottom: 0; }
.section ul {
  margin: 8px 0 12px;
  padding-left: 20px;
  font-size: 14px;
  color: var(--muted);
}
.section li { margin-bottom: 6px; }
.ko {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--line);
  font-size: 13.5px;
  color: var(--muted);
}
code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12.5px;
  background: var(--paper);
  border: 1px solid var(--line);
  padding: 1px 6px;
  border-radius: 6px;
  color: var(--ink);
}
.cta-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 20px;
}
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  padding: 9px 15px;
  border-radius: 10px;
  text-decoration: none;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--ink);
}
.btn-primary {
  background: var(--ink);
  border-color: var(--ink);
  color: var(--lime);
}
footer {
  max-width: 880px;
  margin: 0 auto;
  padding: 20px 20px 44px;
  border-top: 1px solid var(--line);
  font-size: 12.5px;
  color: var(--muted);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.footer-links {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}
`;

function layout({ title, description, path, content }) {
  const navItem = (href, label) =>
    `<a href="${href}"${path === href ? ' aria-current="page"' : ''}>${label}</a>`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <meta name="description" content="${description}" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
  <style>${SHARED_CSS}</style>
</head>
<body>
  <header>
    <nav class="nav" aria-label="Main navigation">
      <a class="brand" href="/">
        <span class="brand-badge">MP</span>
        <span>MyPins for ComfyMUI</span>
      </a>
      <div class="nav-links">
        ${navItem('/', 'Overview')}
        ${navItem('/privacy', 'Privacy Policy')}
        ${navItem('/terms', 'Terms')}
      </div>
    </nav>
  </header>
  <main>
    ${content}
  </main>
  <footer>
    <div class="footer-links">
      <a href="/">Overview</a>
      <a href="/privacy">Privacy Policy (개인정보 처리방침)</a>
      <a href="/terms">Terms of Use (이용약관)</a>
      <a href="mailto:${CONTACT_EMAIL}">Contact: ${CONTACT_EMAIL}</a>
    </div>
    <div>MyPins for ComfyMUI is a personal self-hosted companion tool and is not affiliated with, endorsed by, or sponsored by Pinterest, Inc.</div>
    <div>&copy; 2026 MyPins (${SITE_URL})</div>
  </footer>
</body>
</html>`;
}

function renderHome() {
  return layout({
    title: 'MyPins for ComfyMUI — Personal Pinterest Reference Picker',
    description:
      'MyPins connects your own Pinterest boards and saved pins (read-only) to a self-hosted ComfyMUI studio for personal creative reference.',
    path: '/',
    content: `
      <section class="hero">
        <span class="pill">Read-Only Personal Tool · Self-Hosted ComfyMUI</span>
        <h1>MyPins for ComfyMUI</h1>
        <p class="lead">
          A personal, read-only Pinterest OAuth integration that lets you browse your own Pinterest boards
          and saved pins directly inside your self-hosted ComfyMUI creative studio.
        </p>
        <p class="lead-ko">
          개인 자체 호스팅 ComfyMUI 작업실에서 내가 저장한 핀터레스트 보드(비밀 보드 포함)와 핀 이미지를
          읽기 전용으로 불러와 참조 이미지로 사용할 수 있도록 돕는 개인용 연동 도구입니다.
        </p>
        <div class="cta-row">
          <a class="btn btn-primary" href="/privacy">Privacy Policy / 개인정보 처리방침</a>
          <a class="btn" href="/terms">Terms of Use / 이용약관</a>
        </div>
      </section>

      <div class="grid">
        <article class="card">
          <h2>Read-Only Access</h2>
          <p>
            Requests only read scopes (<code>user_accounts:read</code>, <code>boards:read</code>,
            <code>boards:read_secret</code>, <code>pins:read</code>, <code>pins:read_secret</code>).
            MyPins never creates, edits, or deletes pins or boards on your behalf.
          </p>
          <p class="ko">읽기 전용 권한만 요청하며 핀터레스트의 보드나 핀을 생성·수정·삭제하지 않습니다.</p>
        </article>
        <article class="card">
          <h2>Self-Hosted &amp; Private</h2>
          <p>
            OAuth tokens are stored exclusively on your own private ComfyMUI server instance and are
            never sent to third-party servers, advertisers, or analytics services.
          </p>
          <p class="ko">OAuth 토큰은 사용자가 직접 운영하는 개인 서버에만 저장되며 외부로 공유되지 않습니다.</p>
        </article>
        <article class="card">
          <h2>Direct Reference Workflow</h2>
          <p>
            Browse your boards or search your saved pins inside ComfyMUI and pick an image as a
            visual reference for your personal ComfyUI workflow.
          </p>
          <p class="ko">ComfyMUI 안에서 내 보드와 저장한 핀을 탐색해 개인 워크플로의 참조 이미지로 바로 선택할 수 있습니다.</p>
        </article>
      </div>

      <section class="section">
        <h2>How It Works · 동작 방식</h2>
        <ul>
          <li><strong>Step 1 — Connect via Pinterest OAuth 2.0:</strong> In ComfyMUI under <em>Settings &gt; Connection</em>, you sign in using Pinterest's official OAuth screen (including Google sign-in supported by Pinterest) and grant read-only access to your boards and pins.</li>
          <li><strong>Step 2 — Browse Your Own Pins:</strong> In the ComfyMUI creation screen, open the Pinterest picker to browse your boards or search within your saved pins.</li>
          <li><strong>Step 3 — Disconnect Anytime:</strong> Clicking <em>Disconnect</em> immediately deletes stored tokens from your self-hosted server. You may also revoke access anytime from Pinterest account settings.</li>
        </ul>
        <p class="ko">
          ComfyMUI의 <strong>설정 &gt; 연결</strong>에서 Pinterest 공식 OAuth 로그인으로 연결하면, 만들기 화면의 참조 이미지 선택창에서
          내 보드와 저장한 핀을 바로 불러올 수 있으며 언제든지 연결을 해제해 토큰을 즉시 삭제할 수 있습니다.
        </p>
      </section>
    `,
  });
}

function renderPrivacy() {
  return layout({
    title: 'Privacy Policy — MyPins for ComfyMUI',
    description:
      'Privacy Policy for MyPins for ComfyMUI explaining how Pinterest OAuth tokens and read-only board/pin data are handled.',
    path: '/privacy',
    content: `
      <section class="hero">
        <span class="pill">Effective Date: ${LAST_UPDATED}</span>
        <h1>Privacy Policy · 개인정보 처리방침</h1>
        <p class="lead">
          This Privacy Policy explains how <strong>MyPins for ComfyMUI</strong> (${SITE_URL}) accesses,
          uses, stores, and deletes data obtained through the Pinterest API.
        </p>
        <p class="lead-ko">
          본 개인정보 처리방침은 <strong>MyPins for ComfyMUI</strong>가 Pinterest API를 통해 접근하는 데이터의
          수집 범위, 이용 목적, 보관 및 삭제 방법을 안내합니다.
        </p>
      </section>

      <section class="section">
        <h2>1. Information We Access · 접근하는 정보</h2>
        <p>When you authorize MyPins via Pinterest OAuth 2.0, the application requests read-only scopes:</p>
        <ul>
          <li><code>user_accounts:read</code> — Your Pinterest username, account type, and profile image URL to display your connection status.</li>
          <li><code>boards:read</code> and <code>boards:read_secret</code> — Names, IDs, and cover thumbnails of your Pinterest boards (including secret boards you explicitly authorize).</li>
          <li><code>pins:read</code> and <code>pins:read_secret</code> — Titles, descriptions, and image URLs of pins saved in your authorized account.</li>
        </ul>
        <p>MyPins does <strong>not</strong> request write permissions and does <strong>not</strong> collect passwords, payment details, or other users' private data.</p>
        <p class="ko">
          Pinterest OAuth 2.0 인증 시 연결 상태 표시를 위한 프로필 정보(사용자명, 프로필 이미지)와
          인증된 본인 계정의 보드(비밀 보드 포함) 및 핀 목록 읽기 권한만 요청합니다. 비밀번호나 쓰기 권한은 수집·요청하지 않습니다.
        </p>
      </section>

      <section class="section">
        <h2>2. How We Use Information · 정보 이용 목적</h2>
        <ul>
          <li>Displaying your connected Pinterest account status in ComfyMUI Settings.</li>
          <li>Listing and searching your own boards and saved pins inside the ComfyMUI image picker.</li>
          <li>Downloading a pin image you explicitly select into your private ComfyUI server as a reference image for your personal workflow.</li>
        </ul>
        <p class="ko">
          접근한 정보는 ComfyMUI 설정의 연결 상태 표시, 내 보드·핀 탐색, 그리고 사용자가 직접 클릭해 선택한 핀 이미지를
          개인 ComfyUI 작업실의 참조 이미지로 불러오는 목적에만 사용됩니다.
        </p>
      </section>

      <section class="section">
        <h2>3. Data Storage &amp; Security · 데이터 보관 및 보안</h2>
        <p>
          MyPins is designed for private, self-hosted use. OAuth access tokens and refresh tokens are stored solely
          in the server-side SQLite database of your self-hosted ComfyMUI instance and are never exposed to client-side
          browser state or transmitted to any external third-party server.
        </p>
        <p>
          This public website (<code>mypins.cloimism.com</code>) is a static informational site and does not collect,
          store, or process any user accounts, cookies, tracking pixels, or Pinterest data.
        </p>
        <p class="ko">
          OAuth 액세스 토큰과 리프레시 토큰은 사용자가 직접 운영하는 자체 호스팅 ComfyMUI 서버의 SQLite 데이터베이스에만
          저장되며 브라우저로 노출되거나 외부 서버로 전송되지 않습니다. 본 안내 웹사이트(<code>mypins.cloimism.com</code>)는
          어떠한 사용자 데이터나 쿠키, 추적 스크립트도 수집·저장하지 않습니다.
        </p>
      </section>

      <section class="section">
        <h2>4. No Third-Party Sharing or AI Training · 제3자 제공 및 모델 학습 미사용</h2>
        <p>
          We do <strong>not</strong> sell, rent, trade, or share Pinterest user data with any third party.
          Pinterest content accessed through this integration is used strictly on-demand by the authenticated owner
          and is never aggregated, redistributed, or used to train machine learning or AI models.
        </p>
        <p class="ko">
          Pinterest 데이터를 제3자에게 판매·공유·재배포하지 않으며, AI 모델 학습이나 외부 데이터셋 구축 용도로 사용하지 않습니다.
        </p>
      </section>

      <section class="section">
        <h2>5. Data Retention &amp; Deletion · 보유 기간 및 삭제 방법</h2>
        <ul>
          <li><strong>In-App Disconnect:</strong> Open ComfyMUI &rarr; <em>Settings &gt; Connection &gt; Pinterest</em> and click <strong>Disconnect (연결 해제)</strong>. All stored OAuth tokens are immediately and permanently deleted from the server database.</li>
          <li><strong>Pinterest Revocation:</strong> You may revoke MyPins' access at any time in your Pinterest account under <em>Settings &gt; Security and logins &gt; Connected apps</em>.</li>
          <li><strong>Temporary Pin Listings:</strong> Board and pin lists fetched from Pinterest are displayed on-demand in memory and are not permanently archived by MyPins.</li>
        </ul>
        <p class="ko">
          ComfyMUI의 <strong>설정 &gt; 연결 &gt; Pinterest &gt; 연결 해제</strong> 버튼을 누르면 서버 DB에 저장된 모든 OAuth 토큰이 즉시 영구 삭제됩니다.
          또한 Pinterest 계정 설정의 연결된 앱 메뉴에서 언제든지 접근 권한을 철회할 수 있습니다.
        </p>
      </section>

      <section class="section">
        <h2>6. Contact · 문의처</h2>
        <p>
          If you have any questions about this Privacy Policy or data handling, please contact the operator at
          <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.
        </p>
        <p class="ko">
          개인정보 처리방침 또는 데이터 처리와 관련한 문의는 <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>으로 연락해 주세요.
        </p>
      </section>
    `,
  });
}

function renderTerms() {
  return layout({
    title: 'Terms of Use — MyPins for ComfyMUI',
    description: 'Terms of Use for MyPins for ComfyMUI.',
    path: '/terms',
    content: `
      <section class="hero">
        <span class="pill">Effective Date: ${LAST_UPDATED}</span>
        <h1>Terms of Use · 이용약관</h1>
        <p class="lead">
          Basic terms governing the use of the MyPins for ComfyMUI personal integration.
        </p>
      </section>

      <section class="section">
        <h2>1. Personal Use &amp; Pinterest Compliance</h2>
        <p>
          MyPins for ComfyMUI is a personal, non-commercial utility intended for accessing your own Pinterest account
          data via the official Pinterest API in compliance with the Pinterest Developer Guidelines and Terms of Service.
        </p>
        <p class="ko">
          MyPins for ComfyMUI는 Pinterest 공식 API와 개발자 가이드라인을 준수하여 본인 계정의 보드와 핀을 개인 용도로
          조회하기 위한 비상업적 도구입니다.
        </p>
      </section>

      <section class="section">
        <h2>2. Intellectual Property &amp; Third-Party Content</h2>
        <p>
          All pins, images, and trademarks accessed through Pinterest remain the property of their respective owners.
          You are solely responsible for respecting copyright and usage rights for any reference image you import into
          your personal workspace.
        </p>
        <p class="ko">
          Pinterest를 통해 조회하는 모든 이미지와 상표의 권리는 각 원저작권자에게 있으며, 참조 이미지 사용 시 관련 저작권과
          이용 정책을 준수할 책임은 사용자에게 있습니다.
        </p>
      </section>

      <section class="section">
        <h2>3. Disclaimer &amp; Contact</h2>
        <p>
          This software is provided "as is" without warranty of any kind. For inquiries, contact
          <a href="mailto:${CONTACT_EMAIL}">${CONTACT_EMAIL}</a>.
        </p>
      </section>
    `,
  });
}

const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="16" fill="#1b1d19"/>
  <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#d8ef9f" font-family="system-ui, sans-serif" font-size="26" font-weight="800">MP</text>
</svg>`;

const ROBOTS_TXT = `User-agent: *
Allow: /
`;

function htmlResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
    },
  });
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (path === '/') {
      return htmlResponse(renderHome());
    }
    if (path === '/privacy' || path === '/privacy-policy') {
      return htmlResponse(renderPrivacy());
    }
    if (path === '/terms' || path === '/terms-of-service') {
      return htmlResponse(renderTerms());
    }
    if (path === '/favicon.svg') {
      return new Response(FAVICON_SVG, {
        status: 200,
        headers: {
          'content-type': 'image/svg+xml; charset=utf-8',
          'cache-control': 'public, max-age=86400',
        },
      });
    }
    if (path === '/robots.txt') {
      return new Response(ROBOTS_TXT, {
        status: 200,
        headers: {
          'content-type': 'text/plain; charset=utf-8',
          'cache-control': 'public, max-age=86400',
        },
      });
    }

    return htmlResponse(
      layout({
        title: '404 Not Found — MyPins for ComfyMUI',
        description: 'Page not found.',
        path: '',
        content: `
          <section class="hero">
            <h1>Page Not Found</h1>
            <p class="lead">The requested page does not exist. Visit the overview or Privacy Policy below.</p>
            <div class="cta-row">
              <a class="btn btn-primary" href="/">Overview</a>
              <a class="btn" href="/privacy">Privacy Policy</a>
            </div>
          </section>
        `,
      }),
      404,
    );
  },
};
