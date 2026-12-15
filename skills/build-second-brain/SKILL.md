---
name: build-second-brain
description: 从零给一台机器搭一套本地第二大脑（本地向量索引 + 常驻检索服务 + DSH Host 插件 + 全屏联想场界面），含架构、分步命令、验收清单与踩坑表。当用户说"帮我搭第二大脑""把我的笔记接进 DSH""让我以后提问能自动带出我的笔记"时使用。
---

# 从零搭建一个第二大脑

这是一份**施工指南**：读完后你能从一台干净的机器开始，建出一套"提问时自动带出我自己笔记"的系统。参考实现随本 skill 附在 `reference/`，可直接抄。

## 0. 最终形态

```
用户提问
   ↓
DSH 会话（Host 插件）
   ├─ 每轮召回：把问题编码成向量 → 检索 → top4 片段注入 prompt
   ├─ 工具：brain_search / brain_read / brain_capture / brain_forget / brain_status
   └─ 界面：状态灯 → 全屏「联想场」（最近命中的记忆）+「全部记忆」（目录树）
   ↓
本地 Python 检索服务（bge-m3，CPU，1024 维）
   ↓
向量索引（.npy + meta.json，一个索引覆盖多个笔记根）
   ↓
笔记库（Markdown）
```

三件事必须分开想：**索引怎么切/怎么算**、**服务怎么活**、**插件怎么接**。任何一件含糊，后面都会以奇怪的方式失败。

## 1. 前置条件

| 依赖 | 要求 | 检查命令 |
|---|---|---|
| OS | Windows 10/11（本文命令是 PowerShell） | — |
| Python | 3.11+，装 `numpy` `sentence-transformers` | `python -c "import numpy, sentence_transformers"` |
| 模型 | bge-m3 本地目录（约 2.2 GB） | 目录里应有 `config.json`、`pytorch_model.bin` 或 `model.safetensors` |
| DSH | 桌面版，能改 profile | `dsh --version` |

**别用在线 embedding API**：第二大脑的价值在"完全本地、越用越厚"，走网络会让每次召回都变慢且不可控。

## 2. 目录布局（先定死，后面全按它走）

```
<root>/
├── notes/                     # 活跃库：新内容写这里
│   ├── captures/              # 对话录入
│   ├── clips/                 # 网页剪藏
│   └── inbox/                 # 待分类
├── vault/                     # 历史库（可选的 Obsidian 库，只读）
├── rag/                       # 索引本体
│   ├── index_chunks.py        # 切块 + 向量化
│   ├── update_index.py        # 增量更新
│   ├── bge_model.py           # 模型加载封装
│   ├── chunk_meta_bge.json    # [{path, idx, path_label, text}]
│   ├── chunk_vectors_bge.npy  # (N, 1024) float32，已 L2 归一化
│   └── manifest.json          # 每篇的 mtime + size，用于增量
└── plugin/                    # DSH Host + Client 插件
    ├── index.js
    ├── client.js
    ├── package.json
    └── server/brain_server.py
```

**两个根、一个索引**：活跃库和历史库都进同一个索引，检索时不用关心笔记在哪。写入永远只写活跃库。

## 3. 第一步：切块与向量化

参考：`reference/rag/index_chunks.py`

关键决策（照抄即可，别自己发明）：

1. **按标题切块**，120–450 字/块。中文笔记里标题是天然的语义边界，按字数硬切会把一段论述砍断。
2. **块内带上下文前缀**：`"笔记名 > 一级标题 > 二级标题"`，再拼正文。否则单块脱离标题后语义漂移。
3. **L2 归一化**后再存：之后余弦相似度退化成点积，检索端省一次除法。
4. **排除**：`copilot/`、点文件、`.trash`。
5. **meta 里存绝对路径**：检索服务与插件工作目录不同，存相对路径迟早解析错。

产出：`chunk_meta_bge.json` + `chunk_vectors_bge.npy`。

## 4. 第二步：常驻检索服务

参考：`reference/server/brain_server.py`

它不是 web 框架，是**一个被父进程拴住的子进程**。四条设计约束：

1. **端口动态分配**（`bind(0)`），启动后把 `{"port": N}` 打到 stdout，父进程读一行拿端口。写死端口会在多实例/重启时互相踩。
2. **stdin 守活**：主循环 `sys.stdin.readline()`，读到 EOF 立刻退出。父进程（DSH）死掉时管道断开，服务自杀，不会遗留孤儿进程吃内存。
3. **闲置自动退出**：20 分钟无请求自行 `exit`。模型常驻 2–3 GB，不能白占。
4. **加载用 mmap + assign**：`SentenceTransformer(..., model_kwargs={"low_cpu_mem_usage": True})`，内存从 5 GB 降到 ~2.7 GB；CPU 线程数限制在 8（`torch.set_num_threads(8)`），否则会和前台抢核、风扇狂转。

接口只有三个：

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 返回 `{port, chunks, dim}` |
| POST | `/search` | `{query, k, min_score}` → `{hits:[{score, path, path_label, text}]}` |
| POST | `/shutdown` | 优雅退出（手动排障用） |

**冷启动约 25 秒**：这是模型加载时间，无法避免。所以插件侧要"按需拉起 + 本轮降级"：发现服务没起就后台预热，这一轮不带召回，下一轮起正常。不要为了第一轮就阻塞 25 秒。

## 5. 第三步：DSH Host 插件

参考：`reference/plugin/index.js`

### 5.1 注册五个工具

```
brain_search  语义检索（返回片段 + 分数 + 来源路径）
brain_read    读整篇
brain_capture 写入（走强制确认）
brain_forget  撤销（走强制确认）
brain_status  诊断（服务状态、块数、最近召回）
```

工具描述要写清"什么时候该用"，否则模型不会主动调。

### 5.2 自动召回

在 `agent/pre-step` 里按 `turn` 去重（每轮只检索一次），把结果暂存；在 `system-prompt/assemble` 里把片段拼成一段 prompt 注入。两条硬规则：

- **服务没就绪就不召回**，不要阻塞对话
- 注入内容必须带来源标记（`[1] 笔记名`），否则模型会把它当自己的知识、编造引用

### 5.3 录入硬闸（重要）

`brain_capture` **必须在工具内部弹确认窗**，用户点了"确认录入"才写文件。实现方式：

1. 工具调用时把待写内容放进 `pendingConfirms`（带上 `id` 与超时 3 分钟），然后轮询
2. Client 端每秒轮询 `/confirm/pending`，拿到就渲染模态（标题/标签/正文可编辑）
3. 用户点确认 → `POST /confirm/answer {id, approved, values}`
4. 工具侧拿到结果：批准就按（可能被用户改过的）字段写盘，拒绝/超时就一个字节都不写

**为什么不能"模型先问一句、用户回'好'"**：对话里的"好"不可作为写盘凭证，模型会自己脑补。硬闸必须在代码里。

### 5.4 webServer 路由

插件自带 HTTP 路由，供界面消费：

```
/status  服务状态 + 最近命中（lastHits）+ 召回历史
/neighbors?path=&k=   某篇的语义近邻（按笔记聚合向量后计算）
/note?path=           正文
/find?q=              一句话定位
/notes                全量目录（画目录树）
/confirm/pending      /confirm/answer
```

**近邻算法**：把每篇的块向量取均值 → 归一化 → 与其他笔记做点积。300 篇笔记只需 30 万次乘加，几毫秒。不要按块返回（一篇会占满整个列表）。

### 5.5 inject 用软依赖

```js
ctx.inject(['skills'], (c) => { /* 可选能力 */ })   // ✅ 缺失时本插件照常工作
export const inject = ['tools', 'webServer', 'skills']  // ❌ 缺一个整个插件加载失败
```

## 6. 第四步：Client 插件（界面）

参考：`reference/plugin/client.js`

挂在 `shell.overlay`，两块内容：

- **联想场**（毛玻璃 `blur(14px)` + 42% 黑）：默认「最近的想法」= 本轮召回命中的记忆，按批次列最近 10 次（落盘 `.recall-history.json`），带相似度条与命中时间
- **全部记忆**（纸白渐变）：按目录树浏览、点击只读正文、不查近邻；选中后点「返回联想场」才带该篇去联想

界面实现上有三个坑，见第 9 节。

## 7. 第五步：装进 DSH profile

```powershell
# 1) 依赖挂进 profile（Windows 下 pnpm 可能需要手动 junction）
cd $env:USERPROFILE\.dsh\profiles\desktop
pnpm add "link:<你的插件绝对路径>"

# 2) 若 pnpm 报 Access is denied，就手动建目录联接
cmd /c mklink /J "node_modules\@local\dsh-brain" "<你的插件绝对路径>"

# 3) package.json 里登记依赖与 bundle
#    "dependencies": { "@local/dsh-brain": "link:<路径>" }
#    "dsh": { "profile": { "bundles": [ ..., "@local/dsh-brain" ] } }

# 4) 完全退出 DSH 再启动（Host 插件不热重载）
```

路径里带空格一定要加引号；`package.json` 与 `node_modules` 里的联接指向**同一个绝对路径**，否则会出现"改了没反应"。

## 8. 验收清单（逐条实测，别跳）

1. `python rag/index_chunks.py` 产出 npy + json，块数 = 笔记数 × 平均块数（合理范围 2–5 倍）
2. 直接起服务：`python plugin/server/brain_server.py --vault "<notes>;<vault>"`，能打印 `{"port": N}`
3. `POST /search {"query":"随便一个只有你笔记里才有的词"}` 能返回你自己写过的片段
4. DSH 里问一个只有笔记才知道答案的问题 → 回答带来源笔记名
5. 悬停状态灯 → 显示本次命中的全部标题
6. 点状态灯 → 全屏联想场，点任一命中行 → 右侧出正文
7. 让它记一条 → **弹确认窗**；不点确认 → 目录里没有新文件（用文件时间验证）
8. 撤销一条 → 移入 `.trash`，索引块数回落

## 9. 踩坑表（按症状查）

| 症状 | 原因 | 修法 |
|---|---|---|
| 改了 Host 代码没反应 | Host 插件不热重载 | 完全退出 DSH 再启动；只改 client.js 时刷新页面即可 |
| 联想场点不出来/白屏 | 组件渲染时抛异常（常见：在 `const` 声明前调用它） | 控制台看报错；把函数调用移到声明之后 |
| 列表行文字被裁掉半截 | flex 列里子项被压缩（`flex-shrink: 1`） | 行加 `flexShrink: 0` |
| 白色背景层把文字盖住 | 绝对定位元素在同一层叠上下文里绘制在正常流之上 | 背景层 `zIndex: -1`，或给内容块 `position: relative; zIndex: 1` |
| 吸底/吸顶不生效 | 元素在滚动容器里用 `sticky`，只有滚到附近才吸 | 真正要固定就移出滚动容器，做布局上的兄弟节点 |
| 端到端全屏像"浏览器行为" | 插件在页面里，`requestFullscreen` 只是 HTML5 全屏 | 要么接受窗口级全屏，要么不用全屏、只做整窗遮罩 |
| 首次提问没有召回 | 服务冷启动 25 秒 | 预期行为：本轮降级，下一轮正常；可开"启动即预热"换启动耗时 |
| 召回内容跑题 | 阈值太低（默认 0.55）或 topK 太大 | 提阈值到 0.62；同篇多块命中按笔记去重 |
| 索引更新后服务还用旧数据 | 服务常驻内存 | 更新索引后重启服务，或让服务检测索引文件 mtime 自动重载 |
| 插件装不上（Access denied） | Windows 权限/路径空格 | 手动 `mklink /J`，路径加引号 |
| 内存暴涨 / 风扇狂转 | 多个 python 实例堆积 | 加载时 reap 旧进程 + stdin 守活 + 闲置退出，三重兜底 |

## 10. 参考实现

```
reference/
├── rag/
│   ├── index_chunks.py     切块 + 向量化（改 ROOTS 即可用）
│   ├── update_index.py     增量更新（mtime+size 比对）
│   ├── bge_model.py        模型加载（mmap、线程数）
│   ├── query_bge.py        命令行查询，最快验证检索质量
│   └── update_index.ps1    手动更新入口
├── server/brain_server.py  检索服务（动态端口、stdin 守活、闲置退出）
└── plugin/
    ├── index.js            Host：工具、自动召回、路由、确认队列
    ├── client.js           Client：状态灯、联想场、全部记忆
    └── package.json        插件清单（改 name 与 version 即可）
```

**改动顺序建议**：先只让 `query_bge.py` 在你自己的笔记上跑出合理结果（这一步不通，后面全是白搭），再起服务，再接插件，最后做界面。
