// 最小 CDP 驱动：用 Node 22 自带 WebSocket 连接 Chromium 远程调试端口。
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

export function launchChromium({ width = 390, height = 844 } = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'lab-cdp-'))
  const port = 9333 + Math.floor(Math.random() * 200)
  const bin = process.env.CHROMIUM_BIN || '/usr/bin/chromium'
  const child = spawn(
    bin,
    [
      '--headless=new',
      `--remote-debugging-port=${port}`,
      `--window-size=${width},${height}`,
      `--user-data-dir=${userData}`,
      '--no-sandbox',
      '--disable-gpu',
      '--hide-scrollbars=false',
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  child.stderr.on('data', () => {})
  return { child, port, userData, async close() { child.kill('SIGKILL'); await sleep(150); rmSync(userData, { recursive: true, force: true }) } }
}

async function getPageTarget(port) {
  for (let i = 0; i < 50; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`)
      const targets = await res.json()
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
      if (page) return page
    } catch { /* 浏览器尚未就绪 */ }
    await sleep(100)
  }
  throw new Error('CDP 目标未就绪')
}

export async function connectPage(port, { width = 390, height = 844 } = {}) {
  const target = await getPageTarget(port)
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true })
    ws.addEventListener('error', reject, { once: true })
  })
  let nextId = 1
  const pending = new Map()
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`))
      else resolve(msg.result)
    }
  })
  function send(method, params = {}) {
    const id = nextId += 1
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  })
  return {
    send,
    async navigate(url) {
      await send('Page.navigate', { url })
      await sleep(400)
    },
    async evaluate(expression) {
      const result = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      })
      if (result.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text)
      }
      return result.result.value
    },
    async screenshot(path) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      const { writeFileSync } = await import('node:fs')
      writeFileSync(path, Buffer.from(data, 'base64'))
    },
    close() { ws.close() },
  }
}
