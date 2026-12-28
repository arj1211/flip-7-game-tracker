// Live smoke test: two MQTT clients round-trip through each public broker.
// Usage: node scripts/mqtt-smoke.mjs [brokerUrl ...]
// With no arguments it tests every broker the app is configured with
// (keep this list in sync with MQTT_BROKERS in src/game/mqttTransport.ts)
// and reports per-broker OK/FAIL + latency. Exit 0 if at least one works.
import mqtt from 'mqtt'
import { HttpsProxyAgent } from 'https-proxy-agent'

// Some CI/dev networks only allow egress via an HTTP proxy; browsers don't
// need this, but the Node smoke test does when https_proxy is set.
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY
const wsOptions = proxy ? { agent: new HttpsProxyAgent(proxy) } : undefined

const brokers = process.argv.slice(2).length
  ? process.argv.slice(2)
  : [
      'wss://iot.coreflux.cloud:443/mqtt',
      'wss://public:public@public.cloud.shiftr.io:443/mqtt',
      'wss://broker.emqx.io:8084/mqtt',
      'wss://broker.hivemq.com:8884/mqtt',
    ]

async function roundTrip(url) {
  const topic = `flip7/smoke/${Math.random().toString(36).slice(2, 12)}`
  const payload = `ping-${Date.now()}`
  const started = Date.now()
  const sub = mqtt.connect(url, { connectTimeout: 6000, reconnectPeriod: 0, clean: true, wsOptions })
  const pub = mqtt.connect(url, { connectTimeout: 6000, reconnectPeriod: 0, clean: true, wsOptions })
  // Some dead endpoints hang the socket without an error event; never let
  // one broker stall the whole run.
  const hardTimeout = new Promise((_, rej) =>
    setTimeout(() => rej(new Error('hard timeout after 15s')), 15000),
  )
  try {
    await Promise.race([
      hardTimeout,
      (async () => {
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
      })(),
    ])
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
