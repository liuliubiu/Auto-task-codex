#!/usr/bin/env node
const origin = 'http://127.0.0.1:47651'
async function main() {
  const [action, id] = process.argv.slice(2)
  let body
  if (action === 'enqueue') {
    let input = ''
    process.stdin.setEncoding('utf8')
    for await (const chunk of process.stdin) {
      input += chunk
      if (input.length > 500000) throw Error('输入过长')
    }
    body = JSON.parse(input.replace(/^\uFEFF/, ''))
  } else if (action === 'status' && /^[1-9]\d*$/.test(id)) {
    body = { id: Number(id) }
  } else
    throw Error(
      'Usage: node bin/queue.js enqueue < task.json | node bin/queue.js status ID',
    )
  const res = await fetch(origin + '/agent/' + action, {
    method: 'POST',
    headers: {
      Origin: origin,
      'X-Queue': '1',
      'Content-Type': 'application/json',
    },
    redirect: 'error',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  })
  const result = await res.json()
  if (!res.ok) throw Error(result.message)
  console.log(JSON.stringify(result))
}
main().catch((e) => {
  console.error(e.message === 'fetch failed' ? '本机队列未启动' : e.message)
  process.exitCode = 1
})
