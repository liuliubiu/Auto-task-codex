const { test } = require('node:test')
const assert = require('node:assert/strict')
const c = require('../src/codex')
const now = Date.now()
const q = {
  account: 'a',
  at: now,
  allowed: true,
  short: { left: 90, reset: now + 10000 },
  week: { left: 10, reset: now + 20000 },
}
const t = { account: 'a', after: now }
test('执行条件', () => {
  assert.equal(c.decision(t, q, now), '可执行')
  assert.equal(c.decision({ ...t, after: now + 100 }, q, now), '等待五小时重置')
  for (const change of [
    { allowed: false },
    { at: now - 61000 },
    { account: 'b' },
    { short: { ...q.short, left: 0 } },
    { short: { ...q.short, reset: now } },
    { week: { ...q.week, left: 0 } },
  ])
    assert.notEqual(c.decision(t, { ...q, ...change }, now), '可执行')
  assert.throws(() =>
    c.normalize({ accountId: 'a', rateLimits: { limitId: 'codex' } }),
  )
})

const { createQueue } = require('../src/queue')
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os')
function setup(ctx) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-'))
  const env = { time: now, quota: q, runs: [], reads: 0 }
  const client = {
    async rpc() {
      env.reads++
      return env.quota
    },
    normalize(data) {
      return { ...data, at: env.time }
    },
    async execute(t) {
      env.runs.push(t.id)
      return { status: 'done', thread: t.thread, result: 'ok' }
    },
  }
  env.open = () => createQueue(dir, client, () => env.time)
  env.queue = env.open()
  ctx.after(() => {
    env.queue.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return env
}
const job = { prompt: '模拟任务', cwd: __dirname, mode: 'reset' }
test('模拟重置、暂停和串行执行', async (ctx) => {
  const env = setup(ctx)
  const { api, tick } = env.queue
  env.quota = { ...q, short: { left: 0, reset: now + 1000 } }
  await api('/add', job)
  await api('/add', job)
  await tick()
  assert.deepEqual(env.runs, [])
  await api('/pause', { value: true })
  env.time = now + 5100
  await tick()
  assert.deepEqual(env.runs, [])
  await api('/pause', { value: false })
  env.quota = { ...q, week: { ...q.week, left: 0 } }
  await tick()
  assert.deepEqual(env.runs, [])
  env.quota = q
  await api('/pause', { value: false })
  await Promise.all([tick(), tick()])
  assert.deepEqual(env.runs, [1])
  const before = env.reads
  await tick()
  await tick()
  assert.ok(env.reads > before)
  assert.deepEqual(env.runs, [1, 2])
  assert.ok((await api('/state')).tasks.every((t) => t.status === 'done'))
})
test('Agent 并发提交与跨重启去重', async (ctx) => {
  const env = setup(ctx)
  const submit = (data) =>
    env.queue.api('/agent/enqueue', { ...job, key: 'demo', ...data })
  const [one, two] = await Promise.all([submit(), submit()])
  assert.equal(one.id, two.id)
  assert.notEqual(one.duplicate, two.duplicate)
  await env.queue.api('/pause', { value: true })
  env.queue.close()
  env.queue = env.open()
  assert.equal((await submit()).duplicate, true)
  assert.equal((await env.queue.api('/state')).paused, true)
  await assert.rejects(submit({ prompt: '其他' }))
  await assert.rejects(submit({ key: '' }))
  await env.queue.api('/remove', { id: one.id })
  await assert.rejects(submit())
})
test('到期自动复查并在服务器更新后执行', async (ctx) => {
  const env = setup(ctx)
  const { api, tick } = env.queue
  await api('/add', job)
  await tick()
  env.time = now + 13000
  await tick()
  assert.deepEqual(env.runs, [])
  env.quota = {
    ...q,
    short: { left: 100, reset: now + 999999 },
    week: { left: 10, reset: now + 999999 },
  }
  env.time += 21000
  await tick()
  assert.deepEqual(env.runs, [1])
})

test('Windows 启动器仅在旧服务退出后接管', async () => {
  const { start } = require('../bin/start-windows')
  for (const states of [[true, true, false], [false]]) {
    const events = []
    const expected = states[0]
      ? ['open', 3000, 3000, 'launch']
      : ['launch', 'open']
    await start({
      check: async () => states.shift(),
      launch: () => events.push('launch'),
      wait: async (ms) => events.push(ms),
      open: () => events.push('open'),
    })
    assert.deepEqual(events, expected)
  }
})
