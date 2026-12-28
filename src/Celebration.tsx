import { useEffect, useRef } from 'react'

const CONFETTI_COLORS = ['#e4572e', '#2e86ab', '#f2b134', '#7fb069', '#9b5de5', '#ef476f', '#06d6a0']
const FIREWORK_COLORS = ['#ffd166', '#ef476f', '#06d6a0', '#4cc9f0', '#f2b134', '#ff70a6']

interface Confetti {
  x: number
  y: number
  vx: number
  vy: number
  size: number
  color: string
  rotation: number
  spin: number
}

interface Spark {
  x: number
  y: number
  vx: number
  vy: number
  life: number
  color: string
}

interface Rocket {
  x: number
  y: number
  vy: number
  targetY: number
  color: string
}

function random(min: number, max: number): number {
  return min + Math.random() * (max - min)
}

/**
 * Canvas celebration layer: confetti showers down and blasts in from both
 * sides while fireworks launch and burst overhead. Intense for the first
 * few seconds, then settles into an occasional firework. Changing `burstKey`
 * replays the show. Renders nothing animated under prefers-reduced-motion.
 */
export default function Celebration({ burstKey }: { burstKey: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let width = 0
    let height = 0
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = rect.width
      height = rect.height
      canvas.width = Math.max(1, Math.round(width * dpr))
      canvas.height = Math.max(1, Math.round(height * dpr))
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)

    const confetti: Confetti[] = []
    const sparks: Spark[] = []
    const rockets: Rocket[] = []
    const startedAt = performance.now()
    let lastFirework = 0
    let frame = 0

    const spawnConfetti = (count: number, fromSide: 'left' | 'right' | 'top') => {
      for (let i = 0; i < count; i++) {
        const base: Confetti = {
          x: random(0, width),
          y: random(-height * 0.3, -10),
          vx: random(-0.6, 0.6),
          vy: random(1.2, 3),
          size: random(5, 10),
          color: CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)],
          rotation: random(0, Math.PI * 2),
          spin: random(-0.15, 0.15),
        }
        if (fromSide === 'left') {
          base.x = -10
          base.y = random(height * 0.4, height)
          base.vx = random(3, 7)
          base.vy = random(-6, -2)
        } else if (fromSide === 'right') {
          base.x = width + 10
          base.y = random(height * 0.4, height)
          base.vx = random(-7, -3)
          base.vy = random(-6, -2)
        }
        confetti.push(base)
      }
    }

    const launchFirework = () => {
      rockets.push({
        x: random(width * 0.12, width * 0.88),
        y: height + 6,
        vy: random(-9.5, -7),
        targetY: random(height * 0.12, height * 0.45),
        color: FIREWORK_COLORS[Math.floor(Math.random() * FIREWORK_COLORS.length)],
      })
    }

    spawnConfetti(140, 'top')
    spawnConfetti(50, 'left')
    spawnConfetti(50, 'right')
    launchFirework()
    launchFirework()

    const tick = (now: number) => {
      const elapsed = now - startedAt
      ctx.clearRect(0, 0, width, height)

      // Confetti rain for the first seconds, then let it settle.
      if (elapsed < 3500 && Math.random() < 0.55) spawnConfetti(3, 'top')

      for (let i = confetti.length - 1; i >= 0; i--) {
        const piece = confetti[i]
        piece.vy += 0.045
        piece.vx *= 0.99
        piece.x += piece.vx + Math.sin((now + i * 40) / 320) * 0.7
        piece.y += piece.vy
        piece.rotation += piece.spin
        if (piece.y > height + 16) {
          confetti.splice(i, 1)
          continue
        }
        ctx.save()
        ctx.translate(piece.x, piece.y)
        ctx.rotate(piece.rotation)
        ctx.fillStyle = piece.color
        ctx.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2)
        ctx.restore()
      }

      // Fireworks: frequent at first, occasional once things settle.
      const fireworkEvery = elapsed < 5000 ? 550 : 2600
      if (now - lastFirework > fireworkEvery) {
        launchFirework()
        lastFirework = now
      }

      for (let i = rockets.length - 1; i >= 0; i--) {
        const rocket = rockets[i]
        rocket.y += rocket.vy
        rocket.vy += 0.09
        ctx.fillStyle = rocket.color
        ctx.beginPath()
        ctx.arc(rocket.x, rocket.y, 2.2, 0, Math.PI * 2)
        ctx.fill()
        if (rocket.y <= rocket.targetY || rocket.vy >= -1) {
          rockets.splice(i, 1)
          for (let s = 0; s < 56; s++) {
            const angle = (s / 56) * Math.PI * 2 + random(-0.04, 0.04)
            const speed = random(1.4, 3.8)
            sparks.push({
              x: rocket.x,
              y: rocket.y,
              vx: Math.cos(angle) * speed,
              vy: Math.sin(angle) * speed,
              life: 1,
              color: rocket.color,
            })
          }
        }
      }

      for (let i = sparks.length - 1; i >= 0; i--) {
        const spark = sparks[i]
        spark.vy += 0.035
        spark.vx *= 0.985
        spark.vy *= 0.985
        spark.x += spark.vx
        spark.y += spark.vy
        spark.life -= 0.012
        if (spark.life <= 0) {
          sparks.splice(i, 1)
          continue
        }
        ctx.globalAlpha = Math.max(0, spark.life)
        ctx.fillStyle = spark.color
        ctx.beginPath()
        ctx.arc(spark.x, spark.y, 2, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1

      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [burstKey])

  return <canvas ref={canvasRef} className="celebration-canvas" aria-hidden="true" />
}
