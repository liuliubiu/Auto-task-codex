const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { createHash } = require('node:crypto')
function executable() {
  if (process.env.CODEX_BIN) return process.env.CODEX_BIN
  if (process.platform !== 'win32') return 'codex'
  const dir = path.join(
    process.env.LOCALAPPDATA || require('node:os').homedir(),
    'OpenAI/Codex/bin',
  )
  if (fs.existsSync(dir)) {
    const files = fs
      .readdirSync(dir)
      .map((d) => path.join(dir, d, 'codex.exe'))
      .filter((f) => fs.existsSync(f))
    if (files.length)
      return files.sort(
        (a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs,
      )[0]
  }
  return 'codex.exe'
}
function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(executable(), ['app-server'], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const timer = setTimeout(() => end(new Error('Codex 查询超时')), 45000)
    function end(err, data) {
      clearTimeout(timer)
      if (err) reject(err)
      else resolve(data)
      p.kill()
    }
    p.on('error', end)
    p.stdin.on('error', end)
    p.on('exit', () => end(new Error('Codex 服务退出，请检查登录状态')))
    function send(method, id, params) {
      p.stdin.write(JSON.stringify({ method, id, params }) + '\n')
    }
    readline.createInterface({ input: p.stdout }).on('line', (line) => {
      let r
      try {
        r = JSON.parse(line)
      } catch {
        return
      }
      if (r.id !== 1 && r.id !== 2) return
      if (r.error) return end(new Error(r.error.message))
      if (r.id === 2) return end(null, r.result)
      send('initialized')
      send(method, 2, params)
    })
    send('initialize', 1, {
      clientInfo: { name: 'local_queue', version: '1.0' },
    })
  })
}
function normalize(r) {
  const l = r.rateLimitsByLimitId?.codex ?? r.rateLimits
  function windowOf(mins) {
    const w = [l?.primary, l?.secondary].find(
      (x) => x?.windowDurationMins === mins,
    )
    if (
      !Number.isFinite(w?.usedPercent) ||
      w.usedPercent < 0 ||
      !Number.isSafeInteger(w.resetsAt) ||
      w.resetsAt <= 0
    )
      throw Error('额度窗口数据不完整，已暂停派发')
    return { left: Math.max(0, 100 - w.usedPercent), reset: w.resetsAt * 1000 }
  }
  if (!r.accountId || l?.limitId !== 'codex')
    throw Error('无法识别 Codex 账户或额度')
  return {
    short: windowOf(300),
    week: windowOf(10080),
    allowed:
      r.ordinaryUsageAllowed === true &&
      !l.spendControlReached &&
      !l.rateLimitReachedType,
    account: createHash('sha256').update(r.accountId).digest('hex'),
    at: Date.now(),
  }
}
function decision(t, q, now) {
  if (!q || now - q.at > 60000 || now < q.at) return '等待最新额度'
  if (t.account !== q.account) return '登录账户已变更'
  if (t.after > now) return '等待五小时重置'
  if (q.short.reset <= now || q.week.reset <= now) return '等待服务端更新'
  if (!q.week.left) return '等待周额度'
  if (!q.short.left) return '等待五小时额度'
  if (!q.allowed) return '账户暂不可用'
  return '可执行'
}
function execute(t) {
  return new Promise((resolve) => {
    const args = [
      'exec',
      '--sandbox',
      'workspace-write',
      '-c',
      'approval_policy="never"',
    ]
    if (t.thread) args.push('resume')
    args.push('--skip-git-repo-check', '--json')
    if (t.thread) args.push(t.thread)
    args.push('-')
    const p = spawn(executable(), args, { cwd: t.cwd, windowsHide: true })
    let result = '',
      error = '',
      stderr = '',
      done = false,
      thread = t.thread
    p.on('error', (e) =>
      resolve({ status: 'failed', result: e.message, thread }),
    )
    p.stderr.on('data', (d) => (stderr = (stderr + d).slice(-3000)))
    readline.createInterface({ input: p.stdout }).on('line', (line) => {
      let e
      try {
        e = JSON.parse(line)
      } catch {
        return
      }
      if (e.type === 'thread.started') thread = e.thread_id
      if (e.type === 'item.completed' && e.item?.type === 'agent_message')
        result = e.item.text
      if (e.type === 'turn.completed') done = true
      if (e.type === 'turn.failed' || e.type === 'error')
        error = e.error?.message || e.message
    })
    p.stdin.on('error', (e) => (error = e.message))
    p.stdin.end(t.prompt)
    p.on('close', (code) => {
      const ok = code === 0 && done
      resolve({
        status: ok ? 'done' : 'failed',
        thread,
        result: ok
          ? result
          : [result, error || stderr || '未收到完成事件']
              .filter(Boolean)
              .join('\n'),
      })
    })
  })
}
module.exports = { rpc, normalize, decision, execute }
