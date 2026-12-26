const { spawn } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')
const url = 'http://127.0.0.1:47651/'

async function online() {
  try {
    const r = await fetch(url + 'health', {
      signal: AbortSignal.timeout(3000),
      redirect: 'error',
    })
    if ((await r.text()) === 'codex-queue-v1') return true
    throw Error('Port 47651 is in use by another service')
  } catch (err) {
    if (err.cause?.code === 'ECONNREFUSED') return false
    throw err
  }
}

async function start({
  check = online,
  launch = () => require('../server'),
  wait = delay,
  open = () =>
    spawn('explorer.exe', [url], { stdio: 'ignore' }).on('error', () =>
      console.log('Open ' + url),
    ),
} = {}) {
  const active = await check()
  if (!active) launch()
  console.log('Keep this window open for local scheduling. Ctrl+C to exit.')
  open()
  if (active) {
    console.log('Existing queue online. Standing by to take over if it exits.')
    do {
      await wait(3000)
    } while (await check())
    launch()
  }
}

module.exports = { start }
if (require.main === module)
  start().catch((err) => {
    console.error(err.message)
    process.exitCode = 1
  })
