const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const http = require('node:http')
const { createQueue } = require('./src/queue')
const addr = '127.0.0.1:47651'
const dir = path.join(
  process.platform === 'win32'
    ? process.env.LOCALAPPDATA
    : process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'),
  'CodexTaskQueue',
)
let queue
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  )
  if (req.headers.host !== addr) {
    res.writeHead(403)
    return res.end()
  }
  if (req.method === 'GET' && req.url === '/health') {
    res.end('codex-queue-v1')
    return
  }
  if (req.method === 'GET' && ['/', '/ui.js', '/style.css'].includes(req.url)) {
    res.setHeader(
      'Content-Type',
      {
        '/': 'text/html',
        '/ui.js': 'text/javascript',
        '/style.css': 'text/css',
      }[req.url] + '; charset=utf-8',
    )
    return res.end(
      fs.readFileSync(
        path.join(
          __dirname,
          'public',
          req.url === '/' ? 'index.html' : req.url.slice(1),
        ),
      ),
    )
  }
  if (
    req.method !== 'POST' ||
    req.headers.origin !== 'http://' + addr ||
    req.headers['x-queue'] !== '1'
  ) {
    res.writeHead(403)
    return res.end()
  }
  res.setHeader('Content-Type', 'application/json')
  try {
    let data = ''
    req.setEncoding('utf8')
    for await (const chunk of req) {
      data += chunk
      if (data.length > 500000) throw Error('内容太长')
    }
    res.end(JSON.stringify(await queue.api(req.url, JSON.parse(data))))
  } catch (e) {
    res.writeHead(400)
    res.end(JSON.stringify({ message: e.message }))
  }
})
server.listen(47651, '127.0.0.1', () => {
  queue = createQueue(dir, require('./src/codex'))
  setInterval(() => queue.tick().catch((e) => console.error(e.message)), 1000)
  console.log('http://' + addr)
})
server.on('error', (e) => {
  console.error(
    e.code === 'EADDRINUSE'
      ? '端口已被占用，请检查是否已有队列运行'
      : e.message,
  )
  process.exitCode = 1
})
