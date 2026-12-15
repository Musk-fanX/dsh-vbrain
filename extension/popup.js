const ENDPOINT = 'http://127.0.0.1:17871/clip';

const $ = (id) => document.getElementById(id);

// 在页面里执行：尽量取到"正文"，取不到就退回整页文本。
function extractArticle() {
  const pick = () => {
    const selectors = ['article', 'main', '[role="main"]', '.post-content', '.article-content', '#content'];
    for (const sel of selectors) {
      const node = document.querySelector(sel);
      if (node && node.innerText && node.innerText.trim().length > 400) return node;
    }
    let best = null;
    let bestLen = 0;
    for (const node of document.querySelectorAll('div, section')) {
      const text = node.innerText || '';
      const len = text.trim().length;
      const links = node.querySelectorAll('a').length;
      // 链接太多的通常不是正文（导航、列表页）
      if (len > bestLen && len > 500 && links < len / 200) {
        best = node;
        bestLen = len;
      }
    }
    return best;
  };
  const node = pick();
  const text = (node ? node.innerText : document.body.innerText) || '';
  return {
    title: document.title,
    url: location.href,
    text: text
      .replace(/\n{3,}/g, '\n\n')
      .trim()
      .slice(0, 200000),
  };
}

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function loadSettings() {
  const { token } = await chrome.storage.local.get('token');
  if (token) $('token').value = token;
  if (!token) $('settings').open = true;
  return token || '';
}

async function init() {
  const tab = await activeTab();
  if (tab) {
    $('title').textContent = tab.title || '(无标题)';
    $('url').textContent = tab.url || '';
  }
  await loadSettings();
}

$('saveToken').addEventListener('click', async () => {
  const token = $('token').value.trim();
  await chrome.storage.local.set({ token });
  $('result').className = 'result ok';
  $('result').textContent = token ? '令牌已保存' : '令牌已清空';
});

$('save').addEventListener('click', async () => {
  const btn = $('save');
  const out = $('result');
  out.className = 'result';
  out.textContent = '正在读取正文…';
  btn.disabled = true;
  try {
    const token = ($('token').value || (await loadSettings())).trim();
    if (!token) {
      throw new Error('还没填访问令牌，展开「连接设置」粘贴一次即可');
    }
    const tab = await activeTab();
    if (!tab || !tab.id) throw new Error('拿不到当前标签页');

    const [injected] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractArticle,
    });
    const page = injected?.result;
    if (!page) throw new Error('读取正文失败');

    const response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-brain-token': token },
      body: JSON.stringify({
        title: page.title,
        url: page.url,
        text: page.text,
        note: $('note').value.trim(),
      }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) {
      throw new Error(data.error || `服务返回 ${response.status}`);
    }
    out.className = 'result ok';
    out.textContent = `已保存：${data.rel}`;
    $('note').value = '';
  } catch (error) {
    out.className = 'result err';
    out.textContent = error.message || String(error);
  } finally {
    btn.disabled = false;
  }
});

init();
