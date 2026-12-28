// Live smoke test: two MQTT clients round-trip through a public broker.
// Usage: node scripts/mqtt-smoke.mjs [brokerUrl ...]
import mqtt from 'mqtt'
import { HttpsProxyAgent } from 'https-proxy-agent'

// Some CI/dev networks only allow egress via an HTTP proxy; browsers don't
// need this, but the Node smoke test does when https_proxy is set.
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY
const wsOptions = proxy ? { agent: new HttpsProxyAgent(proxy) } : undefined

const brokers = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt']

async function roundTrip(url) {
  const topic = `flip7/smoke/${Math.random().toString(36).slice(2, 12)}`
  const payload = `ping-${Date.now()}`
  const started = Date.now()
  const sub = mqtt.connect(url, { connectTimeout: 6000, reconnectPeriod: 0, clean: true, wsOptions })
  const pub = mqtt.connect(url, { connectTimeout: 6000, reconnectPeriod: 0, clean: true, wsOptions })
  try {
    await Promise.all([
      new Promise((res, rej) => { sub.once('connect', res); sub.once('error', rej) }),
      new Promise((res, rej) => { pub.once('connect', res); pub.once('error', rej) }),
    ])
    const received = new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('no message within 6s')), 6000)
      sub.on('message', (gotTopic, buf) => {
        if (gotTopic === topic && buf.toString() === payload) { clearTimeout(t); res() }
      })
    })
    await sub.subscribeAsync(topic, { qos: 1 })
    await pub.publishAsync(topic, payload, { qos: 1 })
    await received
    console.log(`OK   ${url}  round-trip ${Date.now() - started}ms  topic=${topic}`)
    return true
  } catch (err) {
    console.log(`FAIL ${url}  ${err.message}  after ${Date.now() - started}ms`)
    return false
  } finally {
    sub.end(true); pub.end(true)
  }
}

let ok = 0
for (const url of brokers) if (await roundTrip(url)) ok++
process.exit(ok > 0 ? 0 : 1)
