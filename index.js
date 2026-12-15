/**
 * dsh-brain — a native second brain for DSH.
 *
 * Retrieval runs in a resident Python helper (bge-m3 over the existing Obsidian
 * chunk index); this plugin owns that process, exposes search/read/capture/
 * forget as native tools, and recalls relevant notes into the prompt before
 * every turn.
 */
import { execFile, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { binIndex } from './bin.mjs'
import { makeBalance } from './balance.mjs'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SERVER = join(HERE, 'server', 'brain_server.py')

// 账号与状态放用户目录：升级插件不会丢，也不进安装包
const STATE_DIR = join(process.env.LOCALAPPDATA || process.env.HOME || HERE, 'dsh-brain')
const ACCOUNT_FILE = join(STATE_DIR, 'account.json')

const needLogin = () => {
  const err = new Error('请先登录第二大脑账号')
  err.code = 'unauthorized'
  err.status = 401
  return err
}

const readAccount = () => {
  try {
    const parsed = JSON.parse(readFileSync(ACCOUNT_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

const writeAccount = (data) => {
  try {
    mkdirSync(STATE_DIR, { recursive: true })
    writeFileSync(ACCOUNT_FILE, JSON.stringify(data, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

const isHiddenFromField = (config, { category, title } = {}) => {
  const cats = config.hideFromField ?? []
  const prefs = config.hideFieldTitlePrefixes ?? []
  if (category && cats.includes(String(category))) return true
  const name = String(title ?? '').trim()
  return prefs.some((prefix) => name.startsWith(prefix))
}

const isHiddenNote = (config, { category, title } = {}) => {
  const cats = config.hideCategories ?? []
  const prefs = config.hideTitlePrefixes ?? []
  if (category && cats.includes(String(category))) return true
  const name = String(title ?? '').trim()
  return prefs.some((prefix) => name.startsWith(prefix))
}

const maskPhone = (phone) => {
  const digits = String(phone ?? '').replace(/\D/g, '')
  return digits.length === 11 ? digits.slice(0, 3) + '****' + digits.slice(7) : ''
}

const rawRemote = (config) => {
  if (config && config.remote === false) return ''
  return config && typeof config.remoteBase === 'string' ? config.remoteBase : 'http://124.222.36.12'
}

const DEFAULTS = {
  vault: '',
  // DSH 原生笔记库：剪藏、微信读书、对话录入、写想法、概念解释都写这里。
  notesDir: 'C:\\Users\\duanh\\Documents\\deepseek-harness\\brain\\notes',
  ragDir: 'C:\\Users\\duanh\\Documents\\deepseek-harness\\default-workspace\\.rag',
  modelDir: 'C:\\Users\\duanh\\bge-m3',
  python: 'C:\\Users\\duanh\\AppData\\Local\\Programs\\Python\\Python312\\python.exe',
  tutorProvider: 'deepseek-official',
  tutorModel: '',
  captureDir: 'captures',
  topK: 4,
  minScore: 0.55,
  recall: true,
  eager: true,
  idleMs: 1200000,
  bootTimeoutMs: 180000,
  // 云端第二大脑：填了 remoteBase 就走远程，本机 Python 不再启动
  remoteBase: 'http://124.222.36.12',
  remoteCode: 'overlay',
  remoteMinScore: 0.3,
  // 只停用检索，不删数据
  hideCategories: ['飞鸽'],
  hideTitlePrefixes: ['飞鸽-', '飞鸽·'],
  // 只从「记忆场 / 雷达」里移除，概念场仍单独使用这些笔记
  hideFromField: ['概念'],
  hideFieldTitlePrefixes: ['explain-'],
  remoteTimeoutMs: 60000,
}

export const inject = ['tools', 'webServer']

/* ------------------------------------------------------------------ service */

class BrainService {
  constructor(config) {
    this.config = config
    this.child = null
    this.port = null
    this.ready = null
    this.idleTimer = null
    this.gate = null
    this.inflight = 0
    this.stderrTail = []
    let remoteFile = null
    try {
      remoteFile = JSON.parse(readFileSync(join(HERE, '.remote.json'), 'utf8'))
    } catch {
      remoteFile = null
    }
    this.remote = String(
      (rawRemote(config) || process.env.DSH_BRAIN_REMOTE || remoteFile?.baseUrl || '')
    ).trim().replace(/\/+$/, '')
    this.remoteCode = String(config.remoteCode || remoteFile?.code || 'overlay')
    this.remoteMinScore = Number(config.remoteMinScore ?? remoteFile?.minScore ?? 0.3)
    this.remoteTimeoutMs = Number(config.remoteTimeoutMs || remoteFile?.timeoutMs || 60000)
    this.remoteTokens = {}
    this.account = readAccount()
    if (this.account?.baseUrl) this.remote = String(this.account.baseUrl).replace(/\/+$/, '')
  }

  /** Kill brain servers orphaned by earlier plugin generations. */
  static reap() {
    return new Promise((done) => {
      const script = [
        'Get-CimInstance Win32_Process -Filter "Name=\'python.exe\'" |',
        "Where-Object { $_.CommandLine -like '*brain_server.py*' } |",
        "ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop;",
        "Write-Output ('killed ' + $_.ProcessId) } catch {} }",
      ].join(' ')
      execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
        { windowsHide: true, timeout: 25000 }, (_error, stdout) => {
          const killed = String(stdout || '').trim().split(/\r?\n/).filter(Boolean)
          if (killed.length) console.warn('[dsh-brain] reaped stale:', killed.join(', '))
          done(killed)
        })
    })
  }

  isReady() {
    if (this.remote) return true
    return this.port !== null
  }

  /** Coarse lifecycle used by the Web indicator. */
  snapshot() {
    if (this.remote) {
      return { state: 'remote', port: null, pid: null, inflight: this.inflight, base: this.remote }
    }
    const state = this.port !== null
      ? 'ready'
      : (this.ready !== null ? 'starting' : 'dormant')
    return { state, port: this.port, pid: this.child?.pid ?? null, inflight: this.inflight }
  }

  /** Release the resident model after a quiet stretch; next use re-boots it. */
  touch() {
    if (!this.config.idleMs) return
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      this.stop()
    }, this.config.idleMs)
    this.idleTimer.unref?.()
  }

  start() {
    if (this.remote) {
      this.ready = Promise.resolve()
      return this.ready
    }
    if (this.ready) return this.ready
    this.ready = (async () => {
      if (this.gate) {
        const gate = this.gate
        this.gate = null
        await gate
      }
      return this.#boot()
    })().catch((error) => {
      this.ready = null
      throw error
    })
    return this.ready
  }

  #boot() {
    const { python, vault, notesDir, ragDir, modelDir, bootTimeoutMs } = this.config
    return new Promise((resolveBoot, rejectBoot) => {
      const child = spawn(
        python,
        [
          SERVER,
          '--port', '0',
          '--vault', `${vault};${notesDir}`,
          '--rag', ragDir,
          '--model', modelDir,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
      )
      this.child = child
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        rejectBoot(new Error(`brain service did not report a port within ${bootTimeoutMs}ms`))
      }, bootTimeoutMs)

      const onLine = (line) => {
        const match = /DSH_BRAIN_PORT=(\d+)/.exec(line)
        if (match && !settled) {
          settled = true
          clearTimeout(timer)
          this.port = Number(match[1])
          this.touch()
          resolveBoot(this.port)
        }
      }
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk) => {
        for (const line of chunk.split(/\r?\n/)) if (line.trim()) onLine(line.trim())
      })
      child.stderr.setEncoding('utf8')
      child.stderr.on('data', (chunk) => {
        for (const line of chunk.split(/\r?\n/)) {
          if (!line.trim()) continue
          this.stderrTail.push(line)
          if (this.stderrTail.length > 40) this.stderrTail.shift()
        }
      })
      child.on('exit', (code) => {
        this.child = null
        this.port = null
        this.ready = null
        if (!settled) {
          settled = true
          clearTimeout(timer)
          rejectBoot(new Error(`brain service exited (${code}) during boot: ${this.stderrTail.join(' | ')}`))
        }
      })
      child.on('error', (error) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          rejectBoot(error)
        }
      })
    })
  }

  /** 云端令牌：read 用于检索，full 用于写笔记；401 时自动重登。 */
  /** 仅历史代码保留：新流程一律用用户 token，不再用 code=overlay 登 owner。 */
  async #remoteLogin(scope = 'read') {
    const key = scope === 'full' ? 'full' : 'read'
    const cached = this.remoteTokens[key]
    if (cached && cached.exp > Date.now()) return cached.token
    const response = await fetch(this.remote + '/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: this.remoteCode, scope: key }),
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`remote login -> ${response.status} ${text.slice(0, 160)}`)
    }
    const data = await response.json()
    const token = String(data?.token ?? '')
    if (!token) throw new Error('remote login returned no token')
    this.remoteTokens[key] = { token, exp: Date.now() + 25 * 24 * 60 * 60 * 1000 }
    return token
  }

  /** 登录/注册：成功后把 {baseUrl, phone, token} 落到用户目录。 */
  async accountAuth(phone, password, mode = 'login') {
    const path = mode === 'register' ? '/v1/auth/register' : '/v1/auth/login'
    const response = await fetch(this.remote + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone, password }),
      signal: AbortSignal.timeout(20000),
    })
    const data = await response.json().catch(() => ({}))
    if (!response.ok || !data?.token) {
      const err = new Error(String(data?.error || data?.message || 'auth failed'))
      err.code = String(data?.error || 'auth_failed')
      err.message = String(data?.message || data?.error || '登录失败')
      err.status = response.status
      throw err
    }
    this.account = {
      baseUrl: this.remote,
      phone,
      token: String(data.token),
      dshAccount: this.account?.dshAccount || '',
      boundAt: this.account?.boundAt || 0,
    }
    writeAccount(this.account)
    return { ok: true, phone: maskPhone(phone) }
  }

  /** 绑定 DSH 账号：仅记录，不参与认证。 */
  /** 补标：把正文与片段交给服务端判断哪句出自哪段。只返回映射，不改写正文。 */
  async captureFromUi(input) {
    const title = String(input?.title ?? '').trim() || '剪贴记忆'
    const content = String(input?.content ?? '').trim()
    if (!content) throw new Error('内容不能为空')
    const category = String(input?.category ?? '想法').trim() || '想法'
    const tags = Array.isArray(input?.tags)
      ? input.tags.map((t) => String(t).trim()).filter(Boolean)
      : []
    if (!this.remote) throw new Error('第二大脑未连接云端，无法写入')
    const created = await this.remoteCreateNote({ title, body: content, tags, category })
    const remoteId = String(created?.id ?? '')
    if (!remoteId) throw new Error('云端未返回笔记 id')
    return { rel: 'remote/' + remoteId, remoteId }
  }

  async citeAnswer(answer, snippets) {
    const text = String(answer ?? '').slice(0, 8000)
    if (!text.trim()) return { ok: true, marks: [] }
    const rows = (snippets ?? []).slice(0, 8).map((row) => ({
      index: Number(row.index ?? 0),
      title: String(row.title ?? '').slice(0, 80),
      text: String(row.text ?? '').slice(0, 500),
    }))
    if (!rows.length) return { ok: true, marks: [] }
    return this.#remote('/v1/cite', { method: 'POST', body: { answer: text, snippets: rows }, scope: 'read', timeoutMs: 25000 })
  }

  async bindDshAccount(account) {
    const value = String(account ?? '').trim().slice(0, 200)
    if (!value) throw new Error('请填写 DSH 账号')
    const data = await this.#remote('/v1/me/dsh', { method: 'POST', body: { account: value }, timeoutMs: 15000 })
    this.account = { ...(this.account ?? {}), dshAccount: value, boundAt: Date.now() }
    writeAccount(this.account)
    return { ok: true, dshAccount: value, boundAt: this.account.boundAt, server: data?.ok === false ? false : true }
  }

  setDisabled(disabled) {
    this.account = { ...(this.account ?? {}), disabled: Boolean(disabled) }
    writeAccount(this.account)
    return { ok: true, disabled: Boolean(disabled) }
  }

  accountLogout() {
    const baseUrl = this.account?.baseUrl || this.remote
    this.account = { baseUrl, phone: '', token: '', dshAccount: '', boundAt: 0 }
    writeAccount(this.account)
    return { ok: true }
  }

  async accountInfo() {
    const base = {
      ok: true,
      loggedIn: Boolean(this.account?.token),
      disabled: Boolean(this.account?.disabled),
      phone: maskPhone(this.account?.phone),
      dshAccount: String(this.account?.dshAccount || ''),
      boundAt: Number(this.account?.boundAt || 0),
      baseUrl: this.remote,
      storageUsed: 0,
      storageLimit: 209715200,
    }
    if (!base.loggedIn) return base
    try {
      const me = await this.#remote('/v1/me', { timeoutMs: 10000 })
      const user = me?.user ?? me ?? {}
      return {
        ...base,
        dshAccount: String(user.dsh_account ?? base.dshAccount ?? ''),
        storageUsed: Number(user.storage_used ?? 0),
        storageLimit: Number(user.storage_limit ?? 209715200),
      }
    } catch (error) {
      if (error?.code === 'unauthorized') return { ...base, loggedIn: false, phone: '' }
      return { ...base, note: '服务端暂时不可达' }
    }
  }

  async #remote(path, { method = 'GET', body, scope = 'read', timeoutMs } = {}) {
    const run = async (retried) => {
      const token = this.account?.token
      if (!token) throw needLogin()
      const headers = { authorization: 'Bearer ' + token }
      if (body) headers['content-type'] = 'application/json'
      const response = await fetch(this.remote + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs || this.remoteTimeoutMs),
      })
      if (response.status === 401 && !retried) {
        if (this.account?.token) {
          // 用户 token 失效：清掉，交给前端弹重登，不拿 legacy code 顶替
          this.account = { ...(this.account ?? {}), token: '' }
          writeAccount(this.account)
          const err = new Error('unauthorized')
          err.code = 'unauthorized'
          throw err
        }
        delete this.remoteTokens[scope === 'full' ? 'full' : 'read']
        return run(true)
      }
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`remote ${path} -> ${response.status} ${text.slice(0, 200)}`)
      }
      return response.json()
    }
    this.inflight += 1
    try {
      return await run(false)
    } finally {
      this.inflight -= 1
    }
  }

  /** 把远端命中改成本地那套形状，后面的引用/脉冲逻辑不用改。 */
  #remoteHit(row) {
    const id = String(row?.id ?? '')
    const title = String(row?.title ?? '').trim() || '未命名'
    const snippet = String(row?.snippet ?? '').trim()
    return {
      score: Number(row?.score ?? 0),
      path: 'remote/' + id,
      rel: 'remote/' + id,
      pathLabel: title,
      text: snippet,
      title,
      id,
      remote: true,
    }
  }

  async #remoteSearch(query, k, minScore, pathPrefix, filters) {
    const body = { query, k }
    const category = String(filters?.category ?? '').trim()
    if (category) body.category = category
    const data = await this.#remote('/v1/recall', { method: 'POST', body })
    const threshold = Math.max(Number(this.remoteMinScore || 0.3), Math.min(Number(minScore ?? 0), 0.3))
    let hits = (Array.isArray(data?.hits) ? data.hits : [])
      .map((row) => this.#remoteHit(row))
      .filter((hit) => hit.score >= threshold)
      .filter((hit) => !isHiddenNote(this.config, { title: hit.pathLabel }))
    if (pathPrefix && !category) {
      // 远端没有路径概念，只能按标题粗筛。传了 category 就交给服务端过滤。
      const lowered = String(pathPrefix).toLowerCase()
      hits = hits.filter((hit) => hit.pathLabel.toLowerCase().includes(lowered))
    }
    return { query, hits }
  }

  async remoteNote(id) {
    // /v1/notes 用 read 会 403，全文也要 full。
    const data = await this.#remote('/v1/notes/' + encodeURIComponent(id), { scope: 'full', timeoutMs: 30000 })
    return data
  }

  async remoteCreateNote(note) {
    return this.#remote('/v1/notes', { method: 'POST', body: note, scope: 'full', timeoutMs: 60000 })
  }

  /** 笔记列表必须用 full：read 会 403。超过一页用 nextCursor 拉完。 */
  async listRemoteNotes() {
    const items = []
    let cursor = ''
    let total = 0
    for (let page = 0; page < 40; page += 1) {
      const query = new URLSearchParams({ limit: '200' })
      if (cursor) query.set('cursor', cursor)
      const data = await this.#remote('/v1/notes?' + query.toString(), { scope: 'full', timeoutMs: 60000 })
      total = Number(data?.total ?? total)
      const batch = Array.isArray(data?.items) ? data.items : []
      items.push(...batch)
      if (!data?.nextCursor || !batch.length) break
      cursor = String(data.nextCursor)
    }
    return { items, total: total || items.length }
  }

  async remoteDeleteNote(id) {
    return this.#remote('/v1/notes/' + encodeURIComponent(id), { method: 'DELETE', scope: 'full' })
  }

  primeVectorCache(etag, generatedAt) {
    if (etag) this._vectorEtag = String(etag)
    if (generatedAt) this._vectorGeneratedAt = Number(generatedAt)
  }

  vectorEtag() {
    return this._vectorEtag || ''
  }

  async #call(path, body, method = 'POST', timeoutMs = 30000) {
    await this.start()
    this.inflight += 1
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`brain ${path} -> ${response.status} ${text.slice(0, 300)}`)
      }
      const data = await response.json()
      this.touch()
      return data
    } finally {
      this.inflight -= 1
    }
  }

  /** Release the model now; refused while a request is in flight. */
  sleep() {
    if (this.inflight > 0) return { ok: false, reason: 'busy' }
    this.stop()
    return { ok: true, state: 'dormant' }
  }

  health() {
    if (this.remote) return this.#remote('/v1/health', { scope: 'read', timeoutMs: 10000 })
    return this.#call('/health', null, 'GET', 10000)
  }

  noteVectors(options = {}) {
    if (this.remote) return this.#remoteVectors(options)
    return this.#call('/note-vectors', null, 'GET', 180000)
  }

  /** 云端整篇向量。带上缓存里的 ETag，没变就 304，雷达直接用上次的分箱。 */
  async #remoteVectors(options = {}) {
    const run = async (retried) => {
      const token = this.account?.token
      if (!token) throw needLogin()
      const headers = { authorization: 'Bearer ' + token }
      // 只有内存里有数据才带 ETag：否则 304 会返回空，界面显示 0 篇
      if (this._vectorEtag && this._vectorItems) headers['if-none-match'] = this._vectorEtag
      const response = await fetch(this.remote + '/v1/vectors', {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(180000),
      })
      if (response.status === 401 && !retried) {
        delete this.remoteTokens.read
        return run(true)
      }
      if (response.status === 304) {
        const cache = options.includeHiddenFields ? this._vectorItemsAll : this._vectorItems
        if (!cache) {
          delete this._vectorEtag
          return run(true)
        }
        return {
          notModified: true,
          generatedAt: Number(this._vectorGeneratedAt ?? 0),
          items: options.includeHiddenFields ? (this._vectorItemsAll ?? []) : (this._vectorItems ?? []),
        }
      }
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        throw new Error(`remote /v1/vectors -> ${response.status} ${text.slice(0, 200)}`)
      }
      const etag = response.headers.get('etag')
      if (etag) this._vectorEtag = etag
      const data = await response.json()
      this._vectorGeneratedAt = Number(data?.generatedAt ?? 0)
      return {
        notModified: false,
        generatedAt: this._vectorGeneratedAt,
        items: (() => {
          const all = (data?.items ?? [])
            .filter((row) => !isHiddenNote(this.config, { category: row.category, title: row.title }))
            .map((row) => ({
              path: 'remote/' + row.id,
              vec: row.vec,
              title: row.title,
              category: row.category,
            }))
          // 记忆场 / 雷达用过滤后的；概念场要全量，两份都存
          const field = all.filter((row) => !isHiddenFromField(this.config, { category: row.category, title: row.title }))
          this._vectorItemsAll = all
          this._vectorItems = field
          return options.includeHiddenFields ? all : field
        })(),
      }
    }
    this.inflight += 1
    try {
      return await run(false)
    } finally {
      this.inflight -= 1
    }
  }

  embed(text) {
    return this.#call('/embed', { text }, 'POST', 120000)
  }

  search(query, k, minScore, pathPrefix, filters) {
    if (this.remote) return this.#remoteSearch(query, k, minScore, pathPrefix, filters)
    return this.#call('/search', { query, k, minScore, pathPrefix })
  }

  ingest(path) {
    // 云端向量由服务器自己算。本地 .rag 留着，remote:false 时还能离线用，这里不再更新。
    if (this.remote) return Promise.resolve({ skipped: true, reason: 'remote-index' })
    return this.#call('/ingest', { path }, 'POST', 180000)
  }

  remove(path) {
    if (this.remote) return Promise.resolve({ skipped: true, reason: 'remote-index' })
    return this.#call('/remove', { path })
  }

  stop() {
    if (this.remote) return
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    const child = this.child
    this.child = null
    this.port = null
    this.ready = null
    if (!child) return
    try {
      child.kill()
    } catch {
      /* already gone */
    }
  }
}

/* ------------------------------------------------ 本地路径 ↔ 云端 id */

const REMOTE_MAP = join(HERE, '.remote-map.json')

function loadRemoteMap() {
  try {
    const parsed = JSON.parse(readFileSync(REMOTE_MAP, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function saveRemoteMap(map) {
  writeFileSync(REMOTE_MAP, JSON.stringify(map, null, 2), 'utf8')
}

function mapKey(rel) {
  return String(rel ?? '').replace(/\\/g, '/')
}

function rememberRemote(rel, id) {
  if (!rel || !id) return
  const map = loadRemoteMap()
  map[mapKey(rel)] = id
  saveRemoteMap(map)
}

function dropRemote(rel, id) {
  const map = loadRemoteMap()
  const key = mapKey(rel)
  if (key && !key.startsWith('_')) delete map[key]
  if (id) {
    for (const [entry, value] of Object.entries(map)) {
      if (entry.startsWith('_')) continue
      if (value === id) delete map[entry]
    }
  }
  saveRemoteMap(map)
}

function mappedRemoteId(rel) {
  const value = loadRemoteMap()[mapKey(rel)]
  return typeof value === 'string' && value ? value : ''
}

function localRelForRemoteId(id) {
  if (!id) return ''
  for (const [entry, value] of Object.entries(loadRemoteMap())) {
    if (entry.startsWith('_')) continue
    if (value === id) return entry
  }
  return ''
}

function stampRemoteId(markdown, id) {
  const line = 'remote_id: ' + id
  const text = String(markdown ?? '')
  if (text.startsWith('---')) {
    const end = text.indexOf('\n---', 3)
    if (end !== -1) {
      const head = text.slice(0, end)
      const rest = text.slice(end)
      if (/^remote_id:/m.test(head)) return head.replace(/^remote_id:.*$/m, line) + rest
      return head + '\n' + line + rest
    }
  }
  return '---\n' + line + '\n---\n\n' + text
}

function remoteIdInFile(file) {
  try {
    const text = readFileSync(file, 'utf8')
    const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
    if (!match) return ''
    const row = match[1].match(/^remote_id:\s*(\S+)\s*$/m)
    return row ? row[1] : ''
  } catch {
    return ''
  }
}

/* ------------------------------------------------------------------ helpers */

function textOf(message) {
  const blocks = message?.content
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const block of blocks) {
    if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

function lastUserText(messages) {
  if (!Array.isArray(messages)) return ''
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role === 'user') {
      const text = textOf(message)
      if (text) return text
    }
  }
  return ''
}

function clip(text, max) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function renderHits(query, hits, minScore) {
  if (!hits.length) {
    return `知识库里没有找到与「${clip(query, 60)}」相关的笔记（当前阈值 ${minScore}）。`
  }
  const lines = hits.map((hit, index) =>
    `⟦s${index + 1}⟧ ${hit.score.toFixed(3)}  ${hit.rel}\n    <${hit.pathLabel}>\n    ${clip(hit.text, 240)}`)
  return `命中 ${hits.length} 条（按相关度排序）：\n\n${lines.join('\n\n')}`
}

function renderRecall(query, hits) {
  const count = hits.length
  const lines = hits.map((hit, index) =>
    `⟦${index + 1}⟧ ${hit.score.toFixed(3)}  ${hit.rel}  <${hit.pathLabel}>
${clip(hit.text, 500)}`)
  return [
    '===== 第二大脑召回片段 开始 =====',
    `下面是本轮从我的笔记库里检索到的 ${count} 段内容，每段开头就是它的编号（⟦1⟧、⟦2⟧ ……）。`,
    '编号只在本轮有效；正文里写 ⟦n⟧ 时，n 必须指这里的编号。',
    '可用规则：只在真正依据某一段的那一句末尾写 ⟦n⟧；没用到就不写；一句最多一个；整条回复最多三处。',
    '不要编造笔记里没有的内容，也不要引用编号之外的来源。',
    '',
    `检索词：${clip(query, 120)}`,
    '',
    lines.join('\n\n'),
    '===== 第二大脑召回片段 结束 =====',
  ].join('\n')
}

function slugify(title) {
  return String(title ?? '')
    .trim()
    .replace(/[\\/:*?"<>|#^\[\]]/g, '')
    .replace(/\s+/g, '-')
    .slice(0, 60) || 'capture'
}

function stamp() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    full: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T`
      + `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`,
  }
}

/* ------------------------------------------------------------------- plugin */

export function apply(ctx, rawConfig) {
  const config = { ...DEFAULTS, ...(rawConfig ?? {}) }
  const service = new BrainService(config)
  // Reap servers orphaned by earlier generations right away, and hold the first
  // spawn behind that cleanup so it cannot kill the replacement.
  service.gate = BrainService.reap().catch(() => {})
  const recallCache = new Map()
  let lastHits = []
  // 唯一事实来源：浮标、注入、脉冲都读这一份
  let latestRecall = { turn: 0, query: '', hits: [], at: 0 }
  // 主动检索（brain_search）的命中：给 ⟦sN⟧ 提供可点开的来源
  const searchHistory = []

  // 联想脉冲：每命中一条记一笔，供雷达图闪烁光点
  const pulses = []
  let pulseSeq = 0
  const DOMAIN_FILE = join(config.ragDir, 'profile-domains.json')
  let domainCache = { stamp: 0, map: new Map() }
  const domainOfTitle = (title) => {
    try {
      if (!existsSync(DOMAIN_FILE)) return null
      const stamp = statSync(DOMAIN_FILE).mtimeMs
      if (domainCache.stamp !== stamp) {
        const parsed = JSON.parse(readFileSync(DOMAIN_FILE, 'utf8'))
        const map = new Map()
        for (const domain of parsed.domains ?? []) {
          for (const book of domain.books ?? []) map.set(String(book), domain.name)
        }
        domainCache = { stamp, map }
      }
      const map = domainCache.map
      const plain = String(title ?? '').trim()
      if (!plain) return null
      const tail = plain.split('\u00b7').pop().trim()
      const candidates = [plain, tail, plain.replace(/^[^\u00b7]+\u00b7\s*/, '')]
      for (const candidate of candidates) {
        if (map.has(candidate)) return map.get(candidate)
      }
      for (const [key, name] of map) {
        if (key && (plain.includes(key) || key.includes(tail))) return name
      }
      return null
    } catch {
      return null
    }
  }
  const PULSE_EVENTS = join(HERE, '.pulse-events.json')
  const PULSE_WINDOW_MS = 3 * 24 * 60 * 60 * 1000
  let pulseEvents = []
  try {
    const savedEvents = JSON.parse(readFileSync(PULSE_EVENTS, 'utf8'))
    if (Array.isArray(savedEvents)) pulseEvents = savedEvents
  } catch {
    pulseEvents = []
  }
  pulseEvents = pulseEvents.filter((row) => Number(row.at) > Date.now() - 7 * 24 * 60 * 60 * 1000)
  let pulseEventTimer = null
  const savePulseEventsSoon = () => {
    if (pulseEventTimer) return
    pulseEventTimer = setTimeout(() => {
      pulseEventTimer = null
      writeFile(PULSE_EVENTS, JSON.stringify(pulseEvents), 'utf8').catch(() => {})
    }, 800)
  }
  const recentPulseCount = (domain) => {
    const cut = Date.now() - PULSE_WINDOW_MS
    let total = 0
    for (const row of pulseEvents) {
      if (row.domain === domain && Number(row.at) > cut) total += 1
    }
    return total
  }

  const PULSE_COUNTS = join(HERE, '.pulse-counts.json')
  let pulseCounts = {}
  try {
    pulseCounts = JSON.parse(readFileSync(PULSE_COUNTS, 'utf8')) ?? {}
  } catch {
    pulseCounts = {}
  }
  let pulseTimer = null
  const pulseSaveSoon = () => {
    if (pulseTimer) return
    pulseTimer = setTimeout(() => {
      pulseTimer = null
      writeFile(PULSE_COUNTS, JSON.stringify(pulseCounts, null, 2), 'utf8').catch(() => {})
    }, 800)
  }

  const CONCEPT_HITS_FILE = join(HERE, '.concept-hits.json')
  let conceptHits = {}
  try {
    conceptHits = JSON.parse(readFileSync(CONCEPT_HITS_FILE, 'utf8')) ?? {}
  } catch {
    conceptHits = {}
  }
  let conceptHitsTimer = null
  const saveConceptHitsSoon = () => {
    if (conceptHitsTimer) return
    conceptHitsTimer = setTimeout(() => {
      conceptHitsTimer = null
      writeFile(CONCEPT_HITS_FILE, JSON.stringify(conceptHits, null, 2), 'utf8').catch(() => {})
    }, 800)
  }

  // 同一领域在一个时间窗内只记一次，避免一次提问里多次工具检索把雷达打满
  const PULSE_DEDUPE_MS = 90 * 1000
  const pulseDomainAt = new Map()
  const recordPulses = (source, hits, turn = 0) => {
    const at = Date.now()
    const rows = []
    for (const hit of hits ?? []) {
      const title = String(hit.title ?? '').trim()
        || (hit.path ? basename(String(hit.path)).replace(/\.md$/i, '') : '')
      if (!title) continue
      rows.push({ title, domain: domainOfTitle(title), score: Number(hit.score ?? hit.relevance ?? 0), rel: String(hit.rel ?? hit.path ?? '').replace(/\\/g, '/') })
      const rawPath = String(hit.rel ?? hit.path ?? '').replace(/\\/g, '/')
      const relIndex = rawPath.indexOf('explains/')
      if (relIndex >= 0) {
        const rel = rawPath.slice(relIndex)
        conceptHits[rel] = (conceptHits[rel] ?? 0) + 1
        saveConceptHitsSoon()
      }
    }
    if (!rows.length) return
    // 一次检索里同一领域只记一次；跨检索再按时间窗去重
    // 每条命中的领域各记一次（4 条命中 = 4 个方向），仅做时间窗去重
    const touched = new Set()
    for (const row of rows) {
      // 云端笔记不一定能映射到旧领域表：只要有 rel 就记事件（雷达靠 rel 定位角度）
      if (!row.rel && !row.domain) continue
      // 同一轮同一篇笔记只记一条事件：不同笔记同方向时，方向计数才能累加
      const key = (row.rel || row.domain) + '|' + Number(turn ?? 0)
      if (touched.has(key)) continue
      touched.add(key)
      // 指示灯那边的计数仍按时间窗去重，避免同一次检索刷屏
      if (row.domain) {
        const prev = pulseDomainAt.get(row.domain) ?? 0
        if (at - prev >= PULSE_DEDUPE_MS) {
          pulseDomainAt.set(row.domain, at)
          pulseCounts[row.domain] = (pulseCounts[row.domain] ?? 0) + 1
        }
      }
      pulseEvents.push({ at, domain: row.domain, rel: row.rel, source, turn: Number(turn ?? 0) })
    }
    if (touched.size) savePulseEventsSoon()
    if (touched.size) pulseSaveSoon()
    for (const row of rows) {
      pulses.push({
        id: ++pulseSeq,
        at,
        source,
        title: row.title,
        domain: row.domain,
        count: row.domain ? pulseCounts[row.domain] : 0,
      })
    }
    while (pulses.length > 200) pulses.shift()
    const keepCut = Date.now() - 7 * 24 * 60 * 60 * 1000
    if (pulseEvents.length > 4000) pulseEvents = pulseEvents.filter((row) => Number(row.at) > keepCut)
  }
  // 联想历史落盘：重启后仍然能看到最近几次的命中。
  const RECALL_FILE = join(HERE, '.recall-history.json')
  const RECALL_KEEP = 10
  let recallHistory = []

  const loadRecallHistory = () => {
    try {
      const parsed = JSON.parse(readFileSync(RECALL_FILE, 'utf8'))
      if (Array.isArray(parsed?.batches)) recallHistory = parsed.batches.slice(0, RECALL_KEEP)
    } catch {
      recallHistory = []
    }
    const newest = recallHistory[0]
    if (newest && Array.isArray(newest.hits)) lastHits = newest.hits
  }

  const saveRecallHistory = () => {
    writeFile(RECALL_FILE, JSON.stringify({ batches: recallHistory }, null, 2), 'utf8').catch(() => {})
  }

  loadRecallHistory()
  // 概念场检索结果：给正文里的 ⟦c1⟧ 提供解释正文
  let conceptBatch = { at: 0, turn: 0, concept: '', items: [] }
  const lastTurn = new Map()

  /* ------------------------------------------------- 写库确认队列（模态） */
  // 确认卡由 Client 在 shell.overlay 里画成居中模态，Host 只负责挂起/收答案。
  const pendingConfirms = new Map()
  let confirmSeq = 0
  const CONFIRM_TIMEOUT_MS = 180000

  const settleConfirm = (id, payload) => {
    const entry = pendingConfirms.get(id)
    if (!entry) return false
    clearTimeout(entry.timer)
    pendingConfirms.delete(id)
    entry.resolve(payload)
    return true
  }

  const requestConfirm = (spec) => new Promise((resolve) => {
    const id = `brain-confirm-${Date.now()}-${++confirmSeq}`
    const entry = { id, spec, createdAt: Date.now(), resolve, timer: null }
    entry.timer = setTimeout(() => {
      if (pendingConfirms.get(id) === entry) {
        pendingConfirms.delete(id)
        resolve({ approved: false, values: null })
      }
    }, CONFIRM_TIMEOUT_MS)
    pendingConfirms.set(id, entry)
  })

  /* --------------------------------------------- 启动回顾：期间更新的记忆 */
  // 每次启动记一个时间戳；下次启动时把这段时间内改过的笔记列出来，
  // 由 Client 用毛玻璃 + 大脑 + 滚动字幕播一遍，点任意位置才关。
  const REVIEW_STATE = join(HERE, '.last-launch.json')
  const SKIP_DIRS = new Set(['.obsidian', '.trash', '.git', 'copilot', 'node_modules'])
  // 基准点只在启动时读一次并存进内存，buildReview 里不要再重读文件（那时已被本次启动时间覆盖）。
  // 启动时先把上一次的基准读进内存，再把本次启动时间写盘：
  // 这样「本次启动之后」的改动会留给下一次启动回顾。
  let previousLaunchAt = 0
  const launchMarkReady = (async () => {
    try {
      const raw = await readFile(REVIEW_STATE, 'utf8')
      previousLaunchAt = Number(JSON.parse(raw)?.at) || 0
    } catch {
      previousLaunchAt = 0
    }
    await writeFile(REVIEW_STATE, JSON.stringify({ at: Date.now() }), 'utf8').catch(() => {})
  })()
  let reviewPromise = null
  let reviewServed = false

  const collectMarkdown = async (dir, out) => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue
        await collectMarkdown(full, out)
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        out.push(full)
      }
    }
  }

  const TREE_SOURCES = [
    { key: 'captures', label: '对话录入' },
    { key: 'clips', label: '网页剪藏' },
    { key: 'weread', label: '微信读书' },
    { key: 'inbox', label: '待分类' },
  ]

  const noteTitle = (file) => basename(file)
    .replace(/\.md$/i, '')
    .replace(/^\d{4}-\d{2}-\d{2}-/, '')

  const listNotes = async (dir, limit) => {
    const files = []
    await collectMarkdown(dir, files)
    const rows = []
    for (const file of files) {
      try {
        const info = await stat(file)
        rows.push({ rel: relToRoots(file), title: noteTitle(file), mtime: info.mtimeMs })
      } catch {
        /* 跳过消失的文件 */
      }
    }
    rows.sort((a, b) => b.mtime - a.mtime)
    return { count: rows.length, notes: rows.slice(0, limit) }
  }
  /* ------------------------------------------------ 联想场：向量近邻、正文 */

  const VEC_FILE = join(config.ragDir, 'chunk_vectors_bge.npy')
  const META_FILE = join(config.ragDir, 'chunk_meta_bge.json')
  let indexCache = null

  const readNpy = (buffer) => {
    const major = buffer[6]
    const headerLen = major === 1 ? buffer.readUInt16LE(8) : buffer.readUInt32LE(8)
    const headerStart = major === 1 ? 10 : 12
    const header = buffer.toString('latin1', headerStart, headerStart + headerLen)
    const shape = header.match(/'shape':\s*\(([^)]*)\)/)
    const dims = shape[1].split(',').map((s) => s.trim()).filter(Boolean).map(Number)
    const rows = dims[0]
    const dim = dims[1]
    const dataStart = headerStart + headerLen
    const bytes = rows * dim * 4
    const ab = new ArrayBuffer(bytes)
    Buffer.from(ab).set(buffer.subarray(dataStart, dataStart + bytes))
    return { data: new Float32Array(ab), rows, dim }
  }

  // 每条笔记一个「平均向量」，近邻按它算：比按块算稳定，也不会一篇占满结果。
  const loadIndex = () => {
    const stamp = existsSync(META_FILE) ? statSync(META_FILE).mtimeMs : 0
    if (indexCache && indexCache.stamp === stamp) return indexCache
    const meta = JSON.parse(readFileSync(META_FILE, 'utf8'))
    const { data, rows, dim } = readNpy(readFileSync(VEC_FILE))
    const groups = new Map()
    const total = Math.min(meta.length, rows)
    for (let i = 0; i < total; i += 1) {
      const path = meta[i].path
      let group = groups.get(path)
      if (!group) {
        group = { sum: new Float32Array(dim), count: 0 }
        groups.set(path, group)
      }
      const offset = i * dim
      for (let d = 0; d < dim; d += 1) group.sum[d] += data[offset + d]
      group.count += 1
    }
    const notes = []
    for (const [path, group] of groups) {
      let norm = 0
      for (let d = 0; d < dim; d += 1) {
        group.sum[d] /= group.count
        norm += group.sum[d] * group.sum[d]
      }
      norm = Math.sqrt(norm) || 1
      for (let d = 0; d < dim; d += 1) group.sum[d] /= norm
      notes.push({ path, vec: group.sum, title: noteTitle(path), chunks: group.count })
    }
    indexCache = { stamp, dim, notes, byPath: new Map(notes.map((note) => [note.path, note])) }
    return indexCache
  }

  // 重名笔记太多（一堆 instructions.md），显示时带上上一级目录。
  const labelOf = (file) => {
    const rel = relToRoots(file).replace(/\.md$/i, '')
    const parts = rel.split(/[\\/]+/).filter(Boolean)
    if (!parts.length) return ''
    const name = (parts[parts.length - 1] ?? '').replace(/^\d{4}-\d{2}-\d{2}-/, '')
    return parts.length >= 2 ? `${parts[parts.length - 2]} · ${name}` : name
  }

  const neighborsOf = (path, k) => {
    const index = loadIndex()
    const center = index.byPath.get(path)
    if (!center) return { center: null, neighbors: [] }
    const scored = []
    for (const note of index.notes) {
      if (note.path === path) continue
      let dot = 0
      for (let d = 0; d < index.dim; d += 1) dot += center.vec[d] * note.vec[d]
      scored.push({ path: note.path, title: labelOf(note.path), rel: relToRoots(note.path), score: dot })
    }
    scored.sort((a, b) => b.score - a.score)
    return {
      center: { path: center.path, title: labelOf(center.path), rel: relToRoots(center.path) },
      neighbors: scored.slice(0, k),
    }
  }


  const buildReview = async () => {
    await launchMarkReady
    const since = previousLaunchAt
    // 第一次运行没有上一次基准：不播回顾
    if (!since) return { since: 0, total: 0, items: [] }
    const files = []
    if (config.vault) await collectMarkdown(config.vault, files)
    await collectMarkdown(config.notesDir, files)
    const items = []
    for (const file of files) {
      try {
        const info = await stat(file)
        if (info.mtimeMs > since) {
          items.push({ rel: relToRoots(file), mtime: info.mtimeMs })
        }
      } catch {
        /* 文件刚被删，忽略 */
      }
    }
    items.sort((a, b) => b.mtime - a.mtime)
    return { since, total: items.length, items: items.slice(0, 40) }
  }

  // 「正在写入第二大脑」的活动状态：点了确认之后、写完并建完索引之前，
  // Client 会画一个加载动画。depth 计数是为了并发时不被提前清掉。
  const activity = { depth: 0, label: '', since: 0 }

  const beginActivity = (label) => {
    activity.depth += 1
    activity.label = label
    if (!activity.since) activity.since = Date.now()
  }

  const endActivity = () => {
    activity.depth = Math.max(0, activity.depth - 1)
    if (activity.depth === 0) {
      activity.label = ''
      activity.since = 0
    }
  }

  // `ctx.effect` is the cleanup Cordis always runs; the dispose event was not
  // fired on every unload path, which is how routes and child processes leaked.
  const track = (disposer) => {
    if (typeof disposer === 'function') ctx.effect(() => disposer)
  }

  // 两个根：DSH 原生笔记库排前面（新写入都落这儿），Obsidian 库只作为历史库读。
  const roots = [config.notesDir, config.vault].filter(Boolean)

  const relToRoots = (path) => {
    for (const root of roots) {
      const rel = relative(root, path)
      if (rel && !rel.startsWith('..') && !rel.includes(':')) return rel
    }
    return path
  }

  const absolute = (path) => {
    const wanted = String(path ?? '')
    if (!wanted) return resolve(roots[0], '')
    const candidates = roots.map((root) => resolve(root, wanted))
    return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]
  }

  const insideRoots = (path) => {
    for (const root of roots) {
      const rel = relative(root, path)
      if (rel && !rel.startsWith('..') && !rel.includes(':')) return true
    }
    return false
  }

  // 历史笔记按标题对一次本地文件名。对上的写入映射，对不上的记 null，删除时跳过云端。
  const alignRemoteMap = async () => {
    if (!service.remote) return
    if (loadRemoteMap()._aligned) return
    const data = await service.listRemoteNotes()
    const byTitle = new Map()
    for (const note of data.items ?? []) {
      const title = String(note.title ?? '').trim()
      if (!title || byTitle.has(title)) continue
      byTitle.set(title, String(note.id))
    }
    const files = []
    await collectMarkdown(config.notesDir, files)
    const map = { _aligned: true }
    const used = new Set()
    for (const file of files) {
      const rel = relToRoots(file).replace(/\\/g, '/')
      const id = byTitle.get(noteTitle(file))
      if (id && !used.has(id)) {
        map[rel] = id
        used.add(id)
      } else {
        map[rel] = null
      }
    }
    const fresh = loadRemoteMap()
    for (const [key, value] of Object.entries(fresh)) {
      if (key.startsWith('_')) continue
      if (typeof value === 'string' && value) map[key] = value
    }
    saveRemoteMap(map)
  }
  if (service.remote) {
    alignRemoteMap().catch((error) => {
      console.warn('[dsh-brain] remote map:', error?.message ?? error)
    })
  }

  if (config.eager) {
    service.start().catch((error) => {
      ctx.logger?.warn?.(`dsh-brain: ${error.message}`)
      console.warn('[dsh-brain] warm-up failed:', error.message)
    })
  }

  /* ------------------------------------------------------ paper discovery */

  const paperCache = new Map()
  const withTimeout = (promise, ms) => Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ])

  const cleanTitle = (value) => String(value ?? '').replace(/\s+/g, ' ').trim()
  const titleKey = (value) => cleanTitle(value).toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '')

  const searchOpenAlex = async (query, since, top) => {
    const url = 'https://api.openalex.org/works?search=' + encodeURIComponent(query)
      + '&per-page=' + top + '&sort=cited_by_count:desc'
      + (since ? '&filter=from_publication_date:' + since + '-01-01' : '')
      + '&mailto=brain@local'
    const payload = await withTimeout(fetch(url).then((r) => (r.ok ? r.json() : null)), 12000)
    return (payload?.results ?? []).map((row) => ({
      title: cleanTitle(row.display_name),
      year: row.publication_year ?? 0,
      citations: row.cited_by_count ?? 0,
      venue: row.primary_location?.source?.display_name ?? '',
      url: row.doi ? 'https://doi.org/' + String(row.doi).replace(/^https?:\/\/doi.org\//, '') : (row.id ?? ''),
      pdf: row.open_access?.oa_url ?? row.best_oa_location?.pdf_url ?? '',
      authors: (row.authorships ?? []).slice(0, 3).map((a) => a.author?.display_name).filter(Boolean).join('、'),
      source: 'OpenAlex',
    }))
  }

  const searchSemantic = async (query, since, top) => {
    const url = 'https://api.semanticscholar.org/graph/v1/paper/search?query=' + encodeURIComponent(query)
      + '&limit=' + top + '&fields=title,year,citationCount,venue,url,openAccessPdf,authors'
      + (since ? '&year=' + since + '-' : '')
    const payload = await withTimeout(fetch(url).then((r) => (r.ok ? r.json() : null)), 12000)
    return (payload?.data ?? []).map((row) => ({
      title: cleanTitle(row.title),
      year: row.year ?? 0,
      citations: row.citationCount ?? 0,
      venue: row.venue ?? '',
      url: row.url ?? '',
      pdf: row.openAccessPdf?.url ?? '',
      authors: (row.authors ?? []).slice(0, 3).map((a) => a.name).filter(Boolean).join('、'),
      source: 'SemanticScholar',
    }))
  }

  const searchArxiv = async (query, since, top) => {
    const url = 'http://export.arxiv.org/api/query?search_query=all:' + encodeURIComponent(query)
      + '&start=0&max_results=' + top + '&sortBy=relevance&sortOrder=descending'
    const xml = await withTimeout(fetch(url).then((r) => (r.ok ? r.text() : '')), 12000)
    const entries = xml.split('<entry>').slice(1)
    return entries.map((chunk) => {
      const pick = (tag) => {
        const matched = chunk.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)</' + tag + '>'))
        return matched ? matched[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : ''
      }
      const id = pick('id')
      const published = pick('published')
      return {
        title: cleanTitle(pick('title')),
        year: Number(published.slice(0, 4)) || 0,
        citations: 0,
        venue: 'arXiv',
        url: id,
        pdf: id ? id.replace('/abs/', '/pdf/') : '',
        authors: (chunk.match(/<name>([^<]+)<\/name>/g) ?? []).slice(0, 3).map((row) => row.replace(/<\/?name>/g, '')).join('、'),
        source: 'arXiv',
      }
    }).filter((row) => row.title)
  }

  const findPapers = async (query, options) => {
    const text = String(query ?? '').trim()
    if (!text) throw new Error('要搜什么？')
    const top = Math.max(3, Math.min(15, Number(options?.top ?? 8)))
    const since = Number(options?.since) > 1900 ? Number(options.since) : 0
    const cacheKey = text + '|' + since + '|' + top
    const cached = paperCache.get(cacheKey)
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.items

    const batches = await Promise.allSettled([
      searchOpenAlex(text, since, top),
      searchSemantic(text, since, top),
      searchArxiv(text, since, top),
    ])
    const merged = new Map()
    for (const batch of batches) {
      if (batch.status !== 'fulfilled') continue
      for (const row of batch.value) {
        const key = titleKey(row.title)
        if (!key) continue
        const prev = merged.get(key)
        if (!prev) {
          merged.set(key, { ...row })
          continue
        }
        merged.set(key, {
          ...prev,
          citations: Math.max(prev.citations, row.citations),
          pdf: prev.pdf || row.pdf,
          url: prev.url || row.url,
          venue: prev.venue || row.venue,
          authors: prev.authors || row.authors,
          year: prev.year || row.year,
          source: prev.source === row.source ? prev.source : prev.source + '+' + row.source,
        })
      }
    }
    const list = [...merged.values()]
      .filter((row) => row.title && (!since || Number(row.year) >= since))
      .map((row) => ({
        ...row,
        score: Math.log1p(row.citations) + (row.pdf ? 0.8 : 0) + (Number(row.year) >= new Date().getFullYear() - 1 ? 0.6 : 0),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, top)
    paperCache.set(cacheKey, { at: Date.now(), items: list })
    if (paperCache.size > 40) paperCache.clear()
    return list
  }


  /* 刚新增的笔记：算出它落在雷达哪个方向，前端在顶点闪一个蓝圈（60 秒） */
  const freshNotes = []
  const markFreshNote = async (title, text) => {
    try {
      // 云端模式没有 /embed：用最近邻所在的雷达方向近似，读 .radar-cache.json 的 relBins
      if (service.remote) {
        const near = await service.search(String(title ?? '') + ' ' + String(text ?? '').slice(0, 300), 3, 0.2)
        let bins = []
        try {
          const cache = JSON.parse(readFileSync(join(HERE, '.radar-cache.json'), 'utf8'))
          bins = Array.isArray(cache?.relBins) ? cache.relBins : []
        } catch {
          bins = []
        }
        const lookup = new Map(bins.map((row) => [row[0], row[1]]))
        for (const hit of near?.hits ?? []) {
          const bin = lookup.get(String(hit.rel ?? ''))
          if (bin === undefined) continue
          freshNotes.push({ at: Date.now(), bin: Number(bin), title: String(title ?? '') })
          while (freshNotes.length > 24) freshNotes.shift()
          return
        }
        return
      }
      let basis = null
      try {
        basis = JSON.parse(readFileSync(join(HERE, '.memory-field.json'), 'utf8'))?.basis ?? null
      } catch {
        basis = null
      }
      if (!basis || !Array.isArray(basis.v1) || !basis.v1.length) return
      const embedded = await service.embed(String(text ?? '').slice(0, 1200))
      const vec = embedded?.vec
      if (!Array.isArray(vec) || !vec.length) return
      const mean = basis.mean || []
      const v1 = basis.v1 || []
      const v2 = basis.v2 || []
      let a = 0
      let b = 0
      for (let i = 0; i < vec.length; i += 1) {
        const centered = vec[i] - (mean[i] ?? 0)
        a += centered * (v1[i] ?? 0)
        b += centered * (v2[i] ?? 0)
      }
      const bin = binIndex(Math.atan2(b, a), 8)
      freshNotes.push({ at: Date.now(), bin, title: String(title ?? '') })
      while (freshNotes.length > 24) freshNotes.shift()
    } catch {
      /* 计算失败不影响写入 */
    }
  }

  /* ------------------------------------------------------------- the tools */

  track(ctx.tools.register({
    name: 'brain_search',
    description:
      '语义检索用户的第二大脑（Obsidian 笔记库，6565 个块）。当问题涉及用户读过的书、做过的笔记、'
      + '过去的想法、飞鸽/Sparkvector 产品设计，或需要引用用户自己的观点时使用。返回相关度排序的笔记片段。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索词或问题，用自然语言即可' },
        k: { type: 'number', description: '返回条数，默认 6，最多 30' },
        pathPrefix: { type: 'string', description: '只在包含该子串的路径内检索，如 "Reading" 或 "diary"' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          hits: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                score: { type: 'number' },
                path: { type: 'string' },
                rel: { type: 'string' },
                pathLabel: { type: 'string' },
                text: { type: 'string' },
              },
            },
          },
        },
      },
      render(_args, value) {
        const data = value ?? {}
        return [{ type: 'text', text: renderHits(data.query ?? '', data.hits ?? [], config.minScore) }]
      },
    },
    async execute(args) {
      const query = String(args?.query ?? '').trim()
      if (!query) throw new Error('query is required')
      const result = await service.search(
        query,
        Number(args?.k ?? 6),
        config.minScore,
        args?.pathPrefix ? String(args.pathPrefix) : undefined,
      )
      recordPulses('agent', (result.hits ?? []).map((hit) => ({
        path: hit.path,
        rel: hit.rel ?? hit.path,
        title: hit.title || hit.pathLabel || labelOf(hit.path),
      })))
      const at = Date.now()
      const entries = (result.hits ?? []).map((hit) => ({
        title: String(hit.pathLabel || hit.title || '').split(' · ').pop().replace(/\.md$/i, ''),
        rel: String(hit.rel ?? hit.path ?? ''),
        score: Number(hit.score ?? 0),
        at,
        snippet: String(hit.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
      }))
      if (entries.length) {
        searchHistory.unshift({ at, query: clip(query, 80), hits: entries })
        while (searchHistory.length > 10) searchHistory.pop()
      }
      return { query: result.query, hits: result.hits }
    },
  }))

  // 概念场：把库里已有的解释按向量捞出来，正文用 ⟦c1⟧ 标注
  track(ctx.tools.register({
    name: 'brain_concept',
    description:
      '在第二大脑的「概念场」里按向量检索已有的概念解释。当回复中要用到生僻、专业或难懂的概念，'
      + '需要先用库里已有的解释把它讲清楚时调用。返回带编号的概念解释；正文里用 ⟦c1⟧ 标注对应概念。',
    parameters: {
      type: 'object',
      properties: {
        concept: { type: 'string', description: '要解释的概念名，如「掩码自编码器」' },
        k: { type: 'number', description: '返回条数，默认 3，最多 5' },
        relations: {
          type: 'array',
          description: '看完候选后写回：每条的 index 与它和被解释概念之间的关系说明（一句话，60 字内）。写回后卡片只显示这句说明。',
          items: {
            type: 'object',
            properties: {
              index: { type: 'number' },
              text: { type: 'string' },
            },
            required: ['index', 'text'],
            additionalProperties: false,
          },
        },
      },
      required: ['concept'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          concept: { type: 'string' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                index: { type: 'number' },
                title: { type: 'string' },
                rel: { type: 'string' },
                score: { type: 'number' },
                text: { type: 'string' },
                relation: { type: 'string' },
              },
            },
          },
          updated: { type: 'boolean' },
        },
      },
      render(_args, value) {
        const data = value ?? {}
        const items = data.items ?? []
        if (!items.length) return [{ type: 'text', text: `概念场里没有「${data.concept ?? ''}」的解释。` }]
        return [{
          type: 'text',
          text: items
            .map((item) => `⟦c${item.index}⟧ ${item.title}（相关度 ${Number(item.score).toFixed(3)}）\n${clip(item.text, 420)}`)
            .join('\n\n'),
        }, {
          type: 'text',
          text: '下一步：从上面挑出真正对应的条目，各写一句「这条已有解释与被解释概念的关系」（60 字内），'
            + `再调用 brain_concept({concept: '${data.concept ?? ''}', relations: [{index, text}]}) 写回。`
            + '卡片只显示这句说明，不显示原文。',
        }]
      },
    },
    async execute(args) {
      const concept = String(args?.concept ?? '').trim()
      if (!concept) throw new Error('concept is required')

      // 第二批调用：把模型写好的"关联说明"挂回对应概念
      const relations = Array.isArray(args?.relations) ? args.relations : []
      if (relations.length) {
        const byIndex = new Map(conceptBatch.items.map((item) => [Number(item.index), item]))
        for (const row of relations) {
          const item = byIndex.get(Number(row?.index ?? 0))
          if (item) item.relation = String(row?.text ?? '').trim()
        }
        conceptBatch = { ...conceptBatch, at: Date.now() }
        return { concept: conceptBatch.concept, items: conceptBatch.items, updated: true }
      }
      const limit = Math.min(5, Math.max(1, Number(args?.k ?? 3)))
      // 云端概念笔记的 category 是「概念」，不是本地目录名 explains。阈值 0.3（服务端低于 0.28 不返回）。
      const result = service.remote
        ? await service.search(concept, limit, 0.3, undefined, { category: '概念' })
        : await service.search(concept, limit, 0.5, 'explains')
      const items = []
      for (const [index, hit] of (result.hits ?? []).entries()) {
        let body = ''
        const rel = String(hit.rel ?? '').replace(/\\/g, '/')
        if (rel.startsWith('remote/')) {
          try {
            const note = await service.remoteNote(String(hit.id || rel.slice('remote/'.length)))
            body = String(note?.body ?? hit.text ?? '')
          } catch {
            body = String(hit.text ?? '')
          }
        } else {
          try {
            body = readFileSync(absolute(hit.rel), 'utf8')
          } catch {
            body = String(hit.text ?? '')
          }
        }
        const clean = body
          .replace(/^---[\s\S]*?---/, '')
          .replace(/^#{1,6}\s*/gm, '')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
        items.push({
          index: index + 1,
          title: String(hit.title || hit.pathLabel || '').trim()
            || labelOf(hit.path).split(' · ').pop().replace(/\.md$/i, ''),
          rel: hit.rel,
          score: Number(hit.score ?? 0),
          text: clip(clean, 900),
          relation: '',
        })
      }
      conceptBatch = { at: Date.now(), turn: Number(args?.turn ?? 0), concept, items }
      return { concept, items }
    },
  }))

  track(ctx.tools.register({
    name: 'brain_paper',
    description:
      '找论文（中文或英文关键词）。并行检索 OpenAlex、Semantic Scholar、arXiv，去重后按"被引 + 有无全文 + 是否新"排序，'
      + '只返回候选列表和链接，不写入第二大脑——由用户自己阅览后再决定收录。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '研究主题，用自然语言或英文关键词均可' },
        since: { type: 'number', description: '只要该年及以后的论文，如 2023；不填则不限' },
        top: { type: 'number', description: '返回条数，默认 8，最多 15' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                year: { type: 'number' },
                citations: { type: 'number' },
                venue: { type: 'string' },
                url: { type: 'string' },
                pdf: { type: 'string' },
                authors: { type: 'string' },
                source: { type: 'string' },
              },
            },
          },
        },
      },
      render(_args, value) {
        const data = value ?? {}
        const items = data.items ?? []
        if (!items.length) return [{ type: 'text', text: '没有找到候选论文。' }]
        const lines = items.map((row, index) => {
          const meta = [row.year || '', row.citations ? '被引 ' + row.citations : '', row.venue || ''].filter(Boolean).join(' · ')
          return (index + 1) + '. ' + row.title + '\n   ' + meta + (row.authors ? '\n   ' + row.authors : '')
            + '\n   摘要页：' + (row.url || '(无)')
            + (row.pdf ? '\n   全文 PDF：' + row.pdf : '\n   全文 PDF：(未开放)')
        })
        return [{ type: 'text', text: '候选论文（' + items.length + ' 条，未写入第二大脑）：\n\n' + lines.join('\n\n') }]
      },
    },
    async execute(args) {
      const items = await findPapers(String(args?.query ?? ''), {
        since: args?.since,
        top: args?.top,
      })
      return { query: String(args?.query ?? ''), items }
    },
  }))

  track(ctx.tools.register({
    name: 'brain_read',
    description: '读取第二大脑里的一篇笔记全文（Markdown）。path 用相对路径，如 "diary/关于睡觉.md"。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对 Obsidian 库根目录的路径' },
        maxChars: { type: 'number', description: '最多返回多少字，默认 12000' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          rel: { type: 'string' },
          text: { type: 'string' },
          truncated: { type: 'boolean' },
        },
      },
      render(_args, value) {
        const data = value ?? {}
        return [{ type: 'text', text: `# ${data.rel}\n\n${data.text}${data.truncated ? '\n\n（已截断）' : ''}` }]
      },
    },
    async execute(args) {
      const target = absolute(String(args?.path ?? ''))
      if (!insideRoots(target)) throw new Error(`path escapes the library: ${target}`)
      const limit = Number(args?.maxChars ?? 12000)
      const raw = await readFile(target, 'utf8')
      const truncated = raw.length > limit
      return {
        path: target,
        rel: relToRoots(target),
        text: truncated ? raw.slice(0, limit) : raw,
        truncated,
      }
    },
  }))

  /* ------------------------------------------------------- 写库硬闸 */
  /**
   * 对话录入 / 删除前的强制确认：挂进待确认队列，等 Client 的居中模态给答案。
   * 点「确认」才返回 true；点取消、超时（3 分钟）、或页面没连上都是 false——
   * 也就是一个字节都不写。
   * @returns {Promise<boolean>}
   */
  // 删除一篇记忆：确认窗口 + 云端删除 + 本地移入 .trash。
  // brain_forget 工具和「全部记忆」页的垃圾桶按钮都走这里，保证逐条确认。
  const forgetByPath = async (rawPath, exec) => {
    const raw = String(rawPath ?? '').trim()
    const slash = raw.replace(/\\/g, '/')
    let cloudId = slash.startsWith('remote/') ? slash.slice('remote/'.length) : ''
    let target = ''
    let relPath = slash
    if (!cloudId) {
      target = absolute(raw)
      if (!insideRoots(target)) throw new Error(`path escapes the library: ${target}`)
      relPath = relToRoots(target)
      cloudId = remoteIdInFile(target) || mappedRemoteId(relPath)
    } else {
      const localRel = localRelForRemoteId(cloudId)
      if (localRel) {
        const candidate = absolute(localRel)
        if (existsSync(candidate) && insideRoots(candidate)) {
          target = candidate
          relPath = relToRoots(candidate)
        }
      }
    }
    const rootOfTarget = target
      ? (roots.find((root) => {
        const rel = relative(root, target)
        return rel && !rel.startsWith('..') && !rel.includes(':')
      }) ?? roots[0])
      : roots[0]
    const trash = join(rootOfTarget, '.trash')
    const when = stamp()
    const dest = target
      ? join(trash, `${when.full.replace(/:/g, '-')}-${relPath.replace(/[\\/]/g, '_')}`)
      : ''

    const answer = await confirmWrite(exec, {
      id: 'brain-forget-confirm',
      header: '确认删除',
      question: `即将从第二大脑移除：${relPath}`,
      approve: '删除',
      cancel: '取消',
      details: [
        cloudId ? '云端这篇笔记会一起删除' : '云端没有对应编号，只处理本地文件',
        target ? '会移动到：.trash\\（可恢复，原文件不丢）' : '本地没有对应文件',
        `来源：${target || slash}`,
      ],
    })
    if (!answer?.approved) return { cancelled: true, rel: relPath }
    beginActivity(`正在移除 ${relPath}`)
    try {
      if (service.remote && cloudId) {
        try {
          await service.remoteDeleteNote(cloudId)
        } catch (error) {
          const message = String(error?.message ?? error)
          if (!message.includes('404')) throw error
        }
        dropRemote(relPath, cloudId)
      }
      let removedChunks = 0
      let movedTo = ''
      if (target && existsSync(target)) {
        await mkdir(trash, { recursive: true })
        const removed = await service.remove(target)
        removedChunks = removed.removedChunks ?? 0
        await rename(target, dest)
        movedTo = relToRoots(dest)
      }
      return { rel: relPath, movedTo, removedChunks }
    } finally {
      endActivity()
    }
  }

  const confirmWrite = async (exec, spec) => {
    if (exec?.signal?.aborted) return false
    return requestConfirm(spec)
  }

  track(ctx.tools.register({
    name: 'brain_capture',
    description:
      '把一条值得长期保留的观点写进第二大脑（DSH 原生笔记库的 captures/ 目录）并立刻建索引。'
      + '写入前会在屏幕中央弹出确认窗，用户点了「确认录入」才会真正写入；调用前不必另行询问。'
      + '正文是给人反复重读的，不是速记：用完整句子写成能独立看懂的小短文（一般 150–400 字）。'
      + '开头一句话给结论，接着写清它为什么成立、依据是什么、在什么条件下失效，必要时补一个具体例子。'
      + '不要用电报体、箭头、缩写或纯关键词罗列；不要假设读者记得这次对话的前因后果——把必要的背景用半句话带出来。'
      + '标题要能独立表意（不要出现「这条」「上面说的」这类指代）。',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '笔记标题，会成为文件名' },
        content: { type: 'string', description: '正文，Markdown，写清楚这条观点是什么、为什么重要' },
        tags: { type: 'array', items: { type: 'string' }, description: '标签，可选' },
        source: { type: 'string', description: '来源说明，如"与 DSH 的对话，2026-11-06"' },
      },
      required: ['title', 'content'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          rel: { type: 'string' },
          chunks: { type: 'number' },
          cancelled: { type: 'boolean' },
        },
      },
      render(_args, value) {
        const data = value ?? {}
        if (data.cancelled) {
          return [{ type: 'text', text: `已取消：没有写入 ${data.rel ?? '任何笔记'}` }]
        }
        return [{
          type: 'text',
          text: `已录入：${data.rel}（${data.chunks} 个块，已进索引）`,
        }]
      },
    },
    async execute(args, exec) {
      const title = String(args?.title ?? '').trim()
      const content = String(args?.content ?? '').trim()
      if (!title) throw new Error('title is required')
      if (!content) throw new Error('content is required')

      const dir = join(config.notesDir, config.captureDir)
      const when = stamp()
      const tags = Array.isArray(args?.tags) ? args.tags.map((t) => String(t).trim()).filter(Boolean) : []

      const answer = await confirmWrite(exec, {
        id: 'brain-capture-confirm',
        header: '录入第二大脑',
        approve: '确认录入',
        cancel: '取消',
        details: [
          `目录：${config.captureDir}`,
          `来源：${String(args?.source ?? 'dsh-conversation')}`,
        ],
        fields: [
          { key: 'title', label: '标题', value: title, multiline: false },
          { key: 'tags', label: '标签（用、分隔）', value: tags.join('、'), multiline: false },
          { key: 'content', label: '正文', value: content, multiline: true },
        ],
      })
      if (!answer?.approved) return { cancelled: true, rel: '' }

      const edited = answer.values ?? {}
      const finalTitle = String(edited.title ?? title).trim() || title
      const finalContent = String(edited.content ?? content).trim() || content
      const finalTags = String(edited.tags ?? tags.join('、'))
        .split(/[、,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean)

      beginActivity('正在写入云端')
      try {
        if (!service.remote) throw new Error('第二大脑未连接云端，无法写入')
        const created = await service.remoteCreateNote({
          title: finalTitle,
          body: finalContent,
          tags: finalTags,
          category: String(config.captureDir || 'captures'),
        })
        const remoteId = String(created?.id ?? '')
        if (!remoteId) throw new Error('云端未返回笔记 id')
        return { path: '', rel: 'remote/' + remoteId, chunks: 0 }
      } finally {
        endActivity()
      }
    },
  }))

  track(ctx.tools.register({
    name: 'brain_forget',
    description:
      '从第二大脑移除一篇笔记：移到 Obsidian 的 .trash 目录（可恢复），并从索引里删除。'
      + '执行前会在屏幕中央弹出确认窗，用户点了「删除」才会执行。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '相对 Obsidian 库根目录的路径' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          rel: { type: 'string' },
          movedTo: { type: 'string' },
          removedChunks: { type: 'number' },
          cancelled: { type: 'boolean' },
        },
      },
      render(_args, value) {
        const data = value ?? {}
        if (data.cancelled) {
          return [{ type: 'text', text: `已取消：${data.rel ?? '该笔记'} 仍留在原处，索引未改动` }]
        }
        return [{
          type: 'text',
          text: `已移除 ${data.rel}（移到 ${data.movedTo}，索引清了 ${data.removedChunks} 个块）`,
        }]
      },
    },
    async execute(args, exec) {
      return forgetByPath(args?.path, exec)
    },
  }))

  track(ctx.tools.register({
    name: 'brain_status',
    description: '诊断第二大脑：检索服务是否在跑、索引进度、以及最近一次自动召回的命中情况。排查"为什么没召回"时用。',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: {
        type: 'object',
        properties: {
          running: { type: 'boolean' },
          port: { type: 'number' },
          chunks: { type: 'number' },
          dim: { type: 'number' },
          recall: { type: 'array' },
          error: { type: 'string' },
        },
      },
      render(_args, value) {
        const data = value ?? {}
        const lines = [
          data.running
            ? `服务: 运行中${data.port ? ` (端口 ${data.port})` : ''}`
            : '服务: 已休眠（按需启动，下次检索约 25 秒拉起）',
          `索引: ${data.chunks ?? 0} 块 / ${data.dim ?? 0} 维`,
        ]
        if (data.error) lines.push(`错误: ${data.error}`)
        if (!data.recall?.length) lines.push('自动召回: 本会话还没有记录')
        for (const item of data.recall ?? []) {
          lines.push(`召回: 「${item.query}」→ ${item.hits} 条命中，turn ${item.turn}，${item.ageSeconds}s 前`)
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute() {
      const recall = [...recallCache.entries()].map(([id, v]) => ({
        session: id.slice(0, 8),
        query: clip(v.query, 60),
        hits: v.hits.length,
        turn: v.turn ?? null,
        ageSeconds: Math.round((Date.now() - v.at) / 1000),
      }))
      if (!service.isReady()) {
        return { running: false, chunks: 0, dim: 0, recall }
      }
      try {
        const health = await service.health()
        return {
          running: true,
          port: health.port ?? service.port ?? 0,
          chunks: health.chunks,
          dim: health.dim,
          recall,
        }
      } catch (error) {
        return { running: false, chunks: 0, dim: 0, recall, error: error.message }
      }
    },
  }))

  /* ------------------------------------------------------------- indicator */

  const webServer = ctx.webServer
  if (webServer && typeof webServer.register === 'function') {
    const safeRegister = (route) => {
      try {
        track(webServer.register(route))
      } catch (error) {
        console.warn(`[dsh-brain] route ${route.path} not registered:`, error.message)
      }
    }

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/pulses',
      handler: (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const since = Number(url.searchParams.get('since') ?? 0) || 0
        const list = pulses.filter((pulse) => pulse.at > since).slice(-40)
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        const recent = {}
        for (const domain of Object.keys(pulseCounts)) recent[domain] = recentPulseCount(domain)
        const enriched = list.map((pulse) => ({
          ...pulse,
          recent: pulse.domain ? (recent[pulse.domain] ?? 0) : 0,
        }))
        // events 给雷达用：带 rel 和 turn，能定位到具体方向
        res.end(JSON.stringify({
          pulses: enriched,
          events: pulseEvents.filter((event) => event.at > since).slice(-40),
          fresh: freshNotes.filter((row) => Date.now() - row.at < 60000),
          counts: pulseCounts,
          recent,
        }))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/account',
      handler: async (_req, res) => {
        let payload = { ok: false }
        try {
          payload = await service.accountInfo()
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/account/login',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const phone = String(input.phone ?? '').replace(/\D/g, '')
          const password = String(input.password ?? '')
          const mode = input.mode === 'register' ? 'register' : 'login'
          if (!/^1[3-9]\d{9}$/.test(phone)) throw new Error('请输入 11 位手机号')
          if (password.length < 10) throw new Error('密码至少 10 位')
          payload = await service.accountAuth(phone, password, mode)
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error), code: String(error?.code ?? '') }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/capture',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          payload = { ok: true, ...(await service.captureFromUi(input)) }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/cite',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false, marks: [] }
        try {
          const input = JSON.parse(body || '{}')
          payload = await service.citeAnswer(input.answer, input.snippets)
        } catch (error) {
          payload = { ok: false, marks: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/account/dsh',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          payload = await service.bindDshAccount(input.account)
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/account/enable',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          service.setDisabled(Boolean(input.disabled))
          payload = { ok: true, disabled: Boolean(input.disabled) }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/account/logout',
      handler: (_req, res) => {
        let payload = { ok: false }
        try {
          payload = service.accountLogout()
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/status',
      handler: (_req, res) => {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({ ...service.snapshot(), lastHits: latestRecall.hits.length ? latestRecall.hits : lastHits, recallTurn: latestRecall.turn, recallHistory }))
      },
    })

    // 用户开始在输入框里打字时就预热：把 25 秒冷启动挪到发送之前。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/warm',
      handler: async (req, res) => {
        let payload = { started: false, ready: service.isReady() }
        try {
          if (!service.isReady()) {
            payload.started = true
            service.start().catch((error) => console.warn('[dsh-brain] warm failed:', error.message))
          }
        } catch (error) {
          payload.error = String(error?.message ?? error)
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(payload))
      },
    })

    // 划词解释：解释选中的那句话在当前上下文里的意思
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/explain',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const text = String(input.text ?? '').trim().slice(0, 400)
          const around = String(input.around ?? '').replace(/\s+\n/g, '\n').trim().slice(0, 4000)
          if (!text) throw new Error('没有选中内容')
          let hits = []
          try {
            if (service.isReady()) {
              const found = await service.search(text, 3, 0.5)
              hits = (found.hits ?? []).map((hit) => ({
                title: labelOf(hit.path),
                text: cleanPointText(hit.text ?? '').replace(/\s+/g, ' ').slice(0, 120),
              }))
            }
          } catch {
            hits = []
          }
          const conversation = recentConversation.slice(-8).map((row) => (row.role === 'user' ? '我：' : 'AI：') + row.text)
          try {
            appendFileSync(join(HERE, '.explain-debug.jsonl'), JSON.stringify({
              at: Date.now(),
              contextCount: conversation.length,
              selected: String(text ?? '').slice(0, 60),
              head: conversation.slice(-2).map((row) => row.slice(0, 60)),
            }) + String.fromCharCode(10), 'utf8')
          } catch {
            /* 调试写入失败不影响主流程 */
          }
          const reply = await askModel(
            [
              '你在解释用户选中的一句话，回答要短、要准。',
              '必须先读【这句话所在的那条消息】，再解释这句话在这条消息里指什么；只有在消息里完全找不到线索时，才退回通用解释，并明说「这条消息里没提到」。',
              '禁止用「缺乏上下文时」这类空转说法。',
              '按这个顺序说：',
              '1) 这句话字面上在说什么（1 句）；',
              '2) 在下面这条消息的语境里，它具体指什么、为什么这么说（1-2 句）；',
              '3) 如果里面有术语、缩写或行业黑话，用一句白话讲清。',
              '要求：总字数不超过 130 字；不要客套，不要复述原句，不要分点编号，直接连着说。',
            ].join('\n'),
            [
              '【选中的话】',
              toSafeQuotes(text),
              '',
              '【这句话所在的那条消息（优先依据）】',
              around || '（未提供）',
              '',
              '【可能的参考材料（可参考，不要逐字抄）】',
              hits.length ? hits.map((hit, i) => (i + 1) + '. 《' + hit.title + '》' + hit.text).join('\n') : '（没有）',
            ].join('\n'),
            1200
          )
          // 概念场里最相关的三条概念（只在检索服务就绪时算，失败不影响解释）
          let concepts = []
          try {
            if (service.isReady()) {
              const found = await service.search(text, 3, 0.35, 'explains')
              concepts = (found.hits ?? []).map((hit) => ({
                title: labelOf(hit.path).split(' · ').pop().replace(/^explain-/, ''),
                rel: relToRoots(hit.path),
                score: Number(hit.score ?? 0),
              }))
            }
          } catch {
            concepts = []
          }
          payload = { ok: true, text: fromSafeQuotes(String(reply ?? '').trim()), concepts }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 划词解释：删除一条（移到 .trash，可恢复）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/forget',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const out = await forgetByPath(input.path)
          payload = { ok: true, ...out }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/explains/delete',
      handler: async (req, res) => {
        // 删除一律经 brain_forget（逐条确认窗口），这里不再直接删
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: false, error: '删除必须经 brain_forget 逐条确认' }))
      },
    })

    // 概念场的悬停：某个概念最接近的几条记忆（可点击查看）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/concept/neighbors',
      handler: async (req, res) => {
        let payload = { ok: false, items: [] }
        try {
          const url = new URL(req.url ?? '', 'http://127.0.0.1')
          const rel = String(url.searchParams.get('rel') ?? '').replace(/\\/g, '/')
          if (!rel.startsWith('explains/')) throw new Error('rel 必须是 explains/ 下的路径')
          const k = Math.max(1, Math.min(10, Number(url.searchParams.get('k') ?? 6)))
          const neighborFile = join(HERE, '.concepts-neighbors.json')
          let cache = {}
          try {
            cache = JSON.parse(readFileSync(neighborFile, 'utf8')) ?? {}
          } catch {
            cache = {}
          }
          const cached = cache[rel]
          if (cached && Array.isArray(cached.items) && cached.items.length) {
            payload = { ok: true, items: cached.items.slice(0, k), cached: true }
          } else {
            const full = join(config.notesDir, rel)
            const text = readFileSync(full, 'utf8')
            const quote = String(text.match(/## 原句\s*\n+>\s*(.+)/)?.[1] ?? '').trim()
            const explainBlock = String(text.split('## 解释')[1] ?? '').split('##')[0].replace(/\n{2,}/g, '\n').trim().slice(0, 500)
            const found = await service.search((quote + ' ' + explainBlock).slice(0, 500), 16, 0.3)
            const seen = new Set()
            const near = []
            for (const hit of found?.hits ?? []) {
              const rawPath = String(hit.path ?? '').replace(/\\/g, '/')
              if (rawPath.includes('explains')) continue
              if (seen.has(rawPath)) continue
              seen.add(rawPath)
              const idx = rawPath.indexOf('brain/notes/')
              const itemRel = idx >= 0 ? rawPath.slice(idx + 'brain/notes/'.length) : rawPath.replace(/.*notes[\\/]/, '')
              near.push({
                rel: itemRel,
                abs: rawPath,
                title: String(hit.title ?? '').trim() || itemRel.replace(/\.md$/i, ''),
                text: String(hit.text ?? '').replace(/\s+/g, ' ').slice(0, 140),
                score: Number(hit.score ?? 0),
              })
              if (near.length >= k) break
            }
            cache[rel] = { mtime: Date.now(), items: near }
            try {
              writeFileSync(neighborFile, JSON.stringify(cache), 'utf8')
            } catch {
              /* 忽略 */
            }
            payload = { ok: true, items: near }
          }
        } catch (error) {
          payload = { ok: false, items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 概念场：把划词解释存下来的概念按向量距离铺到二维平面（布局带缓存，只给新概念补坐标）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/concepts',
      handler: async (_req, res) => {
        let payload = { ok: false, items: [] }
        try {
          // 云端模式：概念 = 分类「概念」的笔记，坐标用 /v1/vectors 的整篇向量投影
          if (service.remote) {
            const list = await service.listRemoteNotes()
            const concepts = (list.items ?? []).filter((note) => String(note.category ?? '') === '概念')
            const vectors = await service.noteVectors({ includeHiddenFields: true })
            const byId = new Map()
            for (const row of vectors.items ?? []) {
              byId.set(String(row.path ?? '').replace(/^remote\//, ''), row.vec)
            }
            let rows = concepts
              .map((note) => ({ id: note.id, title: String(note.title ?? ''), body: String(note.body ?? ''), vec: byId.get(note.id) }))
              .filter((row) => Array.isArray(row.vec) && row.vec.length)
            if (!rows.length) {
              payload = { ok: true, items: [], note: '概念场里还没有云端笔记' }
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
              return
            }
            // 先沿用记忆场的主轴（同一个向量空间），没有就现算两组主成分
            let basis = null
            try {
              basis = JSON.parse(readFileSync(join(HERE, '.memory-field.json'), 'utf8'))?.basis ?? null
            } catch {
              basis = null
            }
            const dim = rows[0].vec.length
            if (!basis || !Array.isArray(basis.v1) || basis.v1.length !== dim) {
              const mean = new Array(dim).fill(0)
              for (const row of rows) for (let d = 0; d < dim; d += 1) mean[d] += row.vec[d] / rows.length
              const centered = rows.map((row) => row.vec.map((v, d) => v - mean[d]))
              const power = (seed) => {
                let vec = mean.map((_, d) => ((d * 37 + 11) % 13) / 13 - 0.5)
                for (let iter = 0; iter < 24; iter += 1) {
                  const next = new Array(dim).fill(0)
                  for (const row of centered) {
                    let dot = 0
                    for (let d = 0; d < dim; d += 1) dot += row[d] * vec[d]
                    for (let d = 0; d < dim; d += 1) next[d] += dot * row[d]
                  }
                  const norm = Math.sqrt(next.reduce((s, v) => s + v * v, 0)) || 1
                  vec = next.map((v) => v / norm)
                }
                return vec
              }
              const v1 = power(1)
              const v2 = (() => {
                const proj = (row, base) => row.reduce((s, v, d) => s + v * base[d], 0)
                const residual = centered.map((row) => {
                  const c = proj(row, v1)
                  return row.map((v, d) => v - c * v1[d])
                })
                let vec = mean.map((_, d) => ((d * 17 + 5) % 11) / 11 - 0.5)
                for (let iter = 0; iter < 24; iter += 1) {
                  const next = new Array(dim).fill(0)
                  for (const row of residual) {
                    const dot = row.reduce((s, v, d) => s + v * vec[d], 0)
                    for (let d = 0; d < dim; d += 1) next[d] += dot * row[d]
                  }
                  const norm = Math.sqrt(next.reduce((s, v) => s + v * v, 0)) || 1
                  vec = next.map((v) => v / norm)
                }
                return vec
              })()
              let maxA = 0
              let maxB = 0
              for (const row of centered) {
                let a = 0
                let b = 0
                for (let d = 0; d < dim; d += 1) {
                  a += row[d] * v1[d]
                  b += row[d] * v2[d]
                }
                maxA = Math.max(maxA, Math.abs(a))
                maxB = Math.max(maxB, Math.abs(b))
              }
              basis = { mean, v1, v2, scaleX: maxA || 1, scaleY: maxB || 1 }
            }
            const items = rows.map((row) => {
              let a = 0
              let b = 0
              for (let d = 0; d < row.vec.length; d += 1) {
                const centered = row.vec[d] - (basis.mean[d] ?? 0)
                a += centered * basis.v1[d]
                b += centered * basis.v2[d]
              }
              return {
                rel: 'remote/' + row.id,
                name: row.title,
                title: row.title,
                captured: '',
                quote: '',
                explanation: row.body.replace(/^#.*\n+/, '').replace(/\s+/g, ' ').trim().slice(0, 600),
                x: Math.max(-1, Math.min(1, a / (basis.scaleX || 1))),
                y: Math.max(-1, Math.min(1, b / (basis.scaleY || 1))),
                neighbors: [],
              }
            })
            payload = { ok: true, items, basis, source: 'cloud' }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(payload))
            return
          }
          const dir = join(config.notesDir, 'explains')
          const vecFile = join(HERE, '.concepts-cache.json')
          const neighborFile = join(HERE, '.concepts-neighbors.json')
          let neighborCache = {}
          try {
            neighborCache = JSON.parse(readFileSync(neighborFile, 'utf8')) ?? {}
          } catch {
            neighborCache = {}
          }
          const layoutFile = join(HERE, '.concepts-layout.json')
          let vecCache = {}
          try {
            vecCache = JSON.parse(readFileSync(vecFile, 'utf8')) ?? {}
          } catch {
            vecCache = {}
          }
          let layout = { items: {}, basis: null }
          try {
            const saved = JSON.parse(readFileSync(layoutFile, 'utf8'))
            if (saved && typeof saved === 'object') layout = { items: saved.items ?? {}, basis: saved.basis ?? null }
          } catch {
            /* 没有缓存就整体重算 */
          }
          const files = existsSync(dir)
            ? (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.md'))
            : []
          if (!files.length) {
            payload = { ok: true, items: [], note: '还没有概念，先在解释窗口点大脑按钮存几条' }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(payload))
            return
          }
          // 先看缓存够不够：全都命中就完全不碰检索服务，秒开
          const metas = []
          for (const name of files.slice(-80)) {
            const full = join(dir, name)
            const info = await stat(full)
            const text = readFileSync(full, 'utf8')
            const title = (text.match(/^title:\s*(.+)$/m)?.[1] ?? name).trim()
            const captured = (text.match(/^captured:\s*(.+)$/m)?.[1] ?? '').trim()
            const quote = (text.match(/## 原句\s*\n+>\s*(.+)/)?.[1] ?? '').trim()
            const explainBlock = text.split('## 解释')[1] ?? ''
            const explanation = explainBlock.split('##')[0].replace(/\*\*(问|答)：\*\*/g, '').replace(/\n{2,}/g, '\n').trim().slice(0, 600)
            metas.push({ name, mtime: info.mtimeMs, title, captured, quote, explanation })
          }
          const relOf = (name) => 'explains/' + name
          const needVec = metas.some((meta) => vecCache[meta.name]?.mtime !== meta.mtime)
          const needNear = metas.some((meta) => {
            const cached = neighborCache[relOf(meta.name)]
            return !cached || cached.mtime !== meta.mtime
          })
          const needsService = needVec || needNear || !layout.basis
          if (needsService && !service.isReady()) {
            service.start().catch(() => {})
            const deadline = Date.now() + 20000
            while (!service.isReady() && Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 400))
            }
          }
          const serviceReady = service.isReady()
          if (needVec && !serviceReady) throw new Error('检索服务还在启动，稍后重试')
          const items = []
          let embedded = 0
          for (const meta of metas) {
            let vec = vecCache[meta.name]?.mtime === meta.mtime ? vecCache[meta.name].vec : null
            if (!vec) {
              if (!serviceReady) continue
              const out = await service.embed((meta.quote + '\n' + meta.explanation).slice(0, 800))
              vec = out?.vec ?? null
              if (vec) {
                vecCache[meta.name] = { mtime: meta.mtime, vec }
                embedded += 1
              }
            }
            if (!vec) continue
            items.push({
              rel: relOf(meta.name),
              name: meta.name,
              title: meta.title,
              captured: meta.captured,
              quote: meta.quote,
              explanation: meta.explanation,
              vec,
              mtime: meta.mtime,
            })
          }
          try {
            writeFileSync(vecFile, JSON.stringify(vecCache), 'utf8')
          } catch {
            /* 缓存写失败不影响结果 */
          }
          // 每条概念最接近的几条记忆（不含其他概念），算过就缓存
          const needNeighbors = items.filter((item) => {
            const cached = neighborCache[item.rel]
            return !cached || cached.mtime !== item.mtime
          })
          for (const item of needNeighbors) {
            if (!service.isReady()) break
            try {
              const found = await service.search((item.quote + ' ' + item.explanation).slice(0, 500), 16, 0.3)
              const seen = new Set()
              const near = []
              for (const hit of found?.hits ?? []) {
                const rawPath = String(hit.path ?? '').replace(/\\/g, '/')
                if (rawPath.includes('/explains/') || rawPath.includes('explains')) continue
                if (seen.has(rawPath)) continue
                seen.add(rawPath)
                const idx = rawPath.indexOf('brain/notes/')
                const rel = idx >= 0 ? rawPath.slice(idx + 'brain/notes/'.length) : rawPath.replace(/.*notes[\\/]/, '')
                near.push({
                  rel,
                  abs: rawPath,
                  title: String(hit.title ?? '').trim() || rel.replace(/\.md$/i, ''),
                  text: String(hit.text ?? '').replace(/\s+/g, ' ').slice(0, 140),
                  score: Number(hit.score ?? 0),
                })
                if (near.length >= 6) break
              }
              neighborCache[item.rel] = { mtime: item.mtime, items: near }
            } catch {
              neighborCache[item.rel] = { mtime: item.mtime, items: [] }
            }
          }
          try {
            writeFileSync(neighborFile, JSON.stringify(neighborCache), 'utf8')
          } catch {
            /* 缓存写失败不影响结果 */
          }

          // 只保留还存在的条目
          const alive = new Set(items.map((item) => item.rel))
          for (const key of Object.keys(layout.items)) if (!alive.has(key)) delete layout.items[key]

          const project = (vec, basis) => {
            let m = 0
            let a = 0
            let b = 0
            for (let d = 0; d < vec.length; d += 1) {
              const centered = vec[d] - (basis.mean[d] ?? 0)
              m += centered * centered
              a += centered * basis.v1[d]
              b += centered * basis.v2[d]
            }
            return {
              x: Math.max(-1, Math.min(1, a / (basis.scaleX || 1))),
              y: Math.max(-1, Math.min(1, b / (basis.scaleY || 1))),
            }
          }

          const missing = items.filter((item) => !layout.items[item.rel] || layout.items[item.rel].mtime !== item.mtime)

          if (!layout.basis) {
            // 首次：全量 PCA，并把基底存下来，以后新概念直接投影到同一坐标系
            const n = items.length
            if (n === 1) {
              items[0].x = 0
              items[0].y = 0
            } else {
              const dim = items[0].vec.length
              const mean = new Array(dim).fill(0)
              for (const item of items) for (let d = 0; d < dim; d += 1) mean[d] += item.vec[d] / n
              const centered = items.map((item) => item.vec.map((v, d) => v - mean[d]))
              const K = centered.map((a2) => centered.map((b2) => {
                let s = 0
                for (let d = 0; d < dim; d += 1) s += a2[d] * b2[d]
                return s
              }))
              const power = (matrix, seed) => {
                let v = seed.slice()
                for (let iter = 0; iter < 80; iter += 1) {
                  const next = matrix.map((row) => row.reduce((s, value, j) => s + value * v[j], 0))
                  const norm = Math.sqrt(next.reduce((s, value) => s + value * value, 0)) || 1
                  v = next.map((value) => value / norm)
                }
                let lambda = 0
                const mv = matrix.map((row) => row.reduce((s, value, j) => s + value * v[j], 0))
                for (let i = 0; i < v.length; i += 1) lambda += v[i] * mv[i]
                return { v, lambda: Math.max(lambda, 0) }
              }
              const first = power(K, new Array(n).fill(1))
              const deflated = K.map((row, i) => row.map((value, j) => value - first.lambda * first.v[i] * first.v[j]))
              const second = power(deflated, new Array(n).fill(1).map((_, i) => (i % 2 ? 1 : -1)))
              // 空间中的主轴：v1 = Σ first.v[i] * centered[i]
              const axisFrom = (weights) => {
                const axis = new Array(dim).fill(0)
                for (let i = 0; i < n; i += 1) {
                  const w = weights[i]
                  for (let d = 0; d < dim; d += 1) axis[d] += w * centered[i][d]
                }
                const norm = Math.sqrt(axis.reduce((s, value) => s + value * value, 0)) || 1
                return axis.map((value) => value / norm)
              }
              const v1 = axisFrom(first.v)
              const v2 = axisFrom(second.v)
              const xs = centered.map((c) => c.reduce((s, value, d) => s + value * v1[d], 0))
              const ys = centered.map((c) => c.reduce((s, value, d) => s + value * v2[d], 0))
              const scaleX = Math.max(...xs.map(Math.abs), 1e-9)
              const scaleY = Math.max(...ys.map(Math.abs), 1e-9)
              items.forEach((item, index) => {
                item.x = xs[index] / scaleX
                item.y = ys[index] / scaleY
              })
              layout.basis = { mean, v1, v2, scaleX, scaleY }
            }
            for (const item of items) layout.items[item.rel] = { mtime: item.mtime, x: item.x ?? 0, y: item.y ?? 0 }
          } else if (missing.length) {
            // 有新概念：用存下来的基底投影，老概念坐标不动
            for (const item of missing) {
              const pos = project(item.vec, layout.basis)
              item.x = pos.x
              item.y = pos.y
              layout.items[item.rel] = { mtime: item.mtime, x: pos.x, y: pos.y }
            }
          }

          for (const item of items) {
            const saved = layout.items[item.rel]
            item.x = saved?.x ?? item.x ?? 0
            item.y = saved?.y ?? item.y ?? 0
            item.hits = conceptHits[item.rel] ?? 0
            item.neighbors = neighborCache[item.rel]?.items ?? []
            if (Array.isArray(item.vec)) item.vec = item.vec.map((value) => Math.round(value * 1000) / 1000)
            delete item.name
            delete item.mtime
          }
          try {
            writeFileSync(layoutFile, JSON.stringify(layout), 'utf8')
          } catch {
            /* 缓存写失败不影响结果 */
          }
          payload = { ok: true, items, basis: layout.basis ?? null, embedded, cached: items.length - embedded }
        } catch (error) {
          payload = { ok: false, items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 写想法里的「#」引用：按光标前那句话的向量找相近的记忆与概念
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/mention',
      handler: async (req, res) => {
        let payload = { ok: false, items: [] }
        try {
          const url = new URL(req.url ?? '', 'http://127.0.0.1')
          const q = String(url.searchParams.get('q') ?? '').trim().slice(0, 300)
          const mode = String(url.searchParams.get('mode') ?? 'note') === 'concept' ? 'concept' : 'note'
          const exclude = String(url.searchParams.get('exclude') ?? '').replace(/\\/g, '/')
          if (!q) {
            payload = { ok: true, items: [] }
          } else {
            if (!service.isReady()) {
              service.start().catch(() => {})
              const deadline = Date.now() + 12000
              while (!service.isReady() && Date.now() < deadline) {
                await new Promise((resolve) => setTimeout(resolve, 300))
              }
            }
            if (!service.isReady()) throw new Error('检索服务还在启动，稍后再试')
            const found = await service.search(q, 14, 0.25)
            const seen = new Set()
            const items = []
            for (const hit of found?.hits ?? []) {
              const rawPath = String(hit.path ?? '').replace(/\\/g, '/')
              const isConcept = rawPath.includes('/explains/') || rawPath.includes('explains/')
              if (exclude && (rawPath.endsWith('/' + exclude) || rawPath.endsWith(exclude))) continue
              if (mode === 'concept' && !isConcept) continue
              if (mode === 'note' && isConcept) continue
              if (seen.has(rawPath)) continue
              seen.add(rawPath)
              const index = rawPath.indexOf('brain/notes/')
              const rel = index >= 0 ? rawPath.slice(index + 'brain/notes/'.length) : rawPath
              const title = String(hit.title ?? '').trim() || rel.split('/').pop().replace(/\.md$/i, '')
              const key = title.toLowerCase()
              if (seen.has('title:' + key)) continue
              seen.add('title:' + key)
              items.push({
                rel,
                title,
                kind: isConcept ? 'concept' : 'note',
                text: String(hit.text ?? '').replace(/\s+/g, ' ').slice(0, 90),
                score: Number(hit.score ?? 0),
              })
              if (items.length >= 8) break
            }
            payload = { ok: true, items, basis: layout.basis ?? null }
          }
        } catch (error) {
          payload = { ok: false, items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 写想法：点「数据提示」后自行追问，返回数字 + 来源
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/data-query',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false, items: [] }
        try {
          const input = JSON.parse(body || '{}')
          const question = String(input.question ?? '').trim().slice(0, 500)
          const context = String(input.context ?? '').trim().slice(0, 1500)
          if (!question) throw new Error('问题为空')
          const reply = await askModel(
            [
              '你在回答一个具体的数据问题，答案要能被公开来源核对。',
              '要求：能给出确切数字就给确切数字（含单位）；查不到可靠数字就直说「暂无可引用的公开数据」，绝不编造。',
              '每条一行，格式严格为：数字｜这个数字到底指什么（口径：考察对象、统计范围、算法）｜它支撑了什么判断｜来源与年份',
              '第二段必须写清楚，不能只给一个数字让人猜；如果口径有争议，就写清争议点。',
              '最多 4 行，只输出数据行，不要前言、不要编号、不要解释格式。',
              '如果问题包含多个子项（比如几类细胞各自的数量），每个子项单独一行。',
            ].join('\n'),
            context
              ? '【正在写的内容】' + String.fromCharCode(10) + toSafeQuotes(context) + String.fromCharCode(10, 10) + '【要查的数据】' + String.fromCharCode(10) + toSafeQuotes(question)
              : toSafeQuotes(question),
            1600
          )
          const lines = fromSafeQuotes(String(reply ?? ''))
            .split(/\r?\n/)
            .map((line) => line.replace(/^[\s\-*•·]+/, '').replace(/^\d{1,2}[.)、]\s+/, '').trim())
            .filter(Boolean)
          const items = []
          for (const line of lines) {
            const parts = line.split(/[｜|]/).map((part) => part.trim()).filter(Boolean)
            if (!parts.length) continue
            items.push({ figure: parts[0] ?? '', meaning: parts[1] ?? '', support: parts[2] ?? '', source: parts[3] ?? '' })
            if (items.length >= 4) break
          }
          payload = { ok: true, items, basis: layout.basis }
        } catch (error) {
          payload = { ok: false, items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 写想法的「数据提示」：给正文找三条能撑住论点的真实数据
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/data-points',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false, items: [] }
        try {
          const input = JSON.parse(body || '{}')
          const text = String(input.text ?? '').trim().slice(0, 4000)
          if (!text) throw new Error('正文为空')
          const reply = await askModel(
            [
              '你在帮一篇随笔补数据。任务：从正文里挑出三个最需要实证的论断，各配一条公开可查的统计数字。',
              '硬要求：只写你有把握真实存在、且能被公开来源查到的数字；拿不准就不要编。',
              '如果某个论断确实没有可引用的公开统计数据，那一行就写：暂无可引用的公开数据｜说明为什么没有｜缺少哪类统计口径｜—',
              '每行一条，格式严格为：数字｜这个数字到底指什么（口径要写清楚，让人不用猜）｜它支撑了哪个论断｜来源与年份',
              '第二段最重要：要说明考察对象、统计范围和口径（例如「人脑对外行为输出速率，按打字与说话估算，不含内部加工」），不能只丢一个数字。',
              '数字尽量具体（带单位、比例或数量级）；来源写机构名或报告名加年份，例如 GSMA 2024、IEA 2023、Nature 2021。',
              '只输出三行，不要编号，不要前言后语，不要解释格式。',
            ].join('\n'),
            toSafeQuotes(text),
            1600
          )
          const lines = fromSafeQuotes(String(reply ?? ''))
            .split(/\r?\n/)
            .map((line) => line.replace(/^[\s\-*•·]+/, '').replace(/^\d{1,2}[.)、]\s+/, '').trim())
            .filter(Boolean)
          const items = []
          for (const line of lines) {
            const parts = line.split(/[｜|]/).map((part) => part.trim()).filter(Boolean)
            if (!parts.length) continue
            items.push({
              figure: parts[0] ?? '',
              meaning: parts[1] ?? '',
              support: parts[2] ?? '',
              source: parts[3] ?? '',
            })
            if (items.length >= 3) break
          }
          payload = { ok: true, items }
        } catch (error) {
          payload = { ok: false, items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    /* ---------------------------------------------------------- 便签 */
    // 便签存在插件目录，不进笔记库索引：它是临时抓取，不是正式笔记。
    const STICKY_FILE = join(HERE, '.sticky.json')
    let stickyState = { notes: [] }
    try {
      const saved = JSON.parse(readFileSync(STICKY_FILE, 'utf8'))
      if (saved && Array.isArray(saved.notes)) stickyState = saved
    } catch {
      stickyState = { notes: [] }
    }
    let stickyTimer = null
    const saveStickySoon = () => {
      if (stickyTimer) return
      stickyTimer = setTimeout(() => {
        stickyTimer = null
        writeFile(STICKY_FILE, JSON.stringify(stickyState, null, 2), 'utf8').catch(() => {})
      }, 300)
    }

    // 计划：让模型把待办排成时间轴
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/plan/timeline',
      handler: async (req, res) => {
        let payload = { ok: false, steps: [] }
        try {
          const memoFile = join(HERE, '.memo.json')
          let items = []
          try {
            const saved = JSON.parse(readFileSync(memoFile, 'utf8'))
            items = Array.isArray(saved?.items) ? saved.items : []
          } catch {
            items = []
          }
          const now = new Date()
          const pad = (n) => String(n).padStart(2, '0')
          const stamp = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate())
            + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes())
          const today = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()]
          if (!items.length) {
            payload = { ok: true, steps: [], note: '还没有计划' }
          } else {
            const planText = items.map((item) => {
              const due = item.due
                ? new Date(item.due)
                : null
              const dueText = due
                ? due.getFullYear() + '-' + pad(due.getMonth() + 1) + '-' + pad(due.getDate())
                  + ' ' + pad(due.getHours()) + ':' + pad(due.getMinutes())
                : '未定'
              return '- ' + item.text + '｜截止 ' + dueText
            }).join(String.fromCharCode(10))
            const reply = await askModel(
              [
                '你是一个务实的安排者，把待办排成一条从左到右推进的时间轴。',
                '只输出 JSON：{"steps":[{"when":"YYYY-MM-DD HH:mm","action":"做什么"}]}',
                '规则：',
                '- 按时间先后排序，第一条必须不早于现在；',
                '- 每一条都要是具体动作，不超过 18 个字，能直接照着做；',
                '- 有截止时间的排在截止前，留出余量；没有截止时间的按依赖关系插入；',
                '- 同一件事可以拆成两三条，但总数不超过 8 条；',
                '- 时间用 24 小时制，颗粒度到半小时。',
              ].join(String.fromCharCode(10)),
              '现在是 ' + stamp + '（' + today + '）。待办：' + String.fromCharCode(10) + planText,
              900
            )
            const parsed = parseJsonLoose(reply)
            const rows = Array.isArray(parsed?.steps) ? parsed.steps : []
            const steps = rows.map((row) => {
              const match = String(row?.when ?? '').match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/)
              if (!match) return null
              return {
                at: new Date(
                  Number(match[1]), Number(match[2]) - 1, Number(match[3]),
                  match[4] ? Number(match[4]) : 9, match[5] ? Number(match[5]) : 0
                ).getTime(),
                action: String(row?.action ?? '').slice(0, 40),
              }
            }).filter((row) => row && row.action)
            payload = { ok: true, steps }
          }
        } catch (error) {
          payload = { ok: false, steps: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 同步体检：读微信读书同步日志的最后一次结果
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/sync-health',
      handler: async (req, res) => {
        let payload = { ok: true, healthy: true, lastRun: 0, exitCode: 0, days: 0, note: '还没有同步记录' }
        try {
          const logFile = join(HERE, 'ingest', 'weread-sync.log')
          let text = ''
          if (existsSync(logFile)) {
            const stat = statSync(logFile).size
            const start = Math.max(0, stat - 8192)
            const buffer = readFileSync(logFile)
            text = buffer.subarray(start).toString('utf8')
          }
          const matches = [...text.matchAll(/\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\] end exit=(\d+)/g)]
          if (!matches.length) {
            payload = { ok: true, healthy: false, lastRun: 0, exitCode: null, days: 999, note: '没有找到完成记录' }
          } else {
            const last = matches[matches.length - 1]
            const at = new Date(
              Number(last[1]), Number(last[2]) - 1, Number(last[3]),
              Number(last[4]), Number(last[5]), Number(last[6])
            ).getTime()
            const exitCode = Number(last[7])
            const days = Math.floor((Date.now() - at) / 86400000)
            const healthy = exitCode === 0 && days < 2
            payload = {
              ok: true,
              healthy,
              lastRun: at,
              exitCode,
              days: Number.isFinite(days) ? days : 0,
              note: exitCode !== 0 ? '上次同步失败' : (days >= 2 ? '同步已经停了' : ''),
            }
          }
        } catch (error) {
          payload = { ok: false, healthy: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 计划：用模型解析一条备忘里的日期
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/plan/parse',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const raw = String(input.text ?? '').trim().slice(0, 300)
          if (!raw) throw new Error('内容为空')
          const now = new Date()
          const pad = (n) => String(n).padStart(2, '0')
          const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate())
          const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()]
          const reply = await askModel(
            [
              '你在解析一条中文备忘里的时间信息。只输出 JSON，不要解释。',
              '格式：{"text":"去掉时间词后的正文","due":"YYYY-MM-DD HH:mm 或空字符串"}',
              '规则：',
              '- 相对日期按给定的今天与星期换算：今天、明天、后天、周五、下周三 等；',
              '- 只写月日（如 12-15）且已过，则算明年；',
              '- 只给日期不给时间，默认 09:00；给了「下午三点」这类中文时间要转成 24 小时制；',
              '- 正文里与时间无关的字不要改，不要润色，不要加标点；',
              '- 完全没有时间信息时 due 输出空字符串。',
            ].join(String.fromCharCode(10)),
            ['今天是 ' + today + '（' + weekday + '）。', '备忘：' + raw].join(String.fromCharCode(10)),
            400
          )
          const parsed = parseJsonLoose(reply)
          const dueText = String(parsed?.due ?? '').trim()
          let due = 0
          const match = dueText.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/)
          if (match) {
            due = new Date(
              Number(match[1]), Number(match[2]) - 1, Number(match[3]),
              match[4] ? Number(match[4]) : 9, match[5] ? Number(match[5]) : 0
            ).getTime()
          }
          payload = {
            ok: true,
            text: String(parsed?.text ?? raw).trim() || raw,
            due,
          }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 短期记忆：纯文字备忘，7 天后自动删除
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/memo',
      handler: async (req, res) => {
        const memoFile = join(HERE, '.memo.json')
        const TTL = 7 * 24 * 60 * 60 * 1000
        const readAll = () => {
          try {
            const saved = JSON.parse(readFileSync(memoFile, 'utf8'))
            return Array.isArray(saved?.items) ? saved.items : []
          } catch {
            return []
          }
        }
        const writeAll = (items) => {
          try {
            writeFileSync(memoFile, JSON.stringify({ items }, null, 1), 'utf8')
          } catch {
            /* 写失败不阻断返回 */
          }
        }
        let payload = { ok: false, items: [] }
        try {
          if (req.method === 'GET') {
            const now = Date.now()
            const alive = readAll().filter((item) => now - Number(item.at ?? 0) < TTL)
            writeAll(alive)
            payload = { ok: true, items: alive.sort((a, b) => b.at - a.at), ttlDays: 7 }
          } else {
            let body = ''
            req.on('data', (chunk) => { body += chunk })
            await new Promise((resolve) => req.on('end', resolve))
            const input = JSON.parse(body || '{}')
            const now = Date.now()
            let items = readAll().filter((item) => now - Number(item.at ?? 0) < TTL)
            if (input.action === 'save') {
              const text = String(input.text ?? '').trim().slice(0, 500)
              if (!text) throw new Error('内容为空')
              const due = Number(input.due ?? 0) || 0
              items.push({ id: String(now) + '-' + Math.random().toString(36).slice(2, 7), text, at: now, due })
            } else if (input.action === 'update') {
              const text = String(input.text ?? '').trim().slice(0, 500)
              const due = Number(input.due ?? 0) || 0
              items = items.map((item) => (item.id === input.id ? { ...item, text, due } : item))
            } else if (input.action === 'delete') {
              items = items.filter((item) => item.id !== input.id)
            } else if (input.action === 'clear') {
              items = []
            }
            items = items.sort((a, b) => b.at - a.at)
            writeAll(items)
            payload = { ok: true, items, ttlDays: 7 }
          }
        } catch (error) {
          payload = { ok: false, items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/sticky',
      handler: (req, res) => {
        if (req.method === 'POST') {
          let body = ''
          req.on('data', (chunk) => { body += chunk })
          req.on('end', () => {
            let payload = { ok: false }
            try {
              const input = JSON.parse(body || '{}')
              const action = String(input.action ?? 'save')
              if (action === 'save') {
                const id = String(input.id ?? '').trim() || ('n' + Date.now())
                const note = stickyState.notes.find((row) => row.id === id)
                const next = {
                  id,
                  title: String(input.title ?? note?.title ?? '未命名便签').slice(0, 60),
                  body: String(input.body ?? note?.body ?? ''),
                  updated: Date.now(),
                }
                if (note) Object.assign(note, next)
                else stickyState.notes.unshift(next)
                saveStickySoon()
                payload = { ok: true, note: next }
              } else if (action === 'delete') {
                const id = String(input.id ?? '')
                stickyState.notes = stickyState.notes.filter((row) => row.id !== id)
                saveStickySoon()
                payload = { ok: true }
              } else if (action === 'create') {
                const note = { id: 'n' + Date.now(), title: '新便签', body: '', updated: Date.now() }
                stickyState.notes.unshift(note)
                saveStickySoon()
                payload = { ok: true, note }
              } else {
                throw new Error('未知操作')
              }
            } catch (error) {
              payload = { ok: false, error: String(error?.message ?? error) }
            }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(payload))
          })
          return
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, notes: stickyState.notes }))
      },
    })

    // 为一个片段找它的出处：最近的笔记 + 标题/作者
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/note-source',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false, title: '', author: '', source: '', rel: '' }
        try {
          const input = JSON.parse(body || '{}')
          const text = String(input.text ?? '').trim().slice(0, 600)
          if (!text) throw new Error('没有内容')
          if (!service.isReady()) {
            service.start().catch(() => {})
            const deadline = Date.now() + 12000
            while (!service.isReady() && Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 300))
            }
          }
          if (!service.isReady()) throw new Error('检索服务还在启动')
          const found = await service.search(text, 3, 0.2)
          const hit = (found?.hits ?? [])[0]
          if (!hit?.path) {
            payload = { ok: true, title: '', author: '', source: '', rel: '' }
          } else {
            const rawPath = String(hit.path).replace(/\\/g, '/')
            const index = rawPath.indexOf('brain/notes/')
            const rel = index >= 0 ? rawPath.slice(index + 'brain/notes/'.length) : rawPath
            const body2 = readFileSync(rawPath, 'utf8').slice(0, 2000)
            const pick = (key) => {
              const matched = body2.match(new RegExp('^' + key + ':\\s*(.+)$', 'm'))
              return matched ? matched[1].trim() : ''
            }
            payload = {
              ok: true,
              rel,
              title: pick('title') || String(hit.title ?? '').trim() || rel.replace(/\.md$/i, ''),
              author: pick('author') || pick('book') || pick('by') || '',
              source: pick('source') || pick('doc_type') || '',
            }
          }
        } catch (error) {
          payload = { ok: false, title: '', author: '', source: '', rel: '', error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 记忆场：把一句话变成方向向量（问题驱动的投影面）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/query-vec',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const text = String(input.text ?? '').trim().slice(0, 300)
          if (!text) throw new Error('问题为空')
          // 云端没有 /embed：用召回命中的向量加权平均，当作"问题向量"
          if (service.remote) {
            const found = await service.search(text, 5, 0.2)
            const hits = found?.hits ?? []
            if (!hits.length) throw new Error('这个问题没有召回任何笔记，换个说法试试')
            const vectors = await service.noteVectors()
            const byId = new Map()
            for (const row of vectors.items ?? []) {
              byId.set(String(row.path ?? '').replace(/^remote\//, ''), row.vec)
            }
            let dim = 0
            const acc = []
            let weightSum = 0
            for (const hit of hits) {
              const id = String(hit.rel ?? hit.path ?? '').replace(/^remote\//, '')
              const vec = byId.get(id)
              if (!Array.isArray(vec) || !vec.length) continue
              if (!dim) {
                dim = vec.length
                for (let i = 0; i < dim; i += 1) acc.push(0)
              }
              const weight = Math.max(0.01, Number(hit.score ?? 0.1))
              for (let i = 0; i < dim; i += 1) acc[i] += vec[i] * weight
              weightSum += weight
            }
            if (!dim || !weightSum) throw new Error('召回结果里没有可用向量')
            let norm = 0
            for (let i = 0; i < dim; i += 1) { acc[i] /= weightSum; norm += acc[i] * acc[i] }
            norm = Math.sqrt(norm) || 1
            const rounded = acc.map((value) => Math.round((value / norm) * 1000) / 1000)
            payload = { ok: true, vec: rounded, source: 'recall-proxy' }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(payload))
            return
          }
          if (!service.isReady()) {
            service.start().catch(() => {})
            const deadline = Date.now() + 30000
            while (!service.isReady() && Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 400))
            }
          }
          if (!service.isReady()) throw new Error('检索服务还在启动，稍后重试')
          const out = await service.embed(text)
          const vec = (out?.vec ?? []).map((value) => Math.round(value * 10000) / 10000)
          payload = { ok: true, vec }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 记忆场：全部记忆的向量做二维投影（带缓存，只补新笔记）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/memory-field',
      handler: async (_req, res) => {
        let payload = { ok: false, items: [] }
        try {
          const layoutFile = join(HERE, '.memory-field.json')
          let layout = { items: {}, basis: null }
          try {
            const saved = JSON.parse(readFileSync(layoutFile, 'utf8'))
            if (saved && typeof saved === 'object') layout = { items: saved.items ?? {}, basis: saved.basis ?? null }
          } catch {
            /* 首次：整体重算 */
          }
          if (!service.isReady()) {
            service.start().catch(() => {})
            const deadline = Date.now() + 30000
            while (!service.isReady() && Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 400))
            }
          }
          if (!service.isReady()) throw new Error('检索服务还在启动，稍后重试')
          const raw = await service.noteVectors()
          const rows = (raw?.items ?? []).filter((row) => Array.isArray(row.vec) && row.vec.length)
          if (!rows.length) {
            payload = { ok: true, items: [], note: '索引里还没有记忆' }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(payload))
            return
          }
          const items = rows.map((row) => {
            const rel = String(row.path).replace(/\\/g, '/')
            const idx = rel.indexOf('brain/notes/')
            const shortRel = idx >= 0 ? rel.slice(idx + 'brain/notes/'.length) : rel
            const name = String(row.title ?? '').trim()
              || shortRel.split('/').pop().replace(/\.md$/i, '')
            return { rel: shortRel, title: name, chunks: Number(row.chunks ?? 1), vec: row.vec }
          })
          const alive = new Set(items.map((item) => item.rel))
          for (const key of Object.keys(layout.items)) if (!alive.has(key)) delete layout.items[key]

          const project = (vec, basis) => {
            let a = 0
            let b = 0
            for (let d = 0; d < vec.length; d += 1) {
              const centered = vec[d] - (basis.mean[d] ?? 0)
              a += centered * basis.v1[d]
              b += centered * basis.v2[d]
            }
            return {
              x: Math.max(-1, Math.min(1, a / (basis.scaleX || 1))),
              y: Math.max(-1, Math.min(1, b / (basis.scaleY || 1))),
            }
          }

          if (!layout.basis) {
            const n = items.length
            if (n === 1) {
              items[0].x = 0
              items[0].y = 0
            } else {
              const dim = items[0].vec.length
              const mean = new Array(dim).fill(0)
              for (const item of items) for (let d = 0; d < dim; d += 1) mean[d] += item.vec[d] / n
              const centered = items.map((item) => item.vec.map((v, d) => v - mean[d]))
              const K = centered.map((a2) => centered.map((b2) => {
                let s = 0
                for (let d = 0; d < dim; d += 1) s += a2[d] * b2[d]
                return s
              }))
              const power = (matrix, seed) => {
                let v = seed.slice()
                for (let iter = 0; iter < 80; iter += 1) {
                  const next = matrix.map((row) => row.reduce((s, value, j) => s + value * v[j], 0))
                  const norm = Math.sqrt(next.reduce((s, value) => s + value * value, 0)) || 1
                  v = next.map((value) => value / norm)
                }
                let lambda = 0
                const mv = matrix.map((row) => row.reduce((s, value, j) => s + value * v[j], 0))
                for (let i = 0; i < v.length; i += 1) lambda += v[i] * mv[i]
                return { v, lambda: Math.max(lambda, 0) }
              }
              const first = power(K, new Array(n).fill(1))
              const deflated = K.map((row, i) => row.map((value, j) => value - first.lambda * first.v[i] * first.v[j]))
              const second = power(deflated, new Array(n).fill(1).map((_, i) => (i % 2 ? 1 : -1)))
              const axisFrom = (weights) => {
                const axis = new Array(dim).fill(0)
                for (let i = 0; i < n; i += 1) {
                  for (let d = 0; d < dim; d += 1) axis[d] += weights[i] * centered[i][d]
                }
                const norm = Math.sqrt(axis.reduce((s, value) => s + value * value, 0)) || 1
                return axis.map((value) => value / norm)
              }
              const v1 = axisFrom(first.v)
              const v2 = axisFrom(second.v)
              const xs = centered.map((c) => c.reduce((s, value, d) => s + value * v1[d], 0))
              const ys = centered.map((c) => c.reduce((s, value, d) => s + value * v2[d], 0))
              const scaleX = Math.max(...xs.map(Math.abs), 1e-9)
              const scaleY = Math.max(...ys.map(Math.abs), 1e-9)
              items.forEach((item, index) => {
                item.x = xs[index] / scaleX
                item.y = ys[index] / scaleY
              })
              layout.basis = { mean, v1, v2, scaleX, scaleY }
            }
            for (const item of items) layout.items[item.rel] = { x: item.x ?? 0, y: item.y ?? 0 }
          } else {
            for (const item of items) {
              if (layout.items[item.rel]) {
                item.x = layout.items[item.rel].x
                item.y = layout.items[item.rel].y
                continue
              }
              const pos = project(item.vec, layout.basis)
              item.x = pos.x
              item.y = pos.y
              layout.items[item.rel] = { x: pos.x, y: pos.y }
            }
          }
          // 保留向量（保留 3 位小数）与主轴，前端才能自己换投影面
          for (const item of items) {
            if (Array.isArray(item.vec)) item.vec = item.vec.map((value) => Math.round(value * 1000) / 1000)
          }
          try {
            writeFileSync(layoutFile, JSON.stringify(layout), 'utf8')
          } catch {
            /* 缓存失败不影响返回 */
          }
          payload = { ok: true, items }
        } catch (error) {
          payload = { ok: false, items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 划词解释：这条文本对应的概念被 RAG 命中过几次
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/explain/meta',
      handler: async (req, res) => {
        let payload = { ok: true, hits: null, rel: null }
        try {
          const url = new URL(req.url ?? '', 'http://localhost')
          const text = String(url.searchParams.get('text') ?? '').trim().replace(/\s+/g, '')
          if (!text) throw new Error('text is required')
          const dir = join(config.notesDir, 'explains')
          const files = existsSync(dir)
            ? (await readdir(dir)).filter((name) => name.toLowerCase().endsWith('.md'))
            : []
          for (const name of files) {
            const body = readFileSync(join(dir, name), 'utf8')
            const quote = String(body.match(/## 原句\s*\n+>\s*(.+)/)?.[1] ?? '').trim().replace(/\s+/g, '')
            if (!quote) continue
            if (quote === text || quote.includes(text) || text.includes(quote)) {
              const rel = 'explains/' + name
              payload = { ok: true, rel, hits: conceptHits[rel] ?? 0 }
              break
            }
          }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 划词解释：存进第二大脑（走和 brain_capture 同一张确认卡）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/explain/save',
      handler: async (req, res) => {
        const NL = String.fromCharCode(10)
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const text = String(input.text ?? '').trim().slice(0, 400)
          const around = String(input.around ?? '').trim().slice(0, 4000)
          const thread = Array.isArray(input.thread) ? input.thread.slice(-12) : []
          if (!text) throw new Error('没有可保存的内容')
          const shortTitle = text.replace(/\s+/g, ' ').slice(0, 24)
          const draft = ['## 原句', '', '> ' + text.replace(/\n/g, ' '), '', '## 解释', '']
          for (const row of thread) {
            draft.push((row.role === 'user' ? '**问：** ' : '**答：** ') + String(row.text ?? '').replace(/\n/g, ' '))
            draft.push('')
          }
          const answer = await requestConfirm({
            id: 'explain-save-confirm',
            header: '录入第二大脑',
            approve: '确认录入',
            cancel: '取消',
            details: ['目录：explains', '来源：划词解释'],
            fields: [
              { key: 'title', label: '标题', value: '划词解释 · ' + shortTitle, multiline: false },
              { key: 'tags', label: '标签（用、分隔）', value: '划词解释', multiline: false },
              { key: 'content', label: '正文', value: draft.join(NL), multiline: true },
            ],
          })
          if (!answer?.approved) {
            payload = { ok: false, cancelled: true }
          } else {
            const edited = answer.values ?? {}
            const finalTitle = String(edited.title ?? ('划词解释 · ' + shortTitle)).trim() || ('划词解释 · ' + shortTitle)
            const finalContent = String(edited.content ?? draft.join(NL)).trim() || draft.join(NL)
            const finalTags = String(edited.tags ?? '划词解释')
              .split(/[、,，\s]+/)
              .map((item) => item.trim())
              .filter(Boolean)
            beginActivity('正在写入第二大脑 · ' + finalTitle.slice(0, 16))
            const dir = join(config.notesDir, 'explains')
            if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
            const now = new Date()
            const pad = (n) => String(n).padStart(2, '0')
            const stampText = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate())
              + pad(now.getHours()) + pad(now.getMinutes())
            const file = join(dir, 'explain-' + slugify(finalTitle.replace(/^划词解释 · /, ''), 'explain') + '.md')
            const rows = [
              '---',
              'title: explain-' + finalTitle.replace(/^划词解释 · /, ''),
              'captured: ' + now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate())
                + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes()),
              'source: 划词解释',
              'tags: [' + finalTags.map((tag) => '"' + tag + '"').join(', ') + ']',
              '---',
              '',
              finalContent,
            ]
            writeFileSync(file, rows.join(NL) + NL, 'utf8')
            refreshIndexSoon()
            setTimeout(() => endActivity(), 1400)
            payload = { ok: true, rel: relative(config.notesDir, file).replace(/\\/g, '/'), title: finalTitle }
          }
        } catch (error) {
          endActivity()
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 划词解释的追问：独立小会话，不影响主对话
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/explain/follow',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const text = String(input.text ?? '').trim().slice(0, 400)
          const around = String(input.around ?? '').trim().slice(0, 4000)
          const question = String(input.question ?? '').trim().slice(0, 300)
          if (!question) throw new Error('问题为空')
          const history = Array.isArray(input.history) ? input.history.slice(-8) : []
          const thread = history.map((row) => (row.role === 'user' ? '他问：' : '你答：') + String(row.text ?? '').slice(0, 300)).join('\n')
          const reply = await askModel(
            [
              '你在帮用户弄懂他选中的一句话。他可能会连续追问，直到明白。',
              '要求：直接回答这个追问，不超过 150 字；口语化；如果他理解偏了就直接纠正；不要客套、不要复述问题。',
              '不要用「缺乏上下文时」这类空转说法；能引用对话里的原话就引用。',
            ].join('\n'),
            [
              '【选中的话】',
              toSafeQuotes(text),
              '',
              '【所在段落】',
              around || '（未提供）',
              '',
              '【此前的问答】',
              thread || '（这是第一个追问）',
              '',
              '【他现在问】',
              toSafeQuotes(question),
            ].join('\n'),
            1500
          )
          payload = { ok: true, text: fromSafeQuotes(String(reply ?? '').trim()) }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 读心师：一步一问（是/不是），信息够了给推断
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/mindread/step',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const result = await mindreadStep(input.sessionId, input.answer)
          payload = { ok: true, ...result }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 读心师：出猜测（旧接口保留，直接进入推断阶段）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/mindread/next',
      handler: async (_req, res) => {
        let payload = { ok: false }
        try {
          const result = await mindreadStep('', '')
          payload = result.stage === 'guess'
            ? { ok: true, item: result.item, stats: result.stats }
            : { ok: false, error: '还没问够问题' }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 读心师：记判定
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/mindread/verdict',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const id = String(input.id ?? '')
          const verdict = String(input.verdict ?? '')
          if (!id) throw new Error('缺少 id')
          if (!['like', 'unlike', 'unsure'].includes(verdict)) throw new Error('判定值不合法')
          const target = mindreadItems.find((row) => row.id === id)
          if (!target) throw new Error('这条猜测不存在')
          target.verdict = verdict
          target.note = String(input.note ?? '').slice(0, 200)
          target.latencyMs = Math.max(0, Number(input.latencyMs ?? 0))
          target.judgedAt = Date.now()
          try {
            const lines = mindreadItems.map((row) => JSON.stringify(row)).join('\n') + '\n'
            writeFileSync(MINDREAD_FILE, lines, 'utf8')
          } catch (error) {
            console.warn('[dsh-brain] mindread rewrite failed:', error?.message ?? error)
          }
          payload = { ok: true, stats: mindreadStats() }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 读心师：历史与统计
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/mindread/history',
      handler: (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 40)))
        const items = mindreadItems.slice(-limit).reverse()
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: true, items, stats: mindreadStats() }))
      },
    })

    // The page asks for this when its window has been hidden long enough.
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/sleep',
      handler: (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'POST only' }))
          return
        }
        const outcome = service.sleep()
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(outcome))
      },
    })

    // 启动回顾：只喂给第一个来问的页面，之后返回空，避免每次刷新都播一遍。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/review',
      handler: async (_req, res) => {
        if (!reviewPromise) reviewPromise = buildReview()
        let payload
        try {
          const built = await reviewPromise
          // 不再“取走即清”：同一个启动窗口内可以重复取，由前端按 markAt 决定只播一次。
          payload = { ...built, markAt: previousLaunchAt }
        } catch (error) {
          reviewPromise = null
          payload = { since: 0, total: 0, items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(payload))
      },
    })

    // 品牌 LOGO：会话页右下角的圆形徽标从这里取图。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/logo.svg',
      handler: (_req, res) => {
        try {
          const buf = readFileSync(join(HERE, 'assets', 'logo.svg'))
          res.writeHead(200, {
            'content-type': 'image/svg+xml',
            'cache-control': 'public, max-age=86400',
          })
          res.end(buf)
        } catch {
          res.writeHead(404, { 'content-type': 'text/plain' })
          res.end('no logo')
        }
      },
    })

    // 记忆树：点状态灯后，Client 用这棵「联想树」列出库里的东西。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/tree',
      handler: async (_req, res) => {
        let sources = []
        let total = 0
        let error = ''
        try {
        if (service.remote) {
          const data = await service.listRemoteNotes()
          const groups = new Map()
          for (const note of data.items) {
            if (isHiddenNote(config, { category: note.category, title: note.title })) continue
            const key = note.category || 'inbox'
            if (!groups.has(key)) groups.set(key, [])
            groups.get(key).push({
              title: note.title,
              rel: 'remote/' + note.id,
              at: note.updatedAt,
              mtime: note.updatedAt,
            })
          }
          const labelFor = (key) => TREE_SOURCES.find((row) => row.key === key)?.label || key
          const order = new Map(TREE_SOURCES.map((row, index) => [row.key, index]))
          sources = [...groups.entries()]
            .sort((a, b) => (order.get(a[0]) ?? 99) - (order.get(b[0]) ?? 99))
            .map(([key, notes]) => ({
              key,
              label: labelFor(key),
              count: notes.length,
              notes,
              items: notes,
            }))
          total = Number(data.total || data.items.length)
        } else {
          for (const source of TREE_SOURCES) {
            const dir = join(config.notesDir, source.key)
            const listed = existsSync(dir) ? await listNotes(dir, 30) : { count: 0, notes: [] }
            sources.push({ ...source, ...listed })
          }
          if (config.vault) {
            const vault = await listNotes(config.vault, 20)
            sources.push({ key: 'vault', label: 'Obsidian 历史库', ...vault })
          }
          total = sources.reduce((sum, item) => sum + item.count, 0)
        }
        } catch (err) {
          error = String(err?.message ?? err)
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({ total, sources, build: 'B178', error: error || undefined }))
      },
    })

  /* ------------------------------------------------ 联想场：一份全量目录 */

  safeRegister({
    kind: 'exact',
    path: '/dsh-brain/notes',
    handler: (_req, res) => {
      let payload = { notes: [] }
      try {
        const index = loadIndex()
        payload = {
          notes: index.notes.map((note) => ({
            path: note.path,
            rel: relToRoots(note.path),
            title: labelOf(note.path),
            memory: memoryStats(note.path),
          })),
        }
      } catch (error) {
        payload = { notes: [], error: String(error?.message ?? error) }
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      })
      res.end(JSON.stringify(payload))
    },
  })

    // 属性画像：把某篇笔记拖到另一个领域。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/domain/move',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const title = String(input.title ?? '').trim()
          const domain = String(input.domain ?? '').trim()
          if (!title || !domain) throw new Error('缺少参数')
          profileCache = null
          const overrides = loadOverrides()
          overrides[title] = domain
          saveOverrides()
          payload = { ok: true, title, domain, ...profileSummary() }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 语音输入：接收音频，转文字（本地 whisper）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/asr',
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const format = String(url.searchParams.get('format') ?? 'webm')
        let payload = { ok: false }
        try {
          const chunks = []
          req.on('data', (chunk) => chunks.push(chunk))
          await new Promise((resolve) => req.on('end', resolve))
          const buffer = Buffer.concat(chunks)
          if (!buffer.length) throw new Error('没有收到音频')
          const dir = join(HERE, '.asr')
          if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
          const file = join(dir, 'voice-' + Date.now() + '.' + format)
          writeFileSync(file, buffer)
          payload = await runAsr(file)
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 强化记忆：查有没有答了一半、还没结束的会话
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/tutor/active',
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const rel = String(url.searchParams.get('path') ?? '')
        let payload = { items: [] }
        try {
          const state = await memoryState(rel)
          const sessions = loadTutorSessions()
          const items = []
          for (const [key, session] of Object.entries(sessions)) {
            if (!key.startsWith(state.path + '|')) continue
            const topicId = key.slice(state.path.length + 1)
            const chapter = (state.chapters ?? []).find((row) => (row.topics ?? []).some((topic) => topic.id === topicId))
            if (!chapter) continue
            const topic = chapter.topics.find((row) => row.id === topicId)
            if (!topic || topic.score !== null) continue
            if ((session.transcript ?? []).length >= 3) continue
            items.push({
              topicId,
              chapterId: chapter.id,
              chapter: chapter.title,
              topic: topic.text,
              layer: session.layer ?? 1,
              question: session.question ?? '',
              critique: session.critique ?? '',
              turns: session.transcript ?? [],
              answered: (session.transcript ?? []).length,
            })
          }
          payload = { items }
        } catch (error) {
          payload = { items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 强化记忆：某篇笔记已完成的题目
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/memory/history',
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const rel = String(url.searchParams.get('path') ?? '')
        let payload = { items: [] }
        try {
          const state = await memoryState(rel)
          const store = loadMemory()[state.path] ?? {}
          const items = []
          for (const chapter of state.chapters ?? []) {
            for (const topic of chapter.topics ?? []) {
              const record = store[topic.id]
              if (!record || typeof record.score !== 'number') continue
              items.push({
                id: topic.id,
                chapter: chapter.title,
                topic: record.topic ?? topic.text,
                hasTurns: Array.isArray(record.turns) && record.turns.length > 0,
                score: record.score,
                at: record.at ?? 0,
                comment: record.comment ?? '',
                reference: record.reference ?? '',
                turns: record.turns ?? [],
              })
            }
          }
          // 选择题记录也列进来
          try {
            const quizStore = JSON.parse(readFileSync(join(HERE, '.quiz-scores.json'), 'utf8')) ?? {}
            const prefix = state.path + '|'
            for (const [key, value] of Object.entries(quizStore)) {
              if (!key.startsWith(prefix)) continue
              const pointId = key.slice(prefix.length)
              const topic = (state.points ?? []).find((row) => row.id === pointId)
              const chapter = topic?.chapter ?? ''
              const attempts = Array.isArray(value?.attempts) && value.attempts.length
                ? value.attempts
                : [{ at: value?.at ?? 0, correct: value?.correct ?? 0, total: value?.total ?? 0, detail: [] }]
              attempts.forEach((attempt, index) => {
                items.push({
                  id: 'quiz-' + pointId + '-' + (attempt.at ?? index),
                  mode: 'quiz',
                  chapter,
                  topic: String(topic?.text ?? pointId).slice(0, 120),
                  score: attempt.total ? Math.round((attempt.correct / attempt.total) * 100) : 0,
                  correct: attempt.correct ?? 0,
                  total: attempt.total ?? 0,
                  at: attempt.at ?? 0,
                  detail: Array.isArray(attempt.detail) ? attempt.detail : [],
                  hasTurns: false,
                  comment: '',
                  reference: '',
                  turns: [],
                })
              })
            }
          } catch {
            /* 没有选择题记录就跳过 */
          }
          items.sort((a, b) => (b.created || b.at) - (a.created || a.at))
          payload = { items, title: state.title }
        } catch (error) {
          payload = { items: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 属性画像：某个领域里具体有哪些笔记。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/domain',
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const name = String(url.searchParams.get('name') ?? '')
        let payload = { name, notes: [] }
        try {
          profileSummary()
          const index = loadIndex()
          const store = loadMemory()
          const paths = domainMembers.get(name) ?? []
          payload = {
            name,
            notes: paths
              .map((notePath) => {
                const note = index.byPath.get(notePath)
                const scores = Object.values(store[notePath] ?? {}).filter((row) => typeof row?.score === 'number')
                const rel = relToRoots(notePath).replace(/\\/g, '/')
                const origin = originTimes()[rel]
                const isWeread = rel.startsWith('weread/')
                const lastRead = isWeread ? lastReadOf(notePath) : ''
                let updated = origin ?? 0
                if (!updated) {
                  try {
                    updated = statSync(notePath).mtimeMs
                  } catch {
                    updated = 0
                  }
                }
                return {
                  title: note ? note.title : basename(notePath).replace(/\.md$/i, ''),
                  rel: relToRoots(notePath),
                  updated,
                  lastRead,
                  isWeread,
                  chunks: note?.chunks ?? 0,
                  mastered: scores.length,
                  score: scores.length ? Math.round(scores.reduce((a, r) => a + r.score, 0) / scores.length) : 0,
                }
              })
              .sort((a, b) => b.chunks - a.chunks),
          }
        } catch (error) {
          payload = { name, notes: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 人生指引：读当前那一句
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/mentor',
      handler: async (_req, res) => {
        const state = loadMentor()
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({
          guidance: state.guidance ?? '',
          issuedAt: state.issuedAt ?? 0,
          nextReviewAt: state.nextReviewAt ?? 0,
          reason: state.reason ?? '',
          version: state.version ?? 0,
          previousGuidance: state.previousGuidance ?? '',
        }))
      },
    })

    // 人生指引：立刻重新评估一次（用户主动要求时）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/mentor/refresh',
      handler: async (_req, res) => {
        let payload = { ok: false }
        try {
          const state = await generateMentor()
          payload = { ok: true, guidance: state.guidance, issuedAt: state.issuedAt, nextReviewAt: state.nextReviewAt, reason: state.reason }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 属性画像：领域覆盖度 + 掌握度。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/profile',
      handler: async (_req, res) => {
        let payload = { domains: [], totals: {} }
        try {
          payload = profileSummary()
        } catch (error) {
          payload = { domains: [], totals: {}, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 引用：本轮召回用到的笔记（给消息右上角的引用角标）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/citations',
      handler: (_req, res) => {
        let payload = { ok: true, batches: [] }
        try {
          payload = {
            ok: true,
            concepts: conceptBatch.items,
            conceptAt: Number(conceptBatch.at ?? 0),
            conceptName: String(conceptBatch.concept ?? ''),
            searches: searchHistory.map((batch) => ({
              at: Number(batch.at ?? 0),
              query: String(batch.query ?? ''),
              hits: (batch.hits ?? []).map((hit) => ({
                title: String(hit.title ?? ''),
                rel: String(hit.rel ?? ''),
                score: Number(hit.score ?? 0),
                at: Number(hit.at ?? 0),
                snippet: String(hit.snippet ?? ''),
              })),
            })),
            batches: recallHistory.map((batch) => ({
              at: Number(batch.at ?? 0),
              turn: Number(batch.hits?.[0]?.turn ?? 0),
              query: String(batch.query ?? ''),
              hits: (batch.hits ?? []).map((hit) => ({
                title: String(hit.title ?? '').split(' · ').pop().replace(/\.md$/i, ''),
                rel: String(hit.rel ?? ''),
                score: Number(hit.score ?? 0),
                at: Number(hit.at ?? 0),
                snippet: String(hit.snippet ?? ''),
              })),
            })),
          }
        } catch (error) {
          payload = { ok: false, batches: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 雷达：固定一个面，把每篇的向量按角度分到 8 个方向（每个方向 ±22.5°）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/radar',
      handler: async (_req, res) => {
        let payload = { ok: true, bins: [], total: 0, axis: '' }
        try {
          const LAYOUT_FILE = join(HERE, '.memory-field.json')
          let layout = null
          try {
            const saved = JSON.parse(readFileSync(LAYOUT_FILE, 'utf8'))
            if (saved?.basis) layout = saved.basis
          } catch {
            layout = null
          }
          if (!layout) throw new Error('还没有投影主轴')
          // 本地看索引文件时间。云端看向量表的 generatedAt，签名是 v3:时间:篇数。
          const RADAR_CACHE = join(HERE, '.radar-cache.json')
          let savedCache = null
          try {
            const saved = JSON.parse(readFileSync(RADAR_CACHE, 'utf8'))
            if (saved && Array.isArray(saved.bins)) savedCache = saved
          } catch {
            savedCache = null
          }
          let signature = 'no-index'
          let remoteVectors = null
          if (service.remote) {
            if (savedCache?.etag) service.primeVectorCache(savedCache.etag, savedCache.generatedAt)
            remoteVectors = await service.noteVectors()
            if (remoteVectors?.notModified && savedCache?.signature) {
              signature = savedCache.signature
            } else {
              const count = Array.isArray(remoteVectors?.items) ? remoteVectors.items.length : 0
              signature = ['v9', Number(remoteVectors?.generatedAt ?? 0), count, (config.hideFromField ?? []).join(',')].join(':')
            }
          } else {
            try {
              const vec = await stat(VEC_FILE)
              const meta = await stat(META_FILE)
              const basis = await stat(LAYOUT_FILE)
              signature = [vec.mtimeMs, vec.size, meta.size, basis.mtimeMs].join(':')
            } catch {
              signature = 'no-index'
            }
          }
          let cached = null
          if (signature !== 'no-index' && savedCache?.signature === signature) cached = savedCache

          let items = []
          let mean = []
          let v1 = []
          let v2 = []
          if (!cached) {
            const vectors = service.remote ? remoteVectors : await service.noteVectors()
            items = Array.isArray(vectors?.items) ? vectors.items : []
            if (!items.length) throw new Error('索引里还没有记忆')
            mean = layout.mean || []
            v1 = layout.v1 || []
            v2 = layout.v2 || []
          }

          const binOfRel = new Map()
          let bins = Array.from({ length: 8 }, (_, index) => ({ index, count: 0, titles: [], items: [], farthest: '', farDistance: -1 }))
          if (cached) {
            bins = cached.bins
            for (const row of cached.relBins ?? []) binOfRel.set(row[0], row[1])
          }
          // 先算原始投影（半径用），再用平衡后的坐标定角度与分箱
          const projected = []
          for (const item of (cached ? [] : items)) {
            const vec = item.vec || []
            let a = 0
            let b = 0
            for (let i = 0; i < vec.length; i += 1) {
              const centered = vec[i] - (mean[i] ?? 0)
              a += centered * (v1[i] ?? 0)
              b += centered * (v2[i] ?? 0)
            }
            projected.push({ item, a, b })
          }
          const polarTransfer = makeBalance(projected.map((row) => [row.a, row.b]))
          for (const row of projected) {
            const { item, a, b } = row
            const [ba, bb] = polarTransfer(a, b)
            const angle = Math.atan2(bb, ba)
            const index = binIndex(angle, 8)
            const bin = bins[index]
            bin.count += 1
            const rawPath = String(item.path ?? '')
            const rel = relToRoots(rawPath).replace(/\\/g, '/')
            binOfRel.set(rel, index)
            const title = String(item.title || '').trim() || basename(rawPath).replace(/\.md$/i, '')
            if (title && bin.titles.length < 4) bin.titles.push(title)
            if (title) bin.items.push({ title, rel, dist: Math.hypot(a, b), angle })
            const distance = Math.hypot(a, b)
            if (distance > bin.farDistance) {
              bin.farDistance = distance
              bin.farthest = title
            }
          }
          // 两种归一化：
          // ratio  = 相对本方向最远点（用于顶点语义）
          // gnorm  = 相对全体最远点（与记忆场的远近一致，脉冲用它）
          const globalFar = bins.reduce((max, bin) => Math.max(max, Number(bin.farDistance) || 0), 0) || 1
          for (const bin of bins) {
            const far = Number(bin.farDistance) > 0 ? Number(bin.farDistance) : 1
            for (const item of bin.items ?? []) {
              const dist = Number(item.dist ?? 0)
              item.ratio = Math.max(0.08, Math.min(1, dist / far))
              item.gnorm = Math.max(0.04, Math.min(1, dist / globalFar))
            }
          }

          // 被过滤掉的笔记（概念等）雷达不画，但脉冲仍需要它们的角度
          let hiddenAngles = []
          if (service.remote) {
            try {
              const all = await service.noteVectors({ includeHiddenFields: true })
              const mean = layout.mean || []
              const v1 = layout.v1 || []
              const v2 = layout.v2 || []
              for (const item of all.items ?? []) {
                const rel = String(item.path ?? '')
                if (binOfRel.has(rel)) continue
                const vec = item.vec || []
                let a = 0
                let b = 0
                for (let i = 0; i < vec.length; i += 1) {
                  const centered = vec[i] - (mean[i] ?? 0)
                  a += centered * (v1[i] ?? 0)
                  b += centered * (v2[i] ?? 0)
                }
                const [ha, hb] = polarTransfer(a, b)
                hiddenAngles.push([rel, Math.atan2(hb, ha), Math.hypot(a, b)])
              }
            } catch {
              hiddenAngles = []
            }
          }

          if (!cached) {
            try {
              writeFileSync(RADAR_CACHE, JSON.stringify({
                signature,
                savedAt: Date.now(),
                bins,
                total: items.length,
                relBins: [...binOfRel.entries()],
                generatedAt: service.remote ? Number(remoteVectors?.generatedAt ?? 0) : undefined,
                etag: service.remote ? service.vectorEtag() : undefined,
              }), 'utf8')
            } catch {
              /* 缓存写失败不影响返回 */
            }
          }

          // 近三天命中按"命中笔记所在方向"计分，供雷达画闪光点
          const relToBin = new Map()
          for (const [rel, binIndex] of binOfRel) relToBin.set(rel, binIndex)
          const threeDaysAgo = Date.now() - 3 * 24 * 60 * 60 * 1000
          const binRecent = new Array(bins.length).fill(0)
          // 最近一轮的命中：方向 → 次数（只用于这一轮闪几个点）
          let latestTurn = 0
          const turnCounts = new Map()
          for (const event of pulseEvents) {
            const eventTurn = Number(event.turn ?? 0)
            if (!eventTurn) continue
            const binIndex = relToBin.get(String(event.rel ?? '').replace(/\\/g, '/'))
            if (binIndex === undefined) continue
            if (eventTurn > latestTurn) {
              latestTurn = eventTurn
              turnCounts.clear()
            }
            if (eventTurn === latestTurn) {
              const prev = turnCounts.get(binIndex) ?? { bin: binIndex, count: 0, source: String(event.source ?? 'user') }
              prev.count += 1
              prev.source = String(event.source ?? 'user')
              turnCounts.set(binIndex, prev)
            }
          }
          const binLast = new Map()
          for (const event of pulseEvents) {
            if (Number(event.at ?? 0) < threeDaysAgo) continue
            const binIndex = relToBin.get(String(event.rel ?? '').replace(/\\/g, '/'))
            if (binIndex === undefined) continue
            binRecent[binIndex] += 1
            const prev = binLast.get(binIndex)
            if (!prev || Number(event.at) >= prev.at) binLast.set(binIndex, { at: Number(event.at), source: String(event.source ?? 'user') })
          }
          const max = Math.max(...bins.map((bin) => bin.count), 1)
          // 覆盖数 = 库内笔记总数。旧缓存没有 total 字段时，用分箱合计补齐并顺手修好缓存。
          const binSum = bins.reduce((sum, bin) => sum + (Number(bin.count) || 0), 0)
          const total = cached ? Number(cached.total ?? binSum) : items.length
          if (cached && cached.total === undefined) {
            try {
              writeFileSync(RADAR_CACHE, JSON.stringify({
                signature,
                savedAt: Date.now(),
                bins,
                total: binSum,
                relBins: [...binOfRel.entries()],
              }), 'utf8')
            } catch {
              /* 写失败不影响返回 */
            }
          }
          payload = {
            ok: true,
            total,
            axis: 'compass',
            cache: cached ? 'hit' : 'miss',
            turn: latestTurn,
            turnHits: [...turnCounts.values()],
            hiddenAngles,
            bins: bins.map((bin) => ({
              index: bin.index,
              label: bin.farthest,
              count: bin.count,
              ratio: Math.round((bin.count / max) * 100),
              titles: bin.titles,
              items: bin.items,
              recent: binRecent[bin.index] ?? 0,
              lastSource: binLast.get(bin.index)?.source ?? '',
            })),
          }
        } catch (error) {
          payload = { ok: false, bins: [], total: 0, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 强化记忆：费曼提问 / 追问三层 / 打分（面板内完成，不经过对话）。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/tutor',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const state = await memoryState(String(input.path ?? ''))
          const topicId = String(input.pointId ?? input.topicId ?? '')
          const topic = state.points.find((row) => row.id === topicId)
          if (!topic) throw new Error('找不到这条话题')

          const answer = String(input.answer ?? '').trim()
          const wantNext = Boolean(input.next)
          const wantRetry = Boolean(input.retry)
          const wantFinal = Boolean(input.final)
          const sentQuestion = String(input.question ?? '').trim()

          // 前端负责带上「已完成的问答链」，服务端不再依赖自存会话判断层数
          const carried = Array.isArray(input.turns)
            ? input.turns
              .filter((turn) => turn && String(turn.a ?? '').trim())
              .map((turn) => ({ q: String(turn.q ?? ''), a: String(turn.a ?? '') }))
            : []

          const sessions = loadTutorSessions()
          const key = state.path + '|' + topicId
          const session = sessions[key] ?? {}
          const done = carried.length ? carried : (session.transcript ?? [])
          const currentQuestion = sentQuestion || session.question || ''

          if (input.hint) {
            const level = Number(input.hintLevel ?? 1)
            const hint = (await askModel(
              fennelSystem,
              [
                '笔记：《' + state.title + '》',
                '这一条要讲清楚的内容：',
                topic.text.slice(0, 800),
                '',
                '他正在回答的问题：' + currentQuestion,
                '已经给过的提示：' + (input.hints ?? []).map((row, i) => (i + 1) + '.' + row).join(' / '),
                '',
                '请给第 ' + level + ' 条提示：只给方向，不给答案，最多 40 字，不要提问。',
              ].join('\n')
            )).trim().replace(/^提示\s*\d*\s*[:：]?\s*/, '')
            payload = { ok: true, hint: hint.slice(0, 60) }
          } else if (wantRetry) {
            const back = done.slice(0, Math.max(0, done.length - 1))
            const backQuestion = done[done.length - 1]?.q ?? currentQuestion
            sessions[key] = { transcript: back, question: backQuestion }
            saveTutorSessions(sessions)
            payload = { ok: true, question: backQuestion, layer: Math.min(3, back.length + 1), layers: 3, done: false, retried: true }
          } else if (wantNext) {
            const nextLayer = Math.min(3, done.length + 1)
            const question = cleanQuestion(await askModel(
              fennelSystem,
              [
                '笔记：《' + state.title + '》',
                '这一条要讲清楚的内容：',
                topic.text.slice(0, 1000),
                '',
                '目前为止的问答链（他刚才在这一串里逐层深入）：',
                ...done.map((turn, i) => '第' + (i + 1) + '层 问：' + turn.q + '\n答：' + turn.a),
                '',
                '请只问一个更深一层的问题：必须接着上面的回答往下追（边界条件、反例、和别的概念的关系、或者怎么用），不要另起炉灶，也不要重复问过的东西。',
                '问题里要带上被问的要素，让人不看原文也知道在问什么。不要点评、不要复述、不要给答案。',
              ].join('\n')
            ))
            sessions[key] = { transcript: done, question }
            saveTutorSessions(sessions)
            payload = { ok: true, question, layer: nextLayer, layers: 3, done: false }
          } else if (!answer && !wantFinal) {
            const question = cleanQuestion(await askModel(
              fennelSystem,
              [
                '笔记：《' + state.title + '》',
                '章节：' + (topic.title || '未命名章节'),
                '这一条要讲清楚的内容：',
                topic.text.slice(0, 1000),
                '',
                '只问一个问题。问题里必须带上必要的背景要素：正在讨论哪个概念、涉及哪些对象或那句话的关键词，让我不看原文也知道你在问什么。不要整段复述原文，不要铺垫，不要给答案，不要分点。',
              ].join('\n')
            ))
            sessions[key] = { transcript: [], question }
            saveTutorSessions(sessions)
            payload = { ok: true, question, layer: 1, layers: 3, done: false }
          } else if (wantFinal) {
            // 第三层点评之后，用户点「查看评分」
            const full = done
            if (full.length < 3) throw new Error('还没答满三层')
          const reply = await askModel(
              fennelSystem,
              [
                '笔记：《' + state.title + '》',
                '这一条要讲清楚的内容：',
                topic.text.slice(0, 1000),
                '',
                '三轮问答（逐层深入）：',
                ...full.map((turn, i) => '第' + (i + 1) + '层 问：' + turn.q + '\n答：' + turn.a),
                '',
                '请：1) 指出他讲漏、讲错、或只是背原文的地方（最多三条，每条一句话）；',
                '2) 用一句话说明怎样才算讲清楚；',
                '3) 最后单独一行，严格按格式输出：SCORE: 数字（0-100 的整数）。',
                '4) 在 SCORE 之后另起一行，用 KEY: 开头，写这个问题的「参考要点」：2-4 句话，把该讲清楚的关键点讲清楚。不要重复上面的批评。',
              ].join('\n')
            )
            const match = reply.match(/SCORE\s*[:：]\s*(\d{1,3})/i)
            const score = match ? Math.max(0, Math.min(100, Number(match[1]))) : null
            const withoutScore = reply.replace(/SCORE\s*[:：]\s*\d{1,3}/i, '').trim()
            const keySplit = withoutScore.split(/KEY\s*[:：]/i)
            const feedback = (keySplit[0] ?? '').trim()
            const reference = (keySplit[1] ?? '').trim()
            if (score !== null) {
              const store = loadMemory()
              const scores = (store[state.path] ??= {})
              scores[topicId] = {
                score,
                at: Date.now(),
                comment: feedback.slice(0, 900),
                reference: reference.slice(0, 900),
                topic: topic.text.slice(0, 900),
                turns: full,
              }
              saveMemory()
            }
            sessions[key] = { transcript: full, question: '' }
            saveTutorSessions(sessions)
            const refreshed = await memoryState(state.path)
            const next = (refreshed.points ?? []).find((row) => row.score === null) ?? null
            payload = {
              ok: true,
              done: true,
              reply: feedback,
              reference,
              score,
              layer: 3,
              next: next ? { id: next.id, chapter: next.title, text: next.text.slice(0, 200) } : null,
              ...refreshed,
            }
          } else {
            const full = [...done, { q: currentQuestion, a: answer }]
            const answeredLayer = Math.min(3, full.length)
            if (full.length <= 3) {
              const critique = (await askModel(
                fennelSystem,
                [
                  '笔记：《' + state.title + '》',
                  '这一条要讲清楚的内容：',
                  topic.text.slice(0, 1000),
                  '',
                  '目前为止的问答链：',
                  ...full.map((turn, i) => '第' + (i + 1) + '层 问：' + turn.q + '\n答：' + turn.a),
                  '',
                  '请只点评第 ' + answeredLayer + ' 层这一轮（不要点评前面的层），不要提问、不要给答案。',
                  '语气像教练，不是考官：',
                  '1) 先具体说一条他这一轮做对了、或比上一轮有进步的地方（要具体，不要空泛夸奖）；',
                  '2) 再说 1-2 条讲漏、讲偏或只是背原文的地方（每条一句话，指方向，不要否定人）；',
                  '3) 最后一句说这一层整体算不算讲清。',
                  '共 3-5 句，直接说。',
                ].join('\n')
              )).trim()
              sessions[key] = { transcript: full, question: '', critique }
              saveTutorSessions(sessions)
              payload = { ok: true, awaitingNext: true, critique, layer: answeredLayer, layers: 3, final: full.length >= 3, done: false }
            } else {
              const reply = await askModel(
                fennelSystem,
                [
                  '笔记：《' + state.title + '》',
                  '这一条要讲清楚的内容：',
                  topic.text.slice(0, 1000),
                  '',
                  '三轮问答（逐层深入）：',
                  ...full.map((turn, i) => '第' + (i + 1) + '层 问：' + turn.q + '\n答：' + turn.a),
                  '',
                  '请：0) 先用一句话指出他这三级里最扎实的一处（具体，不要空夸）；',
                  '1) 再指出他讲漏、讲错、或只是背原文的地方（最多三条，每条一句话）；',
                  '2) 用一句话说明怎样才算讲清楚；',
                  '3) 最后单独一行，严格按格式输出：SCORE: 数字（0-100 的整数）。',
                  '4) 在 SCORE 之后另起一行，用 KEY: 开头，写这个问题的「参考要点」：2-4 句话，把该讲清楚的关键点讲清楚。不要重复上面的批评。',
                ].join('\n')
              )
              const match = reply.match(/SCORE\s*[:：]\s*(\d{1,3})/i)
              const score = match ? Math.max(0, Math.min(100, Number(match[1]))) : null
              const withoutScore = reply.replace(/SCORE\s*[:：]\s*\d{1,3}/i, '').trim()
              const keySplit = withoutScore.split(/KEY\s*[:：]/i)
              const feedback = (keySplit[0] ?? '').trim()
              const reference = (keySplit[1] ?? '').trim()
              if (score !== null) {
                const store = loadMemory()
                const scores = (store[state.path] ??= {})
                scores[topicId] = {
                  score,
                  at: Date.now(),
                  comment: feedback.slice(0, 900),
                  reference: reference.slice(0, 900),
                  topic: topic.text.slice(0, 900),
                  turns: full,
                }
                saveMemory()
                memoryStore = null
              }
              sessions[key] = { transcript: full, question: '' }
              saveTutorSessions(sessions)
              const refreshed = await memoryState(state.path)
              const next = (refreshed.points ?? []).find((row) => row.score === null) ?? null
              payload = {
                ok: true,
                done: true,
                reply: feedback,
                reference,
                score,
                layer: 3,
                next: next ? { id: next.id, chapter: next.title, text: next.text.slice(0, 200) } : null,
                ...refreshed,
              }
            }
          }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 想法库：列出 captures 下的想法 + 分类
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/ideas',
      handler: async (_req, res) => {
        let payload = { items: [], categories: [] }
        try {
          const dir = join(config.notesDir, 'ideas')
          const items = []
          if (existsSync(dir)) {
            for (const name of await readdir(dir)) {
              if (!name.toLowerCase().endsWith('.md')) continue
              const full = join(dir, name)
              try {
                const text = readFileSync(full, 'utf8')
                // 只看自己写的想法：DSH 录入的记忆（doc_type: capture / 对话来源）不算
                if (/^doc_type:\s*capture/m.test(text)) continue
                if (/^source:\s*与 DSH 的对话/m.test(text)) continue
                if (/^source:\s*划词解释/m.test(text)) continue
                const title = (text.match(/^title:\s*(.+)$/m)?.[1] ?? name.replace(/\.md$/i, '')).trim()
                const captured = (text.match(/^captured:\s*(.+)$/m)?.[1] ?? '').trim()
                const createdMs = (() => {
                  const m = captured.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/)
                  if (m) return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00`).getTime()
                  const f = name.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})/)
                  if (f) return new Date(`${f[1]}-${f[2]}-${f[3]}T${f[4]}:${f[5]}:00`).getTime()
                  return 0
                })()
                const category = (text.match(/^category:\s*(.+)$/m)?.[1] ?? '未分类').trim()
                const annotated = (text.match(/^annotated:\s*(.+)$/m)?.[1] ?? '').trim()
                const body = text.replace(/^---[\s\S]*?---\s*/, '').replace(/^#\s.*$/m, '').trim()
                items.push({
                  file: relative(config.notesDir, full).replace(/\\/g, '/'),
                  title,
                  captured,
                  category,
                  annotated,
                  excerpt: body.slice(0, 120),
                  at: (await stat(full)).mtimeMs,
                  created: createdMs,
                })
              } catch {
                /* 跳过损坏文件 */
              }
            }
          }
          items.sort((a, b) => (b.created || b.at) - (a.created || a.at))
          const counts = new Map()
          for (const item of items) counts.set(item.category, (counts.get(item.category) ?? 0) + 1)
          payload = {
            items,
            categories: [...counts.entries()].map(([name, count]) => ({ name, count })),
          }
        } catch (error) {
          payload = { items: [], categories: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 想法库：标记已批注
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/ideas/mark',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const rel = String(input.file ?? '').replace(/\\/g, '/')
          if (!rel.startsWith('ideas/')) throw new Error('只能标记想法目录里的文件')
          const full = join(config.notesDir, rel)
          if (!existsSync(full)) throw new Error('文件不存在')
          const text = readFileSync(full, 'utf8')
          const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ')
          const line = 'annotated: ' + stamp
          let next
          if (/^annotated:.*$/m.test(text)) {
            next = text.replace(/^annotated:.*$/m, line)
          } else if (/^---\r?\n/.test(text)) {
            next = text.replace(/^---\r?\n/, '---\n' + line + '\n')
          } else {
            next = '---\n' + line + '\n---\n\n' + text
          }
          writeFileSync(full, next, 'utf8')
          payload = { ok: true, annotated: stamp }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 想法库：修改已保存的一条
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/ideas/update',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const rel = String(input.file ?? '').replace(/\\/g, '/')
          if (!rel.startsWith('ideas/')) throw new Error('只能改想法目录里的文件')
          const full = join(config.notesDir, rel)
          if (!existsSync(full)) throw new Error('文件不存在')
          const old = readFileSync(full, 'utf8')
          const captured = (old.match(/^captured:\s*(.+)$/m)?.[1] ?? '').trim()
          const category = (old.match(/^category:\s*(.+)$/m)?.[1] ?? '其他').trim()
          const rawText = String(input.text ?? '').replace(/\s+$/, '')
          if (!rawText.trim()) throw new Error('内容为空')
          const text = stripLeadingHeadings(rawText)
          const title = String(input.title ?? '').trim().slice(0, 40)
            || text.split(/\r?\n/)[0].replace(/#/g, '').trim().slice(0, 30)
            || '想法'
          const note = [
            '---',
            'title: ' + title,
            'captured: ' + captured,
            'category: ' + category,
            'updated: ' + new Date().toISOString().slice(0, 16).replace('T', ' '),
            'source: 状态灯右键',
            '---',
            '',
            text,
            '',
          ].join('\n')
          writeFileSync(full, note, 'utf8')
          payload = { ok: true, title }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 想法库：删除一条（移到 .trash，可恢复）
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/ideas/delete',
      handler: async (req, res) => {
        // 删除一律经 brain_forget（逐条确认窗口），这里不再直接删
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify({ ok: false, error: '删除必须经 brain_forget 逐条确认' }))
      },
    })

    // 写想法时的写作教练：检索 + 点评 + 可替换的优化建议
    // 把正文切成句子：模型只能按编号改整句，避免"只改半句"的错位
    const splitSentences = (value) => {
      const text = String(value ?? '')
      const rows = []
      let buffer = ''
      for (let i = 0; i < text.length; i += 1) {
        buffer += text[i]
        if (/[。！？；\n]/.test(text[i])) {
          const piece = buffer.trim()
          if (piece) rows.push({ index: rows.length + 1, text: piece })
          buffer = ''
        }
      }
      const tail = buffer.trim()
      if (tail) rows.push({ index: rows.length + 1, text: tail })
      return rows
    }

    // 模型给的改写常把引文前后的字又抄了一遍，替换后就会重复；按实际上下文裁掉重叠部分
    const trimOverlap = (before, after, replacement) => {
      let out = String(replacement ?? '')
      if (!out) return out
      const head = String(before ?? '')
      const tail = String(after ?? '')
      let best = 0
      for (let len = Math.min(head.length, out.length, 30); len >= 4; len -= 1) {
        if (head.slice(head.length - len) === out.slice(0, len)) {
          best = len
          break
        }
      }
      if (best) out = out.slice(best)
      let back = 0
      for (let len = Math.min(tail.length, out.length, 30); len >= 4; len -= 1) {
        if (tail.slice(0, len) === out.slice(out.length - len)) {
          back = len
          break
        }
      }
      if (back) out = out.slice(0, out.length - back)
      return out.trim()
    }

    // 弯引号会让模型返回空内容；发给模型前换成直角引号，解析后再换回来
    const QUOTE_FORWARD = { '\u201c': '\u300c', '\u201d': '\u300d', '\u2018': '\u300e', '\u2019': '\u300f' }
    const QUOTE_BACK = { '\u300c': '\u201c', '\u300d': '\u201d', '\u300e': '\u2018', '\u300f': '\u2019' }
    const toSafeQuotes = (value) => String(value ?? '').replace(/[\u201c\u201d\u2018\u2019]/g, (ch) => QUOTE_FORWARD[ch] ?? ch)
    const fromSafeQuotes = (value) => String(value ?? '').replace(/[\u300c\u300d\u300e\u300f]/g, (ch) => QUOTE_BACK[ch] ?? ch)

    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/coach',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const full = String(input.full ?? input.text ?? '').trim()
          const selection = String(input.selection ?? '').trim()
          const annotateMode = String(input.mode ?? '') === 'annotate'
          if (!full || full.length < 6) throw new Error('内容太短')
          const query = full.slice(-300)
          let hits = []
          try {
            const found = await service.search(query, 4, 0.5)
            hits = (found.hits ?? []).map((hit) => ({
              title: hit.title ?? '',
              text: cleanPointText(hit.text ?? '').replace(/\s+/g, ' ').slice(0, 160),
            }))
          } catch {
            hits = []
          }

          if (annotateMode) {
            const sentences = splitSentences(full.slice(-2000))
            if (!sentences.length) {
              payload = { ok: true, items: [] }
              res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify(payload))
              return
            }
            const numbered = sentences.map((row) => row.index + '. ' + toSafeQuotes(row.text)).join('\n')
            const annotateReply = await askModel(
              [
                '你是一位学识渊博的写作指导老师。下面是一篇草稿，已按句子编号。',
                '请只挑出真正值得修改的句子，给每条批注。',
                '只回复 JSON：',
                '{"items": [{"i": 句子编号（整数）, "note": "这句为什么值得改，一句话", "rewrite": "改写后的这一整句"}]}',
                '硬性要求：',
                '- rewrite 必须是对编号 i 那一句的「完整替换」：只改这一句的内容，不要包含上一句或下一句的任何字；',
                '- 不要复述编号、不要加引号包裹、不要跨句合并；',
                '- 条数不设上限，但只批真的影响表达的句子（指代不清、堆叠、空泛、逻辑跳跃、与本段无关），不值得改的一句都不要凑；',
                '- note 要具体，不空夸；不要感叹号；',
                '- rewrite 保持作者原意与语气，长度与这一句相当。',
              ].join('\n'),
              '【整篇草稿（按句编号）】\n' + numbered,
              8000
            )
            let parsed = null
            try {
              const matched = annotateReply.match(/\{[\s\S]*\}/)
              parsed = JSON.parse(matched ? matched[0] : annotateReply)
            } catch {
              parsed = null
            }
            const rawItems = Array.isArray(parsed?.items) ? parsed.items : []
            const items = rawItems
              .map((row) => {
                const index = Number(row?.i ?? row?.index ?? 0)
                const sentence = sentences.find((s) => s.index === index)
                if (!sentence) return null
                const rewrite = fromSafeQuotes(String(row?.rewrite ?? row?.with ?? '').trim())
                if (!rewrite || rewrite === sentence.text) return null
                return {
                  quote: sentence.text,
                  note: fromSafeQuotes(String(row?.note ?? '').trim()),
                  with: rewrite,
                }
              })
              .filter(Boolean)
              .slice(0, 60)
            payload = items.length ? { ok: true, items } : { ok: true, items, raw: String(annotateReply ?? '').slice(0, 1200) }
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify(payload))
            return
          }

          const reply = await askModel(
            [
              '你是一位学识渊博的写作指导老师，中文写作功底深厚，也懂心理学、商业与人文。',
              '你会收到：用户整篇草稿、他选中要改写的那一段、以及从他的第二大脑里检索到的相关内容。',
              '请只回复 JSON，不要任何多余文字：',
              '{"praise": "整篇写得好的地方，1-2 句，具体",',
              ' "critique": "整篇的不足或可改进处，1-2 句，指方向不否定人",',
              ' "suggestion": {"with": "把「选中片段」改写后的版本"},',
              ' "next": ["基于检索到的内容，下一步可以怎么写/往哪个方向展开，2-3 条，每条一句话"]}',
              '要求：',
              '- praise / critique / next 必须基于整篇草稿判断，不要只看选中片段；',
              '- 有选中片段时：suggestion.with 只改写这一段，必须保留它在全文里的语境与指代；',
              '- 没有选中片段时：suggestion.with 返回 ""，不要硬编一段改写；',
              annotateMode
                ? '- 这次是「批注整篇」：请从全文里挑最强的一处可改进点，给出 suggestion.replace（必须是全文里逐字存在的一句，6-40 字）与 suggestion.with（改写版，保留原意、更准确有力）。'
                : '',
              annotateMode ? '- 同时 notes 里给 1-3 条批注（每条一句话，指出可改进处）。' : '',
              '- with 要像人写的，不要生硬书面腔；长度与选中片段相当；',
              '- next 要有想象力，但必须与检索到的材料真实相关；',
              '- 不用感叹号，不空泛夸奖，总字数不超过 260 字。',
            ].join('\n'),
            [
              '【整篇草稿】',
              toSafeQuotes(full.slice(-2000)),
              '',
              '【选中要改写的片段】',
              selection || '（用户没有选中任何文字：这时不要给改写建议，suggestion.with 返回空字符串）',
              '',
              '【检索到的相关材料】',
              ...(hits.length ? hits.map((hit, i) => (i + 1) + '. 《' + hit.title + '》' + hit.text) : ['（没有检索到相关材料，就只根据草稿点评）']),
            ].join('\n'),
            3000
          )

          let parsed = null
          try {
            const match = reply.match(/\{[\s\S]*\}/)
            parsed = JSON.parse(match ? match[0] : reply)
          } catch {
            parsed = null
          }
          if (!parsed) throw new Error('模型没有按格式返回')
          payload = {
            ok: true,
            notes: Array.isArray(parsed.notes) ? parsed.notes.map((row) => String(row)).slice(0, 3) : [],
            praise: fromSafeQuotes(String(parsed.praise ?? '').trim()),
            critique: fromSafeQuotes(String(parsed.critique ?? '').trim()),
            suggestion: {
              replace: String(parsed.suggestion?.replace ?? '').trim(),
              with: fromSafeQuotes(String(parsed.suggestion?.with ?? '').trim()),
            },
            next: Array.isArray(parsed.next) ? parsed.next.map((row) => String(row)).slice(0, 3) : [],
            hits,
          }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 写想法时的联想：短、准，只给片段不给整本书
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/think',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { hits: [] }
        try {
          const input = JSON.parse(body || '{}')
          const text = String(input.text ?? '').trim()
          if (text.length < 6) {
            payload = { hits: [] }
          } else {
            const { hits } = await service.search(text, Number(input.k ?? 4), Number(input.minScore ?? 0.52))
            payload = {
              hits: (hits ?? []).map((hit) => ({
                title: hit.title ?? '',
                rel: hit.rel ?? '',
                text: cleanPointText(hit.text ?? '').replace(/\s+/g, ' ').slice(0, 110),
                score: Number(hit.score ?? 0),
              })),
            }
          }
        } catch (error) {
          payload = { hits: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 去掉正文开头重复的「# 标题」行
    const stripLeadingHeadings = (value) => {
      const lines = String(value ?? '').replace(/\r\n/g, '\n').split('\n')
      let changed = true
      while (changed) {
        changed = false
        while (lines.length && !lines[0].trim()) lines.shift()
        if (lines.length && /^#{1,6}\s/.test(lines[0].trim())) {
          lines.shift()
          changed = true
        }
      }
      return lines.join('\n').replace(/\s+$/, '')
    }

    // 在正文里定位模型引用的句子（容忍空白/换行差异）
    const locateQuote = (haystack, quote) => {
      const rawQuote = String(quote ?? '').trim()
      if (!rawQuote) return null
      const at = haystack.indexOf(rawQuote)
      if (at > -1) return { at, len: rawQuote.length }
      const squeezed = rawQuote.replace(/\s+/g, ' ')
      const at2 = haystack.indexOf(squeezed)
      if (at2 > -1) return { at: at2, len: squeezed.length }
      const stripped = rawQuote.replace(/\s+/g, '')
      if (!stripped) return null
      let count = 0
      let startIdx = -1
      let endIdx = -1
      for (let i = 0; i < haystack.length; i += 1) {
        if (/\s/.test(haystack[i])) continue
        if (count === 0) startIdx = i
        if (count === stripped.length - 1) {
          endIdx = i + 1
          break
        }
        count += 1
      }
      if (startIdx > -1 && endIdx > startIdx && haystack.slice(startIdx, endIdx).replace(/\s+/g, '') === stripped) {
        return { at: startIdx, len: endIdx - startIdx }
      }
      return null
    }

    // 写想法：从状态灯右键菜单直接落一条笔记
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/idea',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const rawText = String(input.text ?? '').replace(/\s+$/, '')
          if (!rawText.trim()) throw new Error('内容为空')
          const text = stripLeadingHeadings(rawText)
          const now = new Date()
          const pad = (n) => String(n).padStart(2, '0')
          const stamp = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate())
            + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes())
          const fileStamp = now.getFullYear() + pad(now.getMonth() + 1) + pad(now.getDate())
            + '-' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds())
          const dir = join(config.notesDir, 'ideas')
          if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
          const pickCategory = (value) => {
            const rules = [
              ['工作', /会议|项目|融资|客户|产品|上线|同事|老板|需求|发布|招聘/],
              ['学习', /读|书|学习|课程|笔记|研究|论文|概念|原理|复习/],
              ['情绪', /焦虑|难受|开心|失落|愤怒|委屈|兴奋|累|疲惫|情绪/],
              ['生活', /睡|吃|运动|家人|朋友|旅行|天气|身体|医院/],
              ['想法', /也许|或许|如果|可以|想法|点子|设想|灵感|方案/],
            ]
            for (const [name, pattern] of rules) {
              if (pattern.test(value)) return name
            }
            return '其他'
          }
          const category = pickCategory(text)
          const givenTitle = String(input.title ?? '').trim().slice(0, 40)
          const firstLine = givenTitle
            || text.split(/\r?\n/)[0].replace(/[#\[\]]/g, '').trim().slice(0, 30)
            || '想法'
          const baseName = 'idea-' + firstLine.replace(/[\\/:*?"<>|]/g, '').trim()
          let file = join(dir, baseName + '.md')
          for (let n = 2; existsSync(file); n += 1) file = join(dir, baseName + '-' + n + '.md')
          const content = [
            '---',
            'title: ' + firstLine,
            'captured: ' + stamp,
            'category: ' + category,
            'source: 状态灯右键',
            '---',
            '',
            text,
            '',
          ].join('\n')
          writeFileSync(file, content, 'utf8')
          // 顺手在后台更新索引（不阻塞返回）
          try {
            const updater = join(config.ragDir, 'update_index.py')
            if (existsSync(updater)) {
              const child = spawn(config.python ?? 'python', [updater], { cwd: config.ragDir, detached: true, stdio: 'ignore' })
              child.unref()
            }
          } catch {
            /* 索引更新失败不影响录入 */
          }
          payload = { ok: true, rel: relative(config.notesDir, file).replace(/\\/g, '/'), title: firstLine, category }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 强化记忆：要点 + 进度 + 分数。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/memory',
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const wanted = String(url.searchParams.get('path') ?? '')
        let payload = { points: [], done: 0, total: 0, percent: 0, average: 0 }
        try {
          payload = await memoryState(wanted)
        } catch (error) {
          payload = { ...payload, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 强化记忆：写入某条要点的分数。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/memory/score',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const target = absolute(String(input.path ?? ''))
          if (!insideRoots(target)) throw new Error('path escapes the library')
          const pointId = String(input.pointId ?? '')
          const score = Math.max(0, Math.min(100, Math.round(Number(input.score))))
          if (!pointId || Number.isNaN(score)) throw new Error('bad input')
          const store = loadMemory()
          const scores = (store[target] ??= {})
          scores[pointId] = { score, at: Date.now(), comment: String(input.comment ?? '').slice(0, 400) }
          saveMemory()
          payload = { ok: true, ...(await memoryState(target)) }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 选择题强化：按章节要点生成选择题
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/quiz',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const target = absolute(String(input.path ?? ''))
          if (!insideRoots(target)) throw new Error('path escapes the library')
          const pointId = String(input.pointId ?? '')
          const state = await memoryState(target)
          const topic = (state.chunkTopics ?? []).find((row) => row.id === pointId)
            || (state.points ?? []).find((row) => row.id === pointId)
          const text = String(topic?.text ?? '').trim()
          if (!text) throw new Error('这个要点还没有内容')
          const reply = await askModel(
            [
              '你是一位善于出题的老师。请基于给定的要点，出 4 道单选题，用来检验学习者是否真的理解。',
              '只回复 JSON：',
              '{"questions": [{"q": "题干", "options": ["选项1", "选项2", "选项3", "选项4"], "answer": 0, "why": "为什么选它，一句话"}]}',
              '要求：',
              '- 每题 4 个选项，只有 1 个最正确；干扰项要似是而非，不要明显错；',
              '- 正确答案在 0-3 之间大致均匀分布，不要总放第一个；',
              '- 题干问的是理解与判断，不要原文填空式；',
              '- why 讲清关键区别，不超过 60 字；',
              '- 不要感叹号，不要多余文字。',
            ].join('\n'),
            '【要点】\n' + toSafeQuotes(text.slice(0, 1500)),
            4000
          )
          let parsed = null
          try {
            const matched = reply.match(/\{[\s\S]*\}/)
            parsed = JSON.parse(matched ? matched[0] : reply)
          } catch {
            parsed = null
          }
          const questions = (Array.isArray(parsed?.questions) ? parsed.questions : [])
            .map((row) => ({
              q: fromSafeQuotes(String(row?.q ?? '').trim()),
              options: (Array.isArray(row?.options) ? row.options : []).map((opt) => fromSafeQuotes(String(opt ?? '').trim())).filter(Boolean).slice(0, 4),
              answer: Math.max(0, Math.min(3, Number(row?.answer ?? 0))),
              why: fromSafeQuotes(String(row?.why ?? '').trim()),
            }))
            .filter((row) => row.q && row.options.length === 4)
            .slice(0, 6)
          payload = questions.length ? { ok: true, questions } : { ok: false, error: '模型没有给出有效题目' }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 选择题成绩：单独存一份，不挤占问答分的口径
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/quiz/submit',
      handler: async (req, res) => {
        let body = ''
        req.on('data', (chunk) => { body += chunk })
        await new Promise((resolve) => req.on('end', resolve))
        let payload = { ok: false }
        try {
          const input = JSON.parse(body || '{}')
          const target = absolute(String(input.path ?? ''))
          if (!insideRoots(target)) throw new Error('path escapes the library')
          const pointId = String(input.pointId ?? '')
          const total = Math.max(1, Math.min(20, Number(input.total ?? 0)))
          const correct = Math.max(0, Math.min(total, Number(input.correct ?? 0)))
          if (!pointId) throw new Error('缺少要点')
          const QUizFile = join(HERE, '.quiz-scores.json')
          let store = {}
          try {
            store = JSON.parse(readFileSync(QUizFile, 'utf8')) ?? {}
          } catch {
            store = {}
          }
          const key = target + '|' + pointId
          const prev = store[key]
          const detail = Array.isArray(input.detail)
            ? input.detail.slice(0, 10).map((row) => ({
              q: String(row?.q ?? '').slice(0, 120),
              correct: String(row?.correct ?? '').slice(0, 120),
              picked: String(row?.picked ?? '').slice(0, 120),
            }))
            : []
          const attempts = Array.isArray(prev?.attempts) ? prev.attempts.slice(0, 9) : []
          attempts.unshift({ at: Date.now(), correct, total, detail })
          store[key] = {
            attempts,
            score: Math.round((correct / total) * 100),
            correct,
            total,
            at: Date.now(),
            best: Math.max(prev?.best ?? 0, correct),
            bestTotal: Math.max(prev?.bestTotal ?? 0, total),
          }
          writeFileSync(QUizFile, JSON.stringify(store, null, 2), 'utf8')
          payload = { ok: true, ...store[key] }
        } catch (error) {
          payload = { ok: false, error: String(error?.message ?? error) }
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      },
    })

    // 联想场：某条记忆的语义近邻。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/neighbors',
      handler: (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const wanted = String(url.searchParams.get('path') ?? '')
        const k = Math.min(20, Math.max(1, Number(url.searchParams.get('k') ?? 8)))
        let payload = { center: null, neighbors: [] }
        try {
          const target = absolute(wanted)
          payload = neighborsOf(target, k)
        } catch (error) {
          payload = { center: null, neighbors: [], error: String(error?.message ?? error) }
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(payload))
      },
    })

    // 联想场：一条记忆的正文。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/note',
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const wanted = String(url.searchParams.get('path') ?? '')
        let payload = { path: null, title: '', text: '', updated: 0 }
        if (wanted.startsWith('remote/')) {
          try {
            const row = await service.remoteNote(wanted.slice('remote/'.length))
            const note = row?.note ?? row
            payload = {
              path: wanted,
              title: String(note?.title ?? ''),
              text: String(note?.body ?? note?.text ?? ''),
              updated: Number(note?.updated_at ?? note?.updated ?? 0),
            }
          } catch (error) {
            payload = { path: wanted, title: '', text: '', updated: 0, error: String(error?.message ?? error) }
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end(JSON.stringify(payload))
          return
        }
        try {
          const target = absolute(wanted)
          if (!insideRoots(target)) throw new Error('path escapes the library')
          const raw = await readFile(target, 'utf8')
          const wantBody = String(url.searchParams.get('body') ?? '') === '1'
          let text = raw
          if (wantBody) {
            const rows = raw.split(/\r?\n/)
            if (rows[0]?.trim() === '---') {
              const closeAt = rows.findIndex((line, index) => index > 0 && line.trim() === '---')
              text = closeAt > -1 ? rows.slice(closeAt + 1).join('\n') : raw
            }
          }
          const info = await stat(target)
          payload = {
            path: target,
            rel: relToRoots(target),
            title: noteTitle(target),
            text,
            updated: info.mtimeMs,
          }
        } catch (error) {
          payload = { path: null, title: '', text: '', updated: 0, error: String(error?.message ?? error) }
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(payload))
      },
    })

    // 联想场：把一句话变成一个中心。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/find',
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const query = String(url.searchParams.get('q') ?? '').trim()
        let payload = { query, hits: [] }
        if (query) {
          try {
            const found = await service.search(query, 5, 0, undefined)
            payload = {
              query,
              hits: (found.hits ?? []).map((hit) => ({
                path: hit.path,
                rel: relToRoots(hit.path),
                title: noteTitle(hit.path),
                score: hit.score,
                text: hit.text,
              })),
            }
          } catch (error) {
            payload = { query, hits: [], error: String(error?.message ?? error) }
          }
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify(payload))
      },
    })

    // 待确认队列：Client 的居中模态轮询这里。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/confirm/pending',
      handler: (_req, res) => {
        const pending = [...pendingConfirms.values()].map((entry) => ({
          id: entry.id,
          header: entry.spec.header ?? '确认',
          question: entry.spec.question ?? '',
          details: entry.spec.details ?? [],
          fields: entry.spec.fields ?? [],
          approve: entry.spec.approve ?? '确认',
          cancel: entry.spec.cancel ?? '取消',
          createdAt: entry.createdAt,
        }))
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({ pending }))
      },
    })

    // 模态上的按钮把答案送回来；没有对应 id 时 404（可能已超时）。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/confirm/answer',
      handler: (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'POST only' }))
          return
        }
        let body = ''
        req.on('data', (chunk) => {
          body += chunk
          if (body.length > 65536) body = body.slice(0, 65536)
        })
        req.on('end', () => {
          let payload = {}
          try {
            payload = JSON.parse(body || '{}')
          } catch {
            payload = {}
          }
          const ok = settleConfirm(String(payload?.id ?? ''), {
            approved: payload?.approved === true,
            values: payload?.values && typeof payload.values === 'object' ? payload.values : null,
          })
          res.writeHead(ok ? 200 : 404, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          res.end(JSON.stringify({ ok }))
        })
      },
    })

    // 插件卸下时把所有挂着的确认按「取消」结清，避免工具永远等在那。
    track(() => {
      for (const id of [...pendingConfirms.keys()]) settleConfirm(id, { approved: false, values: null })
    })

    // 「正在写入第二大脑」：Client 用它画加载动画。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/activity',
      handler: (_req, res) => {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({
          writing: activity.depth > 0
            ? { label: activity.label, since: activity.since }
            : null,
        }))
      },
    })

    // 只用来调动画外观：点亮 N 秒再自动熄灭，不写任何笔记。
    // GET 也收，方便直接在地址栏里点一下看效果。
    safeRegister({
      kind: 'exact',
      path: '/dsh-brain/activity/preview',
      handler: (req, res) => {
        if (req.method !== 'POST' && req.method !== 'GET') {
          res.writeHead(405, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'GET or POST only' }))
          return
        }
        let asked = 10
        try {
          asked = Number(new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('seconds') ?? 10)
        } catch {
          asked = 10
        }
        const seconds = Math.min(30, Math.max(2, Number.isFinite(asked) ? asked : 10))
        beginActivity('示例：正在写入 Capture\\一条示例笔记.md')
        setTimeout(() => endActivity(), seconds * 1000)
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        res.end(JSON.stringify({ ok: true, seconds }))
      },
    })
  }

  /* ---------------------------------------------------------- 人生指引 */

  const MENTOR_FILE = join(HERE, '.mentor.json')
  const DAY = 24 * 60 * 60 * 1000
  let mentorCache = null
  let mentorTimer = null

  const loadMentor = () => {
    if (mentorCache) return mentorCache
    try {
      mentorCache = JSON.parse(readFileSync(MENTOR_FILE, 'utf8'))
    } catch {
      mentorCache = { guidance: '', issuedAt: 0, nextReviewAt: 0, reason: '', history: [] }
    }
    return mentorCache
  }

  const saveMentor = () => {
    try {
      writeFile(MENTOR_FILE, JSON.stringify(loadMentor(), null, 2), 'utf8').catch(() => {})
    } catch {
      /* 忽略 */
    }
  }

  // 给模型的档案：素养结构、掌握度、近期阅读、停滞领域、日记片段、上一次指引
  const mentorDossier = () => {
    const profile = profileSummary()
    const index = loadIndex()
    const store = loadMemory()
    const times = originTimes()

    const recent = []
    const stale = []
    const now = Date.now()
    for (const note of index.notes) {
      const rel = relToRoots(note.path).replace(/\\/g, '/')
      const isWeread = rel.startsWith('weread/')
      const lastRead = isWeread ? lastReadOf(note.path) : ''
      if (!lastRead) continue
      const stamp = Date.parse(lastRead.replace(' ', 'T'))
      if (!Number.isFinite(stamp)) continue
      recent.push({ title: note.title, path: note.path, lastRead, days: Math.round((now - stamp) / DAY) })
      if (now - stamp > 60 * DAY) stale.push({ title: note.title, path: note.path, days: Math.round((now - stamp) / DAY) })
    }
    recent.sort((a, b) => a.days - b.days)
    stale.sort((a, b) => b.days - a.days)

    const diaries = []
    for (const note of index.notes) {
      const rel = relToRoots(note.path).replace(/\\/g, '/')
      if (!rel.startsWith('diary/')) continue
      try {
        const text = readFileSync(note.path, 'utf8')
        diaries.push({ title: note.title, updated: times[rel] ?? 0, excerpt: text.replace(/^---[\s\S]*?---/, '').slice(0, 500) })
      } catch {
        /* 忽略 */
      }
    }
    diaries.sort((a, b) => b.updated - a.updated)

    const previous = loadMentor()
    let lastVerdict = ''
    if (previous.guidance) {
      const since = previous.issuedAt
      let scored = 0
      let sum = 0
      for (const scores of Object.values(store)) {
        for (const record of Object.values(scores ?? {})) {
          if (typeof record?.score !== 'number') continue
          if (record.at && record.at >= since) {
            scored += 1
            sum += record.score
          }
        }
      }
      lastVerdict = scored
        ? `上次指引之后新增 ${scored} 次强化，平均 ${Math.round(sum / scored)} 分`
        : '上次指引之后没有任何强化记录'
    }

    // 给每本书摘两条原文，让导师看到内容而不只是书名
    const excerpts = (list, limit) => list.slice(0, limit).map((row) => {
      const samples = []
      try {
        const text = readFileSync(row.path, 'utf8')
        const re = /^>\s*📌\s*(.+)$/gm
        let match
        while ((match = re.exec(text)) !== null && samples.length < 2) {
          const line = cleanPointText(match[1])
          if (line && line.length >= 20) samples.push(line.slice(0, 140))
        }
      } catch {
        /* 忽略 */
      }
      return { ...row, samples }
    })

    return {
      profile,
      recent: excerpts(recent, 6),
      stale: excerpts(stale, 4),
      diaries: diaries.slice(0, 3),
      previous,
      lastVerdict,
    }
  }

  const generateMentor = async () => {
    const d = mentorDossier()

    // 第一步：只给清单与时间表，让它自己挑要看哪几本的原文
    const roster = []
    roster.push('【素养结构】（块数 / 掌握分）')
    for (const row of d.profile.domains) roster.push(`- ${row.name}: ${row.notes} 块 · 掌握 ${row.mastery}`)
    roster.push('')
    roster.push('【最近在读】')
    for (const row of d.recent) roster.push(`- ${row.title}（${row.days} 天前）`)
    roster.push('')
    roster.push('【长期没碰】')
    for (const row of d.stale) roster.push(`- ${row.title}（${row.days} 天没碰）`)
    roster.push('')
    roster.push('【日记标题与时间】')
    for (const row of d.diaries) {
      const when = row.updated ? new Date(row.updated).toISOString().slice(0, 10) : ''
      roster.push(`- ${row.title}${when ? `（${when}）` : ''}`)
    }
    roster.push('')
    if (d.previous.guidance) {
      roster.push('【上一次的指引】' + d.previous.guidance)
      roster.push('【执行情况】' + d.lastVerdict)
    }

    let wanted = []
    let queries = []
    try {
      const pick = await askModel(
        '你是用户的人生规划导师。先不要给建议，只判断你需要读哪些笔记的原文才能做出判断。只回复 JSON。',
        [
          roster.join('\n'),
          '',
          '你现在只拿到清单与时间表，看不到正文。可以有两个动作：',
          '1) need：最多挑 3 本最该看的笔记（书名必须与清单完全一致），系统会把它们的划线摘给你；',
          '2) queries：最多 4 条检索问句，系统会在他的整个第二大脑里做语义检索，把命中的原文给你。',
          '想判断"他缺什么、该练哪一步"时，queries 往往比 need 更准。',
          '格式：{"need": ["书名"], "queries": ["他关于舒适区边缘提到过什么", "他最近在纠结什么"]}',
          '两个都可以为空：{"need": [], "queries": []}',
        ].join('\n')
      )
      const match = pick.match(/\{[\s\S]*\}/)
      const parsed = match ? JSON.parse(match[0]) : null
      if (parsed && Array.isArray(parsed.need)) {
        wanted = parsed.need.map((row) => String(row)).slice(0, 3)
      }
      if (parsed && Array.isArray(parsed.queries)) {
        queries = parsed.queries.map((row) => String(row)).slice(0, 4)
      }
    } catch {
      wanted = []
    }

    // 第二步：书名摘更多的划线 + 用他的检索词走向量检索
    const retrieved = []
    if (queries.length && service) {
      for (const query of queries) {
        try {
          const { hits } = await service.search(query, 4, 0.5)
          for (const hit of hits ?? []) {
            retrieved.push({ query, title: hit.title ?? hit.path, text: cleanPointText(hit.text ?? '').slice(0, 220) })
          }
        } catch {
          /* 单条检索失败不影响整体 */
        }
      }
    }

    const all = [...d.recent, ...d.stale]
    const picked = []
    for (const title of wanted) {
      const hit = all.find((row) => row.title === title)
      if (!hit || !hit.path) continue
      const samples = []
      try {
        const text = readFileSync(hit.path, 'utf8')
        const re = /^>\s*📌\s*(.+)$/gm
        let m
        while ((m = re.exec(text)) !== null && samples.length < 8) {
          const line = cleanPointText(m[1])
          if (line && line.length >= 20) samples.push(line.slice(0, 200))
        }
        if (!samples.length) {
          samples.push(cleanPointText(text.replace(/^---[\s\S]*?---/, '')).slice(0, 400))
        }
      } catch {
        continue
      }
      picked.push({ title: hit.title, days: hit.days, samples })
    }

    const lines = [roster.join('\n')]
    if (retrieved.length) {
      lines.push('')
      lines.push('【按你的检索词命中的原文】')
      const seenText = new Set()
      for (const row of retrieved) {
        const key = String(row.text).slice(0, 30)
        if (seenText.has(key)) continue
        seenText.add(key)
        lines.push(`◆ ${row.title}（因"${row.query}"命中）`)
        lines.push(`  ${row.text}`)
      }
    }
    if (picked.length) {
      lines.push('')
      lines.push('【你要求查看的原文】')
      for (const row of picked) {
        lines.push(`◆ ${row.title}`)
        for (const sample of row.samples) lines.push(`  ${sample}`)
      }
    }

    const reply = await askModel(
      [
        '你是用户的人生规划导师，兼具心理学、战略、日常管理、事业管理的专业素养。',
        '你只回复 JSON，不要任何多余文字。格式：',
        '{"guidance": "长期指引，30字以内", "private_next_action": "给下次自己评审时用的具体动作", "next_review_days": 7, "decision": "keep 或 revise", "reason": "内部判断依据"}',
        '',
        '关于 guidance（会显示给他看的那一句）：',
        '- 它必须是**长期指引**，管一段时间的方向与取舍，不是任务、不是待办、不是今天的安排；',
        '- **30 字以内**，越短越好；只留一句判断，删掉所有解释、并列、修饰；',
        '- 宁可像一句格言，不要像一段建议；能删的字一定删；',
        '- 禁止出现"今晚/今天/明天/本周/这个月/马上/立刻"等短期时间词；',
        '- 它应该有一点哲思和留白，像师长的判断而不是助理的提醒；',
        '- 不要感叹号，不催不吼；宁可慢，不可乱（重为轻根，静为躁君）；',
        '- 若他上次没执行，不责骂也不假装没发生：把要求降一档或放宽期限，但话要更清楚；',
        '- 没有重要变化就保持原句（decision=keep，guidance 原样返回）。',
        '',
        '【参照系：周岭《认知觉醒——开启自我改变的原动力》】',
        '- 原文：「在拉伸区练习的一大特点就是要有关注点……跳出舒适区的最好办法就是去发现和收集那些要点，也就是每次行动的小目标。」→ 下一步必须落在一个具体"关注点"；',
        '- 原文：「改变量 > 行动量 > 思考量 > 学习量」→ 不奖励读了多少，只看改变了什么；',
        '- 原文：「深度学习三步：(1) 获取高质量的知识；(2) 深度缝接新知识；(3) 输出成果去教授」；',
        '- 原文：「用自己的语言重述信息、描述自己的相关经验、我的应用」；',
        '- 原文：「真正的觉醒是一种发自内心的渴望，立足长远，保持耐心，运用认知的力量与时间做朋友」；',
        '- 掌握度近零说明停在"获取"，缺"缝接"与"输出"。',
        '以上均引自《原动力》，不要引用同名的青少年版。',
        '',
        '关于 private_next_action 与 next_review_days（不展示给他，只供你下次评审）：',
        '- private_next_action 写你真正希望他做的那件小事，可具体到一周内；',
        '- next_review_days 按他的步调：表现好 5-7 天，执行差 10-14 天。',
        '',
        'reason 也属于内部记录，不展示。用中文。',
      ].join('\n'),
      lines.join('\n')
    )

    let parsed = null
    try {
      const match = reply.match(/\{[\s\S]*\}/)
      parsed = JSON.parse(match ? match[0] : reply)
    } catch {
      parsed = null
    }
    if (!parsed) {
      const grab = (key) => {
        const m = reply.match(new RegExp('"' + key + '"\\s*:\\s*"([^"]*)"'))
        return m ? m[1] : undefined
      }
      const days = reply.match(/"next_review_days"\s*:\s*(\d+)/)
      const guidance = grab('guidance')
      if (guidance) {
        parsed = {
          guidance,
          decision: grab('decision'),
          reason: grab('reason') ?? '',
          private_next_action: grab('private_next_action') ?? '',
          next_review_days: days ? Number(days[1]) : 7,
        }
      }
    }

    const state = loadMentor()
    const now = Date.now()
    if (parsed && typeof parsed.guidance === 'string' && parsed.guidance.trim()) {
      const days = Math.max(3, Math.min(30, Number(parsed.next_review_days) || 7))
      const keep = String(parsed.decision ?? '').toLowerCase() === 'keep' && state.guidance
      if (!keep) state.previousGuidance = state.guidance ?? ''
      state.guidance = keep ? state.guidance : parsed.guidance.trim().replace(/[。！!]+$/, '').slice(0, 32)
      if (!keep) state.issuedAt = now
      state.reason = String(parsed.reason ?? '').slice(0, 160)
      state.privateNextAction = String(parsed.private_next_action ?? '').slice(0, 160)
      state.nextReviewAt = now + days * DAY
      state.version = (state.version ?? 0) + 1
      state.lastRead = picked.map((row) => row.title)
      state.lastQueries = queries
      state.history = [...(state.history ?? []), { at: now, decision: keep ? 'keep' : 'revise', days, reason: state.reason, read: state.lastRead }].slice(-20)
      saveMentor()
    } else {
      state.lastRaw = String(reply ?? '').slice(0, 900)
      state.nextReviewAt = now + 3 * DAY
      saveMentor()
    }
    return state
  }

  const mentorTick = () => {
    const state = loadMentor()
    const due = !state.guidance || !state.nextReviewAt || Date.now() >= state.nextReviewAt
    if (!due) return
    generateMentor().catch((error) => {
      console.warn('[dsh-brain] mentor failed:', error?.message ?? error)
    })
  }

  // 启动时试一次，之后每小时看一次是否到点
  setTimeout(mentorTick, 20000)
  mentorTimer = setInterval(mentorTick, 60 * 60 * 1000)
  track(() => clearInterval(mentorTimer))


  /* ---------------------------------------------------------- 属性画像 */

  let profileCache = null
  let domainMembers = new Map()

  const ORIGIN_TIMES = join(HERE, '.origin-times.json')
  let originTimesCache = null
  const originTimes = () => {
    if (originTimesCache) return originTimesCache
    try {
      originTimesCache = JSON.parse(readFileSync(ORIGIN_TIMES, 'utf8'))
    } catch {
      originTimesCache = {}
    }
    return originTimesCache
  }

  // 微信读书笔记：从划线里的 ⏱ 时间取最晚的一次（真实阅读时间）
  const lastReadOf = (filePath) => {
    try {
      const text = readFileSync(filePath, 'utf8')
      let latest = ''
      const re = /⏱\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2})/g
      let match
      while ((match = re.exec(text)) !== null) {
        if (match[1] > latest) latest = match[1]
      }
      return latest
    } catch {
      return ''
    }
  }

  const OVERRIDES_FILE = join(HERE, '.domain-overrides.json')
  let overridesCache = null
  const loadOverrides = () => {
    if (overridesCache) return overridesCache
    try {
      overridesCache = JSON.parse(readFileSync(OVERRIDES_FILE, 'utf8'))
    } catch {
      overridesCache = {}
    }
    return overridesCache
  }
  const saveOverrides = () => {
    try {
      writeFile(OVERRIDES_FILE, JSON.stringify(loadOverrides(), null, 2), 'utf8').catch(() => {})
    } catch {
      /* 忽略 */
    }
  }

  // 非书籍笔记按目录归属（日记是自我反思、产品笔记是经营等）
  const FOLDER_DOMAIN = {
    diary: '认知与心理',
    ideas: '创新与创业',
    clips: '文学小说',
    sparkvector: '产品与工作',
    reading: '认知与心理',
    docs: '产品与工作',
  }

  const profileSummary = () => {
    const file = join(config.ragDir, 'profile-domains.json')
    if (!existsSync(file)) throw new Error('还没有领域聚类结果（先跑聚类）')
    const stamp = statSync(file).mtimeMs
    if (!profileCache || profileCache.stamp !== stamp) {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      const domains = (parsed.domains ?? []).map((domain) => ({
        name: domain.name,
        centroid: Float32Array.from(domain.centroid ?? []),
      }))
      const byTitle = new Map()
      domains.forEach((domain, index) => {
        for (const book of parsed.domains?.[index]?.books ?? []) byTitle.set(String(book), domain.name)
      })
      profileCache = { stamp, domains, byTitle, indexByName: new Map(domains.map((d, i) => [d.name, i])) }
    }
    const domains = profileCache.domains
    const index = loadIndex()
    const counts = new Array(domains.length).fill(0)
    const assigned = new Map()
    for (const note of index.notes) {
      const base = basename(note.path).toLowerCase()
      if (base.startsWith('moc-') || base.includes('instructions')) continue
      const title = basename(note.path).replace(/\.md$/i, '')
      const forced = loadOverrides()[title]
      if (forced !== undefined) {
        const fixedIndex = profileCache.indexByName.get(forced)
        if (fixedIndex !== undefined) {
          assigned.set(note.path, fixedIndex)
          counts[fixedIndex] += Math.max(1, note.chunks ?? 1)
          continue
        }
      }
      const byName = profileCache.byTitle.get(title)
      if (byName !== undefined) {
        const fixed = profileCache.indexByName.get(byName)
        if (fixed !== undefined) {
          assigned.set(note.path, fixed)
          counts[fixed] += Math.max(1, note.chunks ?? 1)
          continue
        }
      }
      const relPath = relToRoots(note.path).split(/[\\/]/)[0]
      const folderDomain = FOLDER_DOMAIN[relPath]
      if (folderDomain !== undefined) {
        const fixed = profileCache.indexByName.get(folderDomain)
        if (fixed !== undefined) {
          assigned.set(note.path, fixed)
          counts[fixed] += Math.max(1, note.chunks ?? 1)
          continue
        }
      }
      let best = 0
      let bestSim = -Infinity
      for (let i = 0; i < domains.length; i += 1) {
        const vec = domains[i].centroid
        let dot = 0
        for (let d = 0; d < index.dim; d += 1) dot += note.vec[d] * vec[d]
        if (dot > bestSim) {
          bestSim = dot
          best = i
        }
      }
      assigned.set(note.path, best)
      counts[best] += Math.max(1, note.chunks ?? 1)
    }

    const store = loadMemory()
    const scoreSum = new Array(domains.length).fill(0)
    const scoreCount = new Array(domains.length).fill(0)
    for (const [path, scores] of Object.entries(store)) {
      const domain = assigned.get(path)
      if (domain === undefined) continue
      for (const record of Object.values(scores ?? {})) {
        if (typeof record?.score !== 'number') continue
        scoreSum[domain] += record.score
        scoreCount[domain] += 1
      }
    }

    const totalChunks = counts.reduce((a, b) => a + b, 0)
    const maxCount = Math.max(...counts, 1)
    const members = new Map()
    for (const [notePath, domainIndex] of assigned) {
      const name = domains[domainIndex]?.name
      if (!name) continue
      if (!members.has(name)) members.set(name, [])
      members.get(name).push(notePath)
    }
    domainMembers = members
    const rows = domains.map((domain, i) => ({
      name: domain.name,
      notes: counts[i],
      share: Math.round((counts[i] / Math.max(totalChunks, 1)) * 100),
      coverage: Math.round((counts[i] / maxCount) * 100),
      mastered: scoreCount[i],
      mastery: scoreCount[i] ? Math.round(scoreSum[i] / scoreCount[i]) : 0,
    }))
    const totalScores = scoreCount.reduce((a, b) => a + b, 0)
    const totalSum = scoreSum.reduce((a, b) => a + b, 0)
    return {
      domains: rows,
      totals: {
        notes: index.notes.length,
        covered: rows.filter((row) => row.notes > 0).length,
        totalDomains: rows.length,
        mastered: totalScores,
        mastery: totalScores ? Math.round(totalSum / totalScores) : 0,
      },
    }
  }


  /* ---------------------------------------------------------- 费曼教练 */

  const fennelSystem = [
    '你是费曼学习法的教练，正在帮用户把一段笔记真正讲明白。',
    '规则：',
    '1. 每次只输出一个问题：问题要自带背景（在问哪个概念、涉及谁/什么），让人不看原文也能懂；但不要整段复述原文、不要先讲结论、不要铺垫、不要分点、不要给答案，也不要用「你要讲的是」「请解释」这类引导语。',
    '2. 只有在最后打分那一轮，才指出他讲漏、讲错、或只是背原文的地方（最多三条）。',
    '3. 语气直接、简短，不客套，不复述用户的话。',
    '4. 用中文。',
  ].join('\n')

  const pickModel = async (llm, provider) => {
    if (config.tutorModel) return config.tutorModel
    try {
      const models = await llm.listModels(provider)
      const first = (models ?? []).find((row) => row?.id)
      return first?.id ?? ''
    } catch {
      return ''
    }
  }

  // 模型爱加"核心问题是：""用你自己的话说说："这类壳，只留真正的问题。
  const cleanQuestion = (text) => {
    const lines = String(text ?? '')
      .split(/\r?\n|(?<=？)\s*(?=用你自己的话)/)
      .map((line) => line.trim())
      .filter(Boolean)
    const candidates = lines.filter((line) => line.includes('？') || line.includes('?'))
    let question = candidates.length ? candidates[candidates.length - 1] : (lines[lines.length - 1] ?? '')
    question = question.replace(/^(核心问题|问题|这一段|这段|这条|话题)(是|就是)?\s*[:：]\s*/, '')
    question = question.replace(/^(那么|所以|因此)\s*/, '')
    question = question.replace(/^(用你自己的话(说|讲|解释)?(一下|说|讲讲)?)\s*[:：]\s*/, '')
    question = question.replace(/^(请|你可以)?\s*(说说|讲讲|回答)\s*[:：]\s*/, '')
    return question.trim()
  }

  const askModel = async (system, user, budget) => {
    const llm = ctx.get('llm')
    if (!llm) throw new Error('宿主没有提供 llm 服务')
    const provider = config.tutorProvider
    const model = await pickModel(llm, provider)
    if (!model) throw new Error('没有可用的模型（provider=' + provider + '）')

    // 思考型模型可能把额度全花在推理上：不够就加倍重试
    const base = Number(budget) > 0 ? Number(budget) : 1200
    const plan = [base, base * 2, base * 4, 16000].filter((v, i, arr) => arr.indexOf(v) === i && v <= 16000)
    let lastTrouble = ''
    let lastText = ''

    for (const cap of plan) {
      let text = ''
      let trouble = ''
      const stream = llm.stream({
        provider,
        model,
        system,
        messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
        maxTokens: cap,
        temperature: 0.5,
      })
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta' && chunk.text) text += chunk.text
        else if (chunk?.type === 'finish') trouble += '[finish:' + JSON.stringify(chunk.kind ?? chunk.reason ?? '') + ']'
        else if (chunk?.type === 'error') trouble += '[error:' + JSON.stringify(chunk.error ?? chunk.message ?? '').slice(0, 200) + ']'
      }
      lastText = text.trim()
      lastTrouble = trouble
      if (lastText) return lastText
      if (!trouble.includes('max-tokens')) break
    }

    if (lastTrouble.includes('max-tokens')) {
      throw new Error('模型把 16000 额度都用在了思考上，请缩短内容或换模型')
    }
    throw new Error('模型无输出 ' + lastTrouble.slice(0, 200))
  }

  const TUTOR_SESSIONS = join(HERE, '.tutor-sessions.json')
  const loadTutorSessions = () => {
    try {
      return JSON.parse(readFileSync(TUTOR_SESSIONS, 'utf8'))
    } catch {
      return {}
    }
  }
  const saveTutorSessions = (data) => {
    try {
      writeFile(TUTOR_SESSIONS, JSON.stringify(data, null, 2), 'utf8').catch(() => {})
    } catch {
      /* 忽略 */
    }
  }

  /* ---------------------------------------------------------- 强化记忆 */

  const MEMORY_FILE = join(HERE, '.memory-scores.json')
  let memoryStore = null

  const loadMemory = () => {
    if (memoryStore) return memoryStore
    try {
      memoryStore = JSON.parse(readFileSync(MEMORY_FILE, 'utf8'))
    } catch {
      memoryStore = {}
    }
    return memoryStore
  }

  const saveMemory = () => {
    try {
      writeFile(MEMORY_FILE, JSON.stringify(loadMemory(), null, 2), 'utf8').catch(() => {})
    } catch {
      /* 忽略 */
    }
  }

  // 去掉微信读书注入的机器码：weread 深链、时间戳、^bookmarkId。
  const cleanPointText = (raw) => {
    let text = String(raw ?? '')
    // [正文](<weread://...>) → 正文
    text = text.replace(/\[([^\]]+)\]\(<?weread:[^)]*>?\)/g, '$1')
    text = text.replace(/<?weread:\/\/[^\s>)]*>?/g, '')
    const kept = []
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) { kept.push(''); continue }
      if (/^>?\s*⏱/.test(trimmed)) continue
      if (/\^[0-9A-Za-z_-]{6,}$/.test(trimmed) && trimmed.length < 24) continue
      kept.push(trimmed.replace(/^>\s?/, ''))
    }
    return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  }

  // 笔记 → 章节 → 话题（每条划线/每个段落是一个话题）
  const memoryPoints = (path, text) => {
    const body = String(text || '').replace(/^---[\s\S]*?\n---\n?/, '').trim()
    const chapters = []
    let current = { title: '开头', topics: [] }
    const pushChapter = () => {
      if (current.topics.length) chapters.push(current)
    }
    for (const line of body.split(/\r?\n/)) {
      const heading = line.match(/^(#{1,4})\s+(.*)$/)
      if (heading && heading[1].length >= 2) {
        pushChapter()
        current = { title: heading[2].trim(), topics: [] }
        continue
      }
      const bullet = line.match(/^>\s*📌\s*(.*)$/)
      if (bullet) {
        const topic = cleanPointText(bullet[1])
        if (topic.length >= 24) current.topics.push(topic)
        continue
      }
      const plain = cleanPointText(line)
      if (plain.length >= 60) current.topics.push(plain)
    }
    pushChapter()

    let chapterIndex = 0
    let topicIndex = 0
    return chapters.slice(0, 14).map((chapter) => ({
      id: createHash('sha1').update(path + '#' + chapterIndex + '#' + chapter.title).digest('hex').slice(0, 10),
      index: chapterIndex++,
      title: chapter.title.slice(0, 60),
      topics: chapter.topics.slice(0, 12).map((topic) => ({
        id: createHash('sha1').update(path + '#' + chapterIndex + '#' + topicIndex++).digest('hex').slice(0, 12),
        text: topic.slice(0, 900),
      })),
    }))
  }

  const ASR_PY = 'C:\\Users\\duanh\\AppData\\Local\\Programs\\Python\\Python312\\python.exe'
  const ASR_SCRIPT = join(HERE, 'asr.py')

  const runAsr = (file) => new Promise((resolve) => {
    if (!existsSync(ASR_SCRIPT)) {
      resolve({ ok: false, error: '缺少 asr.py' })
      return
    }
    let out = ''
    let err = ''
    const child = spawn(ASR_PY, [ASR_SCRIPT, file], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', HF_HUB_OFFLINE: '1', HF_HUB_DISABLE_XET: '1' },
    })
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('close', (code) => {
      if (code !== 0) {
        resolve({ ok: false, error: (err || out).slice(-400) || ('ASR 退出码 ' + code) })
        return
      }
      try {
        const parsed = JSON.parse(out.trim().split('\n').pop())
        resolve(parsed)
      } catch {
        resolve({ ok: false, error: out.slice(-300) })
      }
    })
  })

  const memoryStatsCache = new Map()

  // 某篇笔记的强化进度：已强化话题数 / 总话题数 + 平均分
  const memoryStats = (notePath) => {
    let stamp = 0
    try {
      const st = statSync(notePath)
      stamp = st.mtimeMs + st.size
    } catch {
      return null
    }
    const cached = memoryStatsCache.get(notePath)
    if (cached && cached.stamp === stamp) return cached.value
    try {
      const text = readFileSync(notePath, 'utf8')
      const chapters = memoryPoints(notePath, text)
      const total = chapters.reduce((sum, chapter) => sum + chapter.topics.length, 0)
      const rows = Object.values(loadMemory()[notePath] ?? {}).filter((row) => typeof row?.score === 'number')
      const value = {
        total,
        done: rows.length,
        avg: rows.length ? Math.round(rows.reduce((sum, row) => sum + row.score, 0) / rows.length) : 0,
      }
      memoryStatsCache.set(notePath, { stamp, value })
      return value
    } catch {
      return null
    }
  }

  const memoryState = async (path) => {
    const target = absolute(path)
    if (!insideRoots(target)) throw new Error('path escapes the library')
    const text = await readFile(target, 'utf8')
    const chapters = memoryPoints(target, text)
    const store = loadMemory()
    const scores = (store[target] ??= {})
    let topics = 0
    let done = 0
    let sum = 0
    const enriched = chapters.map((chapter) => ({
      ...chapter,
      topics: chapter.topics.map((topic) => {
        topics += 1
        const record = scores[topic.id]
        if (record) {
          done += 1
          sum += record.score
        }
        return { ...topic, score: record?.score ?? null, at: record?.at ?? null }
      }),
    }))
    return {
      path: target,
      rel: relToRoots(target),
      title: noteTitle(target),
      chapters: enriched,
      points: enriched.flatMap((chapter) =>
        chapter.topics.map((topic) => ({ ...topic, chapter: chapter.title }))
      ),
      done,
      total: topics,
      percent: topics ? Math.round((done / topics) * 100) : 0,
      average: done ? Math.round(sum / done) : 0,
    }
  }

  /* ---------------------------------------------------------- 网页剪藏接收端 */

  const CLIP_PORT = 17871
  const CLIP_TOKEN_FILE = join(HERE, '.clip-token')
  let clipServer = null

  const clipToken = () => {
    try {
      if (existsSync(CLIP_TOKEN_FILE)) {
        const token = readFileSync(CLIP_TOKEN_FILE, 'utf8').trim()
        if (token) return token
      }
    } catch {
      /* 退回到随机生成 */
    }
    const token = randomBytes(18).toString('hex')
    try {
      writeFile(CLIP_TOKEN_FILE, token, 'utf8').catch(() => {})
    } catch {
      /* 写不进也不影响本次运行 */
    }
    return token
  }

  const CLIP_TOKEN = clipToken()

  const slugify = (text, fallback) => {
    const base = String(text || '')
      .replace(/[\\/:*?"<>|\n\r\t]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40)
    return base || fallback
  }

  const refreshIndexSoon = () => {
    try {
      const python = config.python
      if (!python || !existsSync(python)) return
      const script = join(dirname(config.ragDir), '.rag', 'update_index.py')
      if (!existsSync(script)) return
      const child = spawn(python, [script], { cwd: dirname(script), detached: true, stdio: 'ignore' })
      child.unref()
    } catch (error) {
      console.warn('[dsh-brain] index refresh skipped:', error?.message ?? error)
    }
  }

  /* ------------------------------------------------------------- 读心师 */

  const MINDREAD_FILE = join(HERE, '.mindread.jsonl')
  let mindreadItems = []
  let recentConversation = []
  let mindreadSeq = 0

  const textOfMessage = (message) => {
    const content = message?.content
    if (typeof content === 'string') return content
    if (Array.isArray(content)) {
      return content
        .map((part) => (typeof part === 'string' ? part : (part?.text ?? '')))
        .join(' ')
        .trim()
    }
    return String(message?.text ?? '').trim()
  }

  const rememberConversation = (messages) => {
    if (!Array.isArray(messages)) return
    const rows = messages
      .slice(-16)
      .map((message) => ({
        role: String(message?.role ?? ''),
        text: textOfMessage(message).replace(/\s+/g, ' ').slice(0, 400),
      }))
      .filter((row) => row.text)
    if (rows.length) recentConversation = rows
  }

  const loadMindread = () => {
    try {
      const raw = readFileSync(MINDREAD_FILE, 'utf8')
      mindreadItems = raw.split(/\r?\n/).filter(Boolean).map((line) => {
        try {
          return JSON.parse(line)
        } catch {
          return null
        }
      }).filter(Boolean)
      const last = mindreadItems[mindreadItems.length - 1]
      if (last?.seq) mindreadSeq = Number(last.seq)
    } catch {
      mindreadItems = []
    }
  }

  const appendMindread = (row) => {
    try {
      const line = JSON.stringify(row) + '\n'
      if (existsSync(MINDREAD_FILE)) appendFileSync(MINDREAD_FILE, line, 'utf8')
      else writeFileSync(MINDREAD_FILE, line, 'utf8')
    } catch (error) {
      console.warn('[dsh-brain] mindread write failed:', error?.message ?? error)
    }
  }

  loadMindread()

  const mindreadStats = () => {
    const judged = mindreadItems.filter((row) => row.verdict === 'like' || row.verdict === 'unlike')
    const likes = judged.filter((row) => row.verdict === 'like').length
    const byLayer = {}
    for (const row of judged) {
      const key = row.layer ?? 'L1'
      byLayer[key] = byLayer[key] ?? { like: 0, unlike: 0 }
      byLayer[key][row.verdict] += 1
    }
    const latencies = mindreadItems.filter((row) => Number(row.latencyMs) > 0).map((row) => Number(row.latencyMs))
    const avgLatency = latencies.length ? Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length) : 0
    return {
      total: mindreadItems.length,
      judged: judged.length,
      likes,
      rate: judged.length ? likes / judged.length : 0,
      byLayer,
      avgLatency,
    }
  }

  const mindreadProfile = () => {
    const rows = recentConversation.slice(-10).map((row) => (row.role === 'user' ? '我：' : 'AI：') + row.text)
    const history = mindreadItems.slice(-24)
    const liked = history.filter((row) => row.verdict === 'like').map((row) => row.guess).slice(-8)
    const disliked = history.filter((row) => row.verdict === 'unlike').map((row) => row.guess).slice(-10)
    return { rows, liked, disliked, stats: mindreadStats() }
  }

  const MINDREAD_SESSIONS = join(HERE, '.mindread-sessions.json')
  let mindreadSessions = {}
  try {
    mindreadSessions = JSON.parse(readFileSync(MINDREAD_SESSIONS, 'utf8')) ?? {}
  } catch {
    mindreadSessions = {}
  }
  const saveMindreadSessions = () => {
    try {
      writeFileSync(MINDREAD_SESSIONS, JSON.stringify(mindreadSessions, null, 2), 'utf8')
    } catch (error) {
      console.warn('[dsh-brain] mindread session save failed:', error?.message ?? error)
    }
  }

  const mindreadContext = () => {
    const profile = mindreadProfile()
    return {
      conversation: profile.rows,
      liked: profile.liked,
      disliked: profile.disliked,
      stats: profile.stats,
    }
  }

  const parseJsonLoose = (text) => {
    const raw = String(text ?? '').trim()
    if (!raw) return null
    const cleaned = raw.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim()
    try {
      return JSON.parse(cleaned)
    } catch {
      /* 继续尝试 */
    }
    for (let start = 0; start < cleaned.length; start += 1) {
      if (cleaned[start] !== '{') continue
      let depth = 0
      for (let i = start; i < cleaned.length; i += 1) {
        if (cleaned[i] === '{') depth += 1
        else if (cleaned[i] === '}') {
          depth -= 1
          if (depth === 0) {
            try {
              const parsed = JSON.parse(cleaned.slice(start, i + 1))
              if (parsed && typeof parsed === 'object') return parsed
            } catch {
              /* 试下一个 */
            }
            break
          }
        }
      }
    }
    return null
  }

  const parseMindreadReply = (text) => {
    const raw = String(text ?? '').trim()
    if (!raw) return null
    const json = parseJsonLoose(raw)
    if (json && (json.type || json.question || json.guess)) {
      return {
        type: String(json.type ?? (json.guess ? 'guess' : 'question')),
        question: String(json.question ?? ''),
        guess: String(json.guess ?? ''),
        layer: String(json.layer ?? ''),
        confidence: Number(json.confidence ?? 0.5),
        evidence: Array.isArray(json.evidence) ? json.evidence.map(String) : (json.evidence ? [String(json.evidence)] : []),
      }
    }
    const fields = {}
    for (const line of raw.split(/\r?\n/)) {
      const matched = line.match(/^\s*([A-Za-z\u4e00-\u9fa5]+)\s*[:：]\s*(.*)$/)
      if (!matched) continue
      const key = matched[1].toUpperCase()
      const value = matched[2].trim()
      if (!value) continue
      if (!(key in fields)) fields[key] = value
    }
    const type = (fields.TYPE ?? (fields.QUESTION ? 'question' : (fields.GUESS ? 'guess' : ''))).toLowerCase()
    if (type.startsWith('guess') && fields.GUESS) {
      return {
        type: 'guess',
        guess: fields.GUESS,
        layer: fields.LAYER ?? 'L2',
        confidence: Number(fields.CONFIDENCE ?? 0.6),
        evidence: fields.EVIDENCE ? [fields.EVIDENCE] : [],
        insight: fields.INSIGHT ?? '',
      }
    }
    if (fields.QUESTION) {
      return { type: 'question', question: fields.QUESTION }
    }
    const askLine = raw.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      .find((line) => /[？?]\s*$/.test(line))
    if (askLine) return { type: 'question', question: askLine.replace(/^[-*\d.、\s]+/, '').slice(0, 80) }
    return null
  }

  const mindreadHits = async (asked) => {
    try {
      if (!service.isReady()) return []
      const userTail = recentConversation.filter((row) => row.role === 'user').slice(-2).map((row) => row.text).join(' ')
      const answerTail = asked.slice(-4).map((row) => row.q + row.a).join(' ')
      const query = (userTail + ' ' + answerTail).trim().slice(-300)
      if (!query) return []
      const found = await service.search(query, 5, 0.45)
      return (found.hits ?? []).map((hit) => ({
        title: labelOf(hit.path),
        text: cleanPointText(hit.text ?? '').replace(/\s+/g, ' ').slice(0, 150),
      }))
    } catch {
      return []
    }
  }

  const askMindread = async (asked) => {
    const hits = await mindreadHits(asked)
    const ctxInfo = mindreadContext()
    const stats = ctxInfo.stats
    const TOTAL = 30
    const answerCount = asked.length
    const remaining = Math.max(0, TOTAL - answerCount)
    const yesCount = asked.filter((row) => row.a === '是').length
    const unsureCount = asked.filter((row) => row.a === '不确定').length
    const negativeOnly = answerCount >= 3 && yesCount === 0
    const mayGuess = answerCount >= 3 && yesCount >= 1 && !negativeOnly
    const forcedGuess = remaining <= 0
    const phase = remaining > 18
      ? '第一阶段（还很有余量）：只问宽泛、抽象、能大幅切开假设空间的问题（领域/性质/情绪方向/是渴望还是回避），不要问细节；'
      : (remaining > 8
        ? '第二阶段（收紧）：在已经确认的方向里问区分性最强的问题，把范围从一类事情收到具体对象与时间跨度；'
        : '第三阶段（收口）：只问能一锤定音的关键问题，用最少的问题确认最后的分歧点；')
    const closing = forcedGuess
      ? '问题已用完：必须给出结论。即使无法精确定位，也要给出模糊但贴切的判断（说清是哪一类处境、卡在哪种矛盾上），并在 INSIGHT 里给出对他真正有用的分析。'
      : (mayGuess
        ? '如果 CONFIDENCE ≥ 0.75，可以给结论；否则继续问。还剩 ' + remaining + ' 个问题。'
        : ('信息不足，继续问。还剩 ' + remaining + ' 个问题；全部答"不是"说明假设错了，要换更宽的维度。'))
    const reply = await askModel(
      [
        '你是「读心师」。用"是/不是"的问题，像二十问一样从抽象逐步收敛到具体，逼近"此刻用户心里最在琢磨的一件事"。',
        '',
        '规则：',
        '- 每次只问一个问题，必须能被"是/不是"回答；',
        '- 顺序必须是：先抽象宽泛 → 再逐步收窄 → 最后确认关键点；禁止一上来就问具体细节；',
        '- 不要重复已问过的问题；已答"不是"的方向要排除，别在同一假设里换措辞打转；',
        '- 手里始终有 30 个问题的预算：' + phase,
        '- 每 3 轮至少换一次维度（事情类型 / 涉及的人 / 时间跨度 / 情绪来源 / 渴望还是回避）；',
        '- 不要猜健康、性取向、宗教、政治立场，不做心理诊断；',
        '- 【重要】最近对话只是弱参考：它说明他最近在做什么，不代表他此刻在想那件事。默念的那件事可能与会话完全无关，不要围绕会话主题反复追问；',
        '- 已问 ' + answerCount + ' / ' + TOTAL + ' 题（"是" ' + yesCount + ' 题、"不确定" ' + unsureCount + ' 题）。' + closing,
        '',
        '只按下面的行格式回复，不要 JSON、不要代码块、不要额外解释：',
        'TYPE: question',
        'QUESTION: 问题（不超过 30 字，结尾问号；引用词语一律用「」，不要用英文引号）',
        '—— 或者 ——',
        'TYPE: guess',
        'GUESS: 一句话推断（不超过 45 字，具体可证伪）',
        'LAYER: L1|L2|L3|L4',
        'CONFIDENCE: 0-1 之间的小数',
        'EVIDENCE: 依据，一句话',
        'INSIGHT: 2-4 句话说给他听：基于你对他的了解（含下面的内部参考），他此刻真正卡在哪、更值得往哪个方向想、下一步最小的动作是什么。要具体、有判断、对他当下有用；不要复述推断本身，不要空泛鼓励，不要堆金句。',
        '硬性：字段值里不要出现英文双引号 " 和中文引号 “ ”，需要引用时用「」；内部参考只能借观点，不许逐字抄句子。',
      ].join('\n'),
      [
        '【最近对话（我=用户）】',
        ctxInfo.conversation.length ? ctxInfo.conversation.join('\n') : '（暂无对话）',
        '',
        '【历史：曾经猜对的】',
        ctxInfo.liked.length ? ctxInfo.liked.map((row, i) => (i + 1) + '. ' + row).join('\n') : '（暂无）',
        '',
        '【历史：曾经猜错的方向（避开）】',
        ctxInfo.disliked.length ? ctxInfo.disliked.map((row, i) => (i + 1) + '. ' + row).join('\n') : '（暂无）',
        '',
        '【本轮已问与回答】',
        asked.length ? asked.map((row, i) => (i + 1) + '. ' + row.q + ' → ' + row.a).join('\n') : '（还没开始）',
        '',
        '【内部参考：来自他的第二大脑（只能借观点，用自己的话重述，禁止逐字引用）】',
        hits.length ? hits.map((hit, i) => (i + 1) + '. 《' + hit.title + '》' + hit.text).join('\n') : '（本次没有检索到相关材料）',
        '',
        '【历史命中率】' + Math.round(stats.rate * 100) + '%（' + stats.likes + '/' + stats.judged + '）',
      ].join('\n'),
      2600
    )
    const parsed = parseMindreadReply(reply)
    if (!parsed) throw new Error('模型没有按格式返回：' + String(reply ?? '').slice(0, 80))
    return { parsed, mayGuess, forcedGuess }
  }

  const mindreadStep = async (sessionId, answer) => {
    const id = String(sessionId ?? '').trim()
    let session = id ? mindreadSessions[id] : null
    if (!session) {
      session = { id: 'mrs-' + Date.now().toString(36), asked: [], createdAt: Date.now() }
      mindreadSessions[session.id] = session
    }
    const replyAnswer = String(answer ?? '').trim()
    if (replyAnswer) {
      const last = session.asked[session.asked.length - 1]
      if (last && !last.a) last.a = replyAnswer
    }
    const asked = session.asked.filter((row) => row.a)
    const { parsed, mayGuess, forcedGuess } = await askMindread(asked)
    const confidentEnough = Number(parsed.confidence ?? 0) >= 0.75
    const wantsGuess = String(parsed.type) === 'guess' && (forcedGuess || (mayGuess && confidentEnough))
    if (String(parsed.type) === 'guess' && !wantsGuess) {
      // 线索不足就拒绝收尾，逼它继续问（换一个维度）
      const retry = await askModel(
        [
          '你是「读心师」。当前线索不足，禁止下推断。',
          '只按两行回复，不要 JSON：',
          'TYPE: question',
          'QUESTION: 一个换维度的问题（不超过 30 字；引用用「」）',
          '要求：不要重复已问过的问题；避开已被否定为"不是"的方向；从"事情类型/涉及的人/时间范围/情绪来源"里挑没碰过的维度。',
        ].join('\n'),
        [
          '【已问与回答】',
          asked.length ? asked.map((row, i) => (i + 1) + '. ' + row.q + ' → ' + row.a).join('\n') : '（还没开始）',
        ].join('\n'),
        600
      )
      const retryParsed = parseMindreadReply(retry)
      const forced = String(retryParsed?.question ?? '').trim()
      if (!forced) throw new Error('模型拒绝继续提问')
      session.asked.push({ q: forced.slice(0, 80), a: '' })
      saveMindreadSessions()
      return { stage: 'question', question: session.asked[session.asked.length - 1].q, sessionId: session.id, askedCount: asked.length, stats: mindreadStats() }
    }
    if (wantsGuess && parsed.guess) {
      mindreadSeq += 1
      const item = {
        seq: mindreadSeq,
        id: 'mr-' + mindreadSeq + '-' + Date.now().toString(36),
        at: Date.now(),
        guess: String(parsed.guess).trim().slice(0, 140),
        layer: ['L1', 'L2', 'L3', 'L4'].includes(String(parsed.layer)) ? String(parsed.layer) : 'L2',
        confidence: Math.max(0, Math.min(1, Number(parsed.confidence ?? 0.5))),
        evidence: Array.isArray(parsed.evidence) ? parsed.evidence.map((row) => String(row).slice(0, 90)).slice(0, 2) : [],
        insight: String(parsed.insight ?? '').trim().slice(0, 400),
        verdict: null,
      }
      appendMindread(item)
      mindreadItems.push(item)
      delete mindreadSessions[session.id]
      saveMindreadSessions()
      return { stage: 'guess', item, asked, stats: mindreadStats() }
    }
    const question = String(parsed.question ?? '').trim()
    if (!question) throw new Error('模型没有给出问题')
    session.asked.push({ q: question.slice(0, 80), a: '' })
    saveMindreadSessions()
    return { stage: 'question', question: session.asked[session.asked.length - 1].q, sessionId: session.id, askedCount: asked.length, stats: mindreadStats() }
  }


  const saveClip = async (payload) => {
    const url = String(payload.url ?? '').trim()
    const title = String(payload.title ?? '').trim() || url || '未命名剪藏'
    const text = String(payload.text ?? '').trim()
    const note = String(payload.note ?? '').trim()
    if (!text && !url) throw new Error('empty clip')

    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}`
    const dir = join(config.notesDir, 'clips')
    if (!existsSync(dir)) await mkdir(dir, { recursive: true })

    let target = join(dir, `${day}-${slugify(title, 'clip')}.md`)
    if (existsSync(target)) target = join(dir, `${day}-${stamp}-${slugify(title, 'clip')}.md`)

    const lines = ['---']
    lines.push(`title: ${title.replace(/\n/g, ' ')}`)
    if (url) lines.push(`url: ${url}`)
    lines.push(`clipped: ${now.toISOString().slice(0, 16).replace('T', ' ')}`)
    lines.push('source: clip')
    lines.push('---')
    lines.push('')
    lines.push(`# ${title}`)
    if (url) lines.push(`> ${url}`)
    lines.push('')
    if (note) {
      lines.push('## 我的想法')
      lines.push('')
      lines.push(note)
      lines.push('')
    }
    lines.push('## 正文')
    lines.push('')
    lines.push(text || '(未取到正文)')
    lines.push('')

    await writeFile(target, lines.join('\n'), 'utf8')
    return { path: target, rel: relative(config.notesDir, target) }
  }

  const startClipServer = () => {
    if (clipServer) return
    clipServer = createServer(async (req, res) => {
      const cors = {
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, x-brain-token',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, cors)
        res.end()
        return
      }
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/ping') {
        res.writeHead(200, { ...cors, 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, service: 'dsh-brain-clip' }))
        return
      }
      if (url.pathname !== '/clip' || req.method !== 'POST') {
        res.writeHead(404, cors)
        res.end('not found')
        return
      }
      if (String(req.headers['x-brain-token'] ?? '') !== CLIP_TOKEN) {
        res.writeHead(401, { ...cors, 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: 'bad token' }))
        return
      }
      let body = ''
      try {
        body = await new Promise((resolve, reject) => {
          req.on('data', (chunk) => {
            body += chunk
            if (body.length > 5 * 1024 * 1024) reject(new Error('too large'))
          })
          req.on('end', () => resolve(body))
          req.on('error', reject)
        })
        const payload = JSON.parse(body || '{}')
        const saved = await saveClip(payload)
        refreshIndexSoon()
        res.writeHead(200, { ...cors, 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: true, ...saved }))
      } catch (error) {
        res.writeHead(400, { ...cors, 'content-type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: String(error?.message ?? error) }))
      }
    })
    clipServer.on('error', (error) => {
      console.warn('[dsh-brain] clip server failed:', error?.message ?? error)
    })
    clipServer.listen(CLIP_PORT, '127.0.0.1', () => {
      console.log(`[dsh-brain] clip server listening on 127.0.0.1:${CLIP_PORT}`)
    })
  }

  startClipServer()
  track(() => () => {
    if (clipServer) {
      clipServer.close()
      clipServer = null
    }
  })


  /* ---------------------------------------------------------- skills */

  const SKILL_DIR = join(HERE, 'skills', 'build-second-brain')
  const SKILL_FILE = join(SKILL_DIR, 'SKILL.md')
  const SKILL_NAME = 'build-second-brain'
  const SKILL_PROVIDER = 'dsh-brain'

  const parseSkillFile = (raw) => {
    const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
    let name = SKILL_NAME
    let description = ''
    let body = raw
    if (match) {
      body = raw.slice(match[0].length)
      for (const line of match[1].split(/\r?\n/)) {
        const field = line.match(/^(name|description)\s*:\s*(.*)$/)
        if (!field) continue
        const value = field[2].trim().replace(/^["']|["']$/g, '')
        if (field[1] === 'name') name = value
        else description = value
      }
    }
    return { name, description, content: body.trim() }
  }

  if (existsSync(SKILL_FILE)) {
    const parsedSkill = parseSkillFile(readFileSync(SKILL_FILE, 'utf8'))
    const candidate = {
      name: parsedSkill.name,
      description: parsedSkill.description,
      invocation: { modelInvocable: true, userInvocable: true },
      provider: SKILL_PROVIDER,
      source: 'bundled',
      rank: 600,
      resourceBase: { kind: 'directory', path: SKILL_DIR },
      locator: SKILL_FILE,
    }
    const provider = {
      name: SKILL_PROVIDER,
      list: () => Promise.resolve([candidate]),
      async get(entry, options) {
        const { rank: _rank, locator, ...summary } = entry
        const text = await readFile(locator, { encoding: 'utf8', signal: options?.signal })
        return { ...summary, content: parseSkillFile(text).content }
      },
    }
    // 软依赖：即使这个组合没挂载 skills 服务，第二大脑本体照常工作。
    try {
      ctx.inject(['skills'], (skillsCtx) => {
        skillsCtx.skills.registerProvider(() => provider)
      })
    } catch (error) {
      console.warn('[dsh-brain] skill provider failed:', error?.message ?? error)
    }
  }

  /* ---------------------------------------------------------- auto recall */

  if (config.recall) {
    track(ctx.on('agent/pre-step', async (payload, next) => {
      const agentId = String(payload?.agent?.id ?? '')
      const turn = payload?.turn
      rememberConversation(payload?.messages)
      if (lastTurn.get(agentId) !== turn) {
        lastTurn.set(agentId, turn)
        const query = lastUserText(payload.messages)
        if (query && query.length >= 4 && !service.isReady()) {
          // 输入时已经预热过；这里再给最多 6 秒，打字快的情况下也能赶上本轮。
          service.start().catch((error) => console.warn('[dsh-brain] warm-up failed:', error.message))
          const deadline = Date.now() + 6000
          while (!service.isReady() && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 300))
          }
        }
        if (query && query.length >= 4 && service.isReady()) {
          try {
            // 长消息会稀释向量：整段 + 结尾各查一次，合并去重
            const variants = query.length > 120 ? [query, query.slice(-200)] : [query]
            const merged = []
            const seen = new Set()
            for (const variant of variants) {
              try {
                const { hits: part } = await service.search(variant, config.topK, config.minScore)
                for (const hit of part ?? []) {
                  const key = hit.path + '|' + String(hit.text ?? '').slice(0, 40)
                  if (seen.has(key)) continue
                  seen.add(key)
                  merged.push(hit)
                }
              } catch {
                /* 单次失败不影响其他视角 */
              }
            }
            merged.sort((a, b) => b.score - a.score)
            const hits = merged.slice(0, config.topK)
            recallCache.set(agentId, { query, hits, turn, at: Date.now() })
            if (hits && hits.length) {
              // 同一篇笔记可能命中多个块，按笔记去重后再展示。
              const seen = new Set()
              const at = Date.now()
              lastHits = []
              const batchHits = []
              for (const hit of hits) {
                const rel = relToRoots(hit.path)
                if (seen.has(rel)) continue
                seen.add(rel)
                const entry = {
                  path: hit.path,
                  title: hit.title || hit.pathLabel || labelOf(hit.path),
                  rel,
                  score: hit.score,
                  at,
                  turn: Number(turn ?? 0),
                  snippet: String(hit.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
                }
                lastHits.push(entry)
                batchHits.push(entry)
              }
              if (batchHits.length) {
                recallHistory = [{ at, query: clip(query, 80), hits: batchHits }, ...recallHistory].slice(0, RECALL_KEEP)
                saveRecallHistory()
                recordPulses('user', batchHits, turn)
              }
            }
            if (recallCache.size > 64) {
              const oldest = [...recallCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
              if (oldest) recallCache.delete(oldest[0])
            }
          } catch (error) {
            console.warn('[dsh-brain] recall skipped:', error.message)
          }
        }
      }
      return next()
    }))

    track(ctx.on('system-prompt/assemble', async (assembly, context, next) => {
      // 用户关掉了第二大脑：不注入召回、不提概念场规则
      if (service.account?.disabled) return next()
      const out = await next()
      const scope = context?.scope
      const key = String(scope?.id ?? scope ?? '')
      // 与浮标、脉冲共用同一个来源：latestRecall 里有什么，就注入什么
      let cached = null
      if (latestRecall.hits.length && Date.now() - latestRecall.at < 60000) {
        cached = { query: latestRecall.query, hits: latestRecall.hits, at: latestRecall.at }
      }
      if (!cached) cached = recallCache.get(key) ?? null
      const conceptRules = {
        name: 'dsh-brain.concept',
        text: [
          '===== 引用记号 =====',
          '⟦1⟧⟦2⟧ 指本轮自动召回的片段；⟦c1⟧ 指概念场解释；',
          '⟦s1⟧ 指你自己调用 brain_search 检索到的结果（工具返回里已带编号）。',
          '三种记号都只能指真实存在的条目，没查过就不要标。',
          '===== 概念场用法 =====',
          '如果回复里要用到生僻、专业或难懂的概念（例如 RLHF、掩码自编码器、概念模型），',
          '并且需要用库里已有的解释把它讲清楚，就在思考阶段调用 brain_concept，参数是本轮要解释的概念名。',
          '工具只在概念场里按阈值 0.5 检索；没有命中就说明库里没有，不要编造。',
          '命中时会返回带编号 ⟦c1⟧、⟦c2⟧…… 的候选条目和原文。',
          '拿到候选后，先自己判断哪一条真正讲的是这个概念，再写一句「这条解释与被解释概念的关系」',
          '（60 字内，说清它补足了什么），然后调用 brain_concept 传入 relations 写回。',
          '卡片只显示这句关系说明；原文留在「查看全文」里。',
          '正文里引用其中某条解释时，在那句话末尾写 ⟦c1⟧（注意是 c 加数字），前端会渲染成角标，',
          '点开后显示该概念的已有解释；同一句最多一个，整条回复最多两个。',
          '如果概念场里没有对应解释，就不要编造，也不要标 ⟦c⟧。',
          '===== 概念场用法结束 =====',
        ].join('\n'),
      }
      const contexts = [...out.contexts, conceptRules]
      if (cached && cached.hits.length) {
        contexts.push({
          name: 'dsh-brain.recall',
          text: renderRecall(cached.query, cached.hits)
            + '\n\n（以上片段若不够，可随时调用 brain_search 主动检索；'
            + '引用它们时按上面的 ⟦n⟧ 规则标注。）',
        })
      }
      return { ...out, contexts }
    }))
  }

  ctx.effect(() => () => service.stop())
}

async function maybeBackupIfExists(file) {
  try {
    await stat(file)
  } catch {
    return
  }
  const when = stamp()
  await rename(file, `${file}.${when.full.replace(/:/g, '-')}.bak`)
}