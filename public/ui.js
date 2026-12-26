const $ = (id) => document.getElementById(id)
const date = (n) => new Date(n).toLocaleString('zh-CN', { hour12: false })
const el = (tag, text, cls) => {
  const e = document.createElement(tag)
  e.textContent = text
  if (cls) e.className = cls
  return e
}
let last = '',
  initial = true,
  base,
  threads = [],
  seq = 0,
  resetAt = 0
function countdown() {
  const seconds = Math.max(0, Math.ceil((resetAt - Date.now()) / 1000))
  countdown.textContent = !resetAt
    ? ''
    : seconds
      ? '距五小时重置 ' +
        [
          Math.floor(seconds / 3600),
          Math.floor(seconds / 60) % 60,
          seconds % 60,
        ]
          .map((v) => String(v).padStart(2, '0'))
          .join(':')
      : '等待额度更新'
}
setInterval(countdown, 1000)
async function api(action, data = {}) {
  const r = await fetch('/' + action, {
    method: 'POST',
    headers: { 'X-Queue': '1' },
    body: JSON.stringify(data),
  })
  const v = await r.json()
  if (!r.ok) throw Error(v.message)
  return v
}
function meter(title, w) {
  const s = el('section', ''),
    row = el('div', '', 'row'),
    bar = el('progress', '')
  row.append(el('b', title + '剩余'), el('strong', w.left + '%'))
  bar.max = 100
  bar.value = w.left
  s.append(row, bar, el('small', date(w.reset) + ' 重置'))
  return s
}
function record(t) {
  const a = el('article', ''),
    row = el('div', '', 'row')
  row.append(
    el(
      'b',
      '#' +
        t.id +
        '　' +
        {
          waiting: t.reason,
          running: '执行中',
          done: '执行完成',
          failed: '执行异常',
        }[t.status],
      t.status === 'failed' ? 'error' : '',
    ),
  )
  if (t.status !== 'running') {
    const b = el('button', t.status === 'waiting' ? '取消任务' : '删除记录')
    b.onclick = () => {
      if (confirm('确认' + b.textContent + '？')) update('remove', { id: t.id })
    }
    row.append(b)
  }
  a.append(
    row,
    el('pre', t.prompt),
    el(
      'small',
      (t.after ? date(t.after) + ' 后' : '有额度即执行') + ' · ' + t.cwd,
    ),
  )
  if (t.thread) a.append(el('small', '会话 ' + t.thread))
  if (t.result) {
    const d = el('details', '')
    d.append(el('summary', '查看输出'), el('pre', t.result))
    a.append(d)
  }
  return a
}
async function update(action = 'state', body) {
  const n = ++seq
  try {
    const s = await api(action, body)
    if (action === 'add') $('prompt').value = ''
    if (n !== seq) return
    if (initial) {
      base = s.cwd
      if (!$('cwd').value) $('cwd').value = base
      initial = false
    }
    const q = s.quota
    resetAt = q?.short.reset || 0
    countdown()
    $('notice').textContent =
      s.error ||
      (q
        ? (q.allowed ? '' : '当前不可执行 · ') + '上次查询 ' + date(q.at)
        : '正在更新额度…')
    $('notice').className = s.error ? 'error' : ''
    $('meters').replaceChildren(
      ...(q ? [meter('五小时额度', q.short), meter('周额度', q.week)] : []),
    )
    $('pause').textContent = s.paused ? '恢复队列' : '暂停队列'
    $('pause').onclick = () => update('pause', { value: !s.paused })
    const key = JSON.stringify(s.tasks)
    if (key !== last) {
      last = key
      $('list').replaceChildren(
        ...(s.tasks.length
          ? s.tasks.map(record)
          : [el('div', '还没有安排任务', 'empty')]),
      )
    }
  } catch (e) {
    $('notice').className = 'error'
    $('notice').textContent = '请求失败，请检查本地服务 · ' + e.message
    if (action !== 'state') alert(e.message)
  }
}
$('form').onsubmit = async (e) => {
  e.preventDefault()
  $('add').disabled = true
  await update('add', {
    thread: $('chat').value,
    cwd: $('cwd').value.trim(),
    mode: $('mode').value,
    prompt: $('prompt').value,
  })
  $('add').disabled = false
}
$('chat').onchange = () => {
  $('cwd').value =
    threads.find((t) => t.id === $('chat').value)?.cwd || base || ''
}
async function loadThreads() {
  try {
    threads = await api('threads')
    const old = $('chat').value
    $('chat').replaceChildren(
      new Option('新建会话', ''),
      ...threads.map((t) => new Option(t.title + ' · ' + t.id.slice(-6), t.id)),
    )
    $('chat').value = old
    $('threadError').textContent = ''
  } catch (e) {
    $('threadError').textContent = '无法读取历史会话 · ' + e.message
  }
}
$('refresh').onclick = async () => {
  $('refresh').disabled = true
  await Promise.all([update('refresh'), loadThreads()])
  $('refresh').disabled = false
}
update('refresh')
loadThreads()
setInterval(() => {
  if (!add.disabled && !refresh.disabled) update()
}, 5000)
