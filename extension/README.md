# 第二大脑剪藏（浏览器扩展）

把当前网页的正文剪进 `brain\notes\clips`，并自动增量入库 —— 几秒后就能在联想场里搜到。

## 安装（Chrome / Edge，一次性）

1. 打开 `chrome://extensions`（Edge：`edge://extensions`）
2. 右上角打开「开发者模式」
3. 点「加载已解压的扩展程序」，选这个目录：
   ```
   C:\Users\duanh\Documents\deepseek-harness\brain\plugin\extension
   ```
4. 点工具栏的扩展图标 → 展开「连接设置」→ 粘贴访问令牌
5. 令牌在这里（用记事本打开，整行复制）：
   ```
   C:\Users\duanh\Documents\deepseek-harness\brain\plugin\.clip-token
   ```

## 使用

- 在任意网页点扩展图标 → 可写下"为什么存它" → 点「保存到第二大脑」
- 成功会显示 `已保存：clips\2026-11-08-标题.md`
- 文件带 frontmatter（title / url / clipped / source），正文按段落保留

## 接口（给别的东西调用也行）

```
POST http://127.0.0.1:17871/clip
X-Brain-Token: <令牌>
Content-Type: application/json

{ "title": "...", "url": "...", "text": "...", "note": "可选" }
```

返回 `{ "ok": true, "rel": "clips\\....md" }`。

`GET http://127.0.0.1:17871/ping` 可用来确认 DSH 侧在跑。

## 说明

- 接收端由 DSH 的 brain 插件在 `127.0.0.1:17871` 上监听，**只接受本机请求**，需要令牌
- 端口被占用时插件会在日志里提示，改 `index.js` 里的 `CLIP_PORT` 即可
- 正文提取优先 `<article>` / `<main>`，再退到"文本最多且链接最少"的容器，最后退整页
