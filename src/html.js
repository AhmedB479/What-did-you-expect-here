'use strict';

const ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ESCAPE_MAP[ch]);
}

// Serialized for inline embedding — escape `<` so `</script>` can't break out
// of the surrounding <script> tag, and `<!--` so it can't open an HTML comment.
function escapeForInlineScript(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

const BASE_CSS = `
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --fg: #1a1a1a;
    --muted: #6b6b6b;
    --accent: #2f6fed;
    --border: #d8d8d8;
  }
  [data-theme="dark"] {
    --bg: #15161a;
    --fg: #f1f1f1;
    --muted: #9a9a9a;
    --accent: #6ea8ff;
    --border: #34353b;
  }
  @media (prefers-color-scheme: dark) {
    [data-theme="auto"] {
      --bg: #15161a;
      --fg: #f1f1f1;
      --muted: #9a9a9a;
      --accent: #6ea8ff;
      --border: #34353b;
    }
  }
  * { box-sizing: border-box; }
  html, body {
    height: 100%;
  }
  body {
    margin: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    min-height: 100vh;
    padding: 24px;
    background: var(--bg);
    color: var(--fg);
    font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  }
  .wdye-card {
    width: 100%;
    max-width: 480px;
    text-align: center;
  }
  .wdye-message {
    font-size: 1.4rem;
    font-weight: 600;
    margin: 0 0 8px;
  }
  .wdye-url {
    font-size: 0.85rem;
    color: var(--muted);
    word-break: break-all;
    margin: 0 0 28px;
  }
  .wdye-form {
    display: flex;
    gap: 8px;
  }
  .wdye-input {
    flex: 1;
    padding: 10px 14px;
    font-size: 1rem;
    border: 1px solid var(--border);
    border-radius: 8px;
    background: transparent;
    color: var(--fg);
  }
  .wdye-input:focus {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .wdye-submit {
    padding: 10px 18px;
    font-size: 1rem;
    font-weight: 600;
    border: none;
    border-radius: 8px;
    background: var(--accent);
    color: #fff;
    cursor: pointer;
  }
  .wdye-submit:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .wdye-status {
    min-height: 1.4em;
    margin-top: 14px;
    font-size: 0.9rem;
    color: var(--muted);
  }
  /* Hidden via clipping rather than display:none so bots that skip
     display:none fields still fill it in and trip the honeypot. */
  .wdye-hp {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
`;

/**
 * Renders the self-contained 404 HTML page. All CSS and JS are inlined so the
 * page makes zero external network requests.
 */
function renderPage({
  message,
  url,
  csrfToken,
  theme = 'auto',
  submitEndpoint = '/_wdye/submit',
  maxLength = 500
} = {}) {
  const safeMessage = escapeHtml(message);
  const safeUrl = escapeHtml(url);
  const safeTheme = ['light', 'dark'].includes(theme) ? theme : 'auto';

  return `<!DOCTYPE html>
<html lang="en" data-theme="${safeTheme}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>404 — Not Found</title>
<style>${BASE_CSS}</style>
</head>
<body>
  <main class="wdye-card">
    <p class="wdye-message">${safeMessage}</p>
    <p class="wdye-url">${safeUrl}</p>
    <form class="wdye-form" id="wdye-form" novalidate>
      <label class="wdye-hp" aria-hidden="true">
        leave this field empty
        <input type="text" name="hp" id="wdye-hp" tabindex="-1" autocomplete="off">
      </label>
      <input
        class="wdye-input"
        id="wdye-message"
        type="text"
        name="message"
        placeholder="go ahead, say something"
        maxlength="${Number(maxLength) || 500}"
        autocomplete="off"
      >
      <button class="wdye-submit" id="wdye-submit" type="submit">send</button>
    </form>
    <p class="wdye-status" id="wdye-status" role="status" aria-live="polite"></p>
  </main>
  <script>
  (function () {
    var endpoint = ${escapeForInlineScript(submitEndpoint)};
    var token = ${escapeForInlineScript(csrfToken)};
    var form = document.getElementById('wdye-form');
    var input = document.getElementById('wdye-message');
    var hp = document.getElementById('wdye-hp');
    var button = document.getElementById('wdye-submit');
    var status = document.getElementById('wdye-status');

    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var message = input.value.trim();
      if (!message || button.disabled) return;

      button.disabled = true;
      status.textContent = 'sending...';

      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: message, token: token, hp: hp.value })
      })
        .then(function (res) { return res.json().then(function (data) { return { ok: res.ok, data: data }; }); })
        .then(function (result) {
          if (result.ok && result.data && result.data.ok) {
            status.textContent = "thanks — that's been noted.";
            input.value = '';
            input.disabled = true;
          } else {
            var reason = (result.data && result.data.reason) || 'something went wrong.';
            status.textContent = reason;
            button.disabled = false;
          }
        })
        .catch(function () {
          status.textContent = 'something went wrong. try again later.';
          button.disabled = false;
        });
    });
  })();
  </script>
</body>
</html>`;
}

module.exports = { renderPage, escapeHtml };
