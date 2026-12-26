const { DatabaseSync } = require('node:sqlite')
const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const { decision } = require('./codex')

function createQueue(dir, client, clock = Date.now) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(dir, 'tasks.db'))
  db.exec(
    "CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,prompt TEXT,cwd TEXT,thread TEXT,after INTEGER,account TEXT,status TEXT,result TEXT); UPDATE tasks SET status='failed',result='服务中断，请检查实际进度' WHERE status='running'",
  )
  db.exec(
    'CREATE TABLE IF NOT EXISTS requests(key TEXT PRIMARY KEY,digest TEXT NOT NULL,task INTEGER NOT NULL)',
  )
  let paused = !!db.prepare('PRAGMA user_version').get().user_version
  let q,
    error = '',
    next = 0,
    busy = false,
    refreshing
  const all = () => db.prepare('SELECT * FROM tasks ORDER BY id DESC').all()
  const pending = () =>
    db.prepare("SELECT * FROM tasks WHERE status='waiting' ORDER BY id").all()
  function refresh() {
    if (!refreshing)
      refreshing = client
        .rpc('account/rateLimits/read')
        .then(client.normalize)
        .then((value) => {
          q = value
          error = ''
        })
        .catch((e) => {
          q = null
          error = e.message
        })
        .finally(() => {
          refreshing = null
          next = clock() + (q ? 300000 : 60000)
          if (q)
            for (const w of [q.short, q.week])
              next = Math.min(next, Math.max(clock() + 20000, w.reset + 3000))
        })
    return refreshing
  }
  async function tick() {
    if (busy || paused) return
    const now = clock()
    const jobs = pending()
    if (!jobs.length) return
    if (
      now < next &&
      (!q ||
        !jobs.some(
          (t) =>
            t.account === q.account &&
            t.after &&
            t.after + 3000 <= now &&
            t.after >= q.at,
        ))
    )
      return
    busy = true
    try {
      await refresh()
      if (!q || paused) return
      const t = pending().find((t) => decision(t, q, clock()) === '可执行')
      if (!t) return
      db.prepare("UPDATE tasks SET status='running' WHERE id=?").run(t.id)
      let out
      try {
        out = await client.execute(t)
      } catch (e) {
        out = { status: 'failed', result: e.message, thread: t.thread }
      }
      db.prepare('UPDATE tasks SET status=?,result=?,thread=? WHERE id=?').run(
        out.status,
        out.result,
        out.thread,
        t.id,
      )
      q = null
      next = 0
      if (!pending().length) await refresh()
    } finally {
      busy = false
    }
  }
  function state() {
    return {
      quota: q && {
        short: q.short,
        week: q.week,
        at: q.at,
        allowed: q.allowed,
      },
      error,
      paused,
      cwd: path.resolve(__dirname, '..'),
      tasks: all().map(({ account, ...t }) => ({
        ...t,
        reason:
          t.status === 'waiting'
            ? paused
              ? '队列已暂停'
              : decision({ ...t, account }, q, clock())
            : '',
      })),
    }
  }
  async function enqueue({ prompt, cwd, thread = '', mode = 'reset', key }) {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 60000)
      throw Error('请输入 1 至 60000 字的任务')
    if (!['available', 'reset'].includes(mode)) throw Error('无效的调度模式')
    if (
      typeof thread !== 'string' ||
      (thread && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(thread))
    )
      throw Error('会话 ID 无效')
    if (
      key !== undefined &&
      (typeof key !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(key))
    )
      throw Error('请求标识无效')
    const digest = createHash('sha256')
      .update(JSON.stringify([prompt, cwd, thread, mode]))
      .digest('hex')
    function existing() {
      if (!key) return
      const record = db.prepare('SELECT * FROM requests WHERE key=?').get(key)
      if (!record) return
      if (record.digest !== digest) throw Error('此请求标识已用于不同任务')
      const prior = db
        .prepare('SELECT id,status,after FROM tasks WHERE id=?')
        .get(record.task)
      if (!prior) throw Error('此请求对应的任务已删除或取消')
      return { ...prior, duplicate: true }
    }
    const prior = existing()
    if (prior) return prior
    if (!path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory())
      throw Error('请填写有效的项目绝对路径')
    if (!q || clock() - q.at > 60000 || q.short.reset <= clock())
      await refresh()
    if (!q) throw Error(error)
    const after = mode === 'available' ? 0 : q.short.reset
    if (after && after <= clock()) throw Error('重置时间尚未更新，请稍后再试')
    // Another request may have arrived while the quota query was pending.
    const concurrent = existing()
    if (concurrent) return concurrent
    db.exec('BEGIN IMMEDIATE')
    try {
      const { lastInsertRowid: id } = db
        .prepare(
          "INSERT INTO tasks(prompt,cwd,thread,after,account,status) VALUES(?,?,?,?,?,'waiting')",
        )
        .run(prompt, cwd, thread, after, q.account)
      if (key)
        db.prepare('INSERT INTO requests VALUES(?,?,?)').run(key, digest, id)
      db.exec('COMMIT')
      next = 0
      return { id, status: 'waiting', after, duplicate: false }
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  async function api(url, b) {
    switch (url) {
      case '/threads':
        return (await client.rpc('thread/list', { limit: 100 })).data.map(
          (t) => ({
            id: t.id,
            cwd: t.cwd,
            title: (t.name || t.preview || t.id).slice(0, 70),
          }),
        )
      case '/refresh':
        await refresh()
        if (!busy && pending().length) next = 0
        break
      case '/pause':
        paused = !!b.value
        db.exec('PRAGMA user_version=' + (paused ? 1 : 0))
        next = 0
        break
      case '/remove':
        db.prepare("DELETE FROM tasks WHERE id=? AND status!='running'").run(
          b.id,
        )
        break
      case '/add':
        await enqueue(b)
        break
      case '/agent/enqueue':
        if (!b.key) throw Error('请指定唯一请求标识 key')
        return enqueue(b)
      case '/agent/status':
        return (
          db
            .prepare('SELECT id,status,after FROM tasks WHERE id=?')
            .get(b.id) || { status: 'missing' }
        )
      case '/state':
        if (!busy && clock() >= next && (paused || !pending().length))
          await refresh()
        break
      default:
        throw Error('未知请求')
    }
    return state()
  }
  return { api, tick, close: () => db.close() }
}
module.exports = { createQueue }
