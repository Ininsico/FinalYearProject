import { useEffect, useMemo, useState } from "react"

/**
 * Force-directed concept graph, hand-rolled.
 *
 * The project has no graph library, so this runs a deterministic
 * Fruchterman–Reingold simulation for a fixed number of ticks inside a `useMemo`.
 * Deterministic matters: the same data always produces the same layout on every
 * mount, which keeps screenshots, reviews and debugging stable, and means there is
 * no animation loop to disable under reduced motion.
 */

const WIDTH = 900
const HEIGHT = 460
const TICKS = 450
// Minimum centre-to-centre distance. Without a hard floor the simulation settles
// with overlapping nodes, and their labels become unreadable.
const MIN_SEPARATION = 34

const FALLBACK = {
  accent: "#6367FF",
  accentInk: "#4B4FE0",
  accentSoft: "#EDEDFF",
  ink: "#433f39",
  ink500: "#8c877f",
  line: "#e2dfd8",
  paper: "#fbf9f5",
}

function readColors() {
  if (typeof window === "undefined") return FALLBACK
  const style = getComputedStyle(document.documentElement)
  const read = (name, fallback) => style.getPropertyValue(name).trim() || fallback
  return {
    accent: read("--color-accent", FALLBACK.accent),
    accentInk: read("--color-accent-ink", FALLBACK.accentInk),
    accentSoft: read("--color-accent-soft", FALLBACK.accentSoft),
    ink: read("--color-ink-900", FALLBACK.ink),
    ink500: read("--color-ink-500", FALLBACK.ink500),
    line: read("--color-line", FALLBACK.line),
    paper: read("--color-paper", FALLBACK.paper),
  }
}

/** Stable pseudo-random from a string, so seeding never depends on Math.random. */
function hashSeed(text) {
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0) / 4294967295
}

/**
 * Lay out nodes. Charge attracts nothing (repulsion), edges pull, and a weak
 * gravity term keeps disconnected islands from drifting to the corners.
 */
function layout({ nodes, edges }) {
  if (!nodes.length) return { positions: new Map(), radius: 8 }

  const positions = new Map()
  const velocity = new Map()
  const radius = Math.min(WIDTH, HEIGHT) * 0.34

  nodes.forEach((node, index) => {
    const angle = (index / nodes.length) * Math.PI * 2
    const jitter = hashSeed(node.id)
    const distance = radius * (0.35 + jitter * 0.65)
    positions.set(node.id, {
      x: WIDTH / 2 + Math.cos(angle) * distance,
      y: HEIGHT / 2 + Math.sin(angle) * distance,
    })
    velocity.set(node.id, { x: 0, y: 0 })
  })

  const ids = new Set(nodes.map((node) => node.id))
  const links = edges.filter((edge) => ids.has(edge.from) && ids.has(edge.to))

  const k = Math.sqrt((WIDTH * HEIGHT) / Math.max(1, nodes.length))
  const temperatureStart = WIDTH / 8

  for (let tick = 0; tick < TICKS; tick += 1) {
    const temperature = temperatureStart * (1 - tick / TICKS)
    const displacement = new Map(nodes.map((node) => [node.id, { x: 0, y: 0 }]))

    // Repulsion between every pair.
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = positions.get(nodes[i].id)
        const b = positions.get(nodes[j].id)
        let dx = a.x - b.x
        let dy = a.y - b.y
        let distance = Math.hypot(dx, dy) || 0.01
        const force = (k * k) / distance
        dx = (dx / distance) * force
        dy = (dy / distance) * force
        displacement.get(nodes[i].id).x += dx
        displacement.get(nodes[i].id).y += dy
        displacement.get(nodes[j].id).x -= dx
        displacement.get(nodes[j].id).y -= dy
      }
    }

    // Attraction along edges.
    for (const edge of links) {
      const a = positions.get(edge.from)
      const b = positions.get(edge.to)
      if (!a || !b) continue
      let dx = a.x - b.x
      let dy = a.y - b.y
      const distance = Math.hypot(dx, dy) || 0.01
      const force = (distance * distance) / k
      dx = (dx / distance) * force
      dy = (dy / distance) * force
      displacement.get(edge.from).x -= dx
      displacement.get(edge.from).y -= dy
      displacement.get(edge.to).x += dx
      displacement.get(edge.to).y += dy
    }

    // Weak gravity toward the centre keeps isolated nodes on screen.
    for (const node of nodes) {
      const point = positions.get(node.id)
      const delta = displacement.get(node.id)
      delta.x += (WIDTH / 2 - point.x) * 0.012
      delta.y += (HEIGHT / 2 - point.y) * 0.012

      const length = Math.hypot(delta.x, delta.y) || 1
      const limited = Math.min(length, temperature) / length
      point.x = Math.min(WIDTH - 30, Math.max(30, point.x + delta.x * limited))
      point.y = Math.min(HEIGHT - 24, Math.max(24, point.y + delta.y * limited))
    }

    // Hard separation pass. Repulsion alone converges to a soft equilibrium that
    // still permits overlaps, so enforce a floor by pushing colliding pairs apart.
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = positions.get(nodes[i].id)
        const b = positions.get(nodes[j].id)
        let dx = b.x - a.x
        let dy = b.y - a.y
        let distance = Math.hypot(dx, dy)

        if (distance >= MIN_SEPARATION) continue

        // Coincident nodes have no direction to separate along; derive one from
        // the pair index so the result stays deterministic.
        if (distance < 0.01) {
          const angle = ((i + j) % 12) / 12 * Math.PI * 2
          dx = Math.cos(angle)
          dy = Math.sin(angle)
          distance = 1
        }

        const push = (MIN_SEPARATION - distance) / 2 + 0.5
        const ux = (dx / distance) * push
        const uy = (dy / distance) * push

        a.x = Math.min(WIDTH - 30, Math.max(30, a.x - ux))
        a.y = Math.min(HEIGHT - 24, Math.max(24, a.y - uy))
        b.x = Math.min(WIDTH - 30, Math.max(30, b.x + ux))
        b.y = Math.min(HEIGHT - 24, Math.max(24, b.y + uy))
      }
    }
  }

  return { positions, radius }
}

const truncate = (text, limit = 18) => {
  const value = String(text ?? "")
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

export default function GraphCanvas({ nodes = [], edges = [], selectedId, onSelect, emptyLabel = "No concepts yet." }) {
  const [colors, setColors] = useState(FALLBACK)

  useEffect(() => {
    setColors(readColors())
  }, [])

  const { positions } = useMemo(() => layout({ nodes, edges }), [nodes, edges])

  if (!nodes.length) {
    return (
      <div className="flex h-[320px] items-center justify-center border border-dashed border-line-2">
        <p className="text-step--1 text-ink-500">{emptyLabel}</p>
      </div>
    )
  }

  const byId = new Map(nodes.map((node) => [node.id, node]))
  const maxSources = Math.max(1, ...nodes.map((node) => node.sourceCount ?? 1))
  const nodeRadius = (node) => 6 + Math.min(9, ((node.sourceCount ?? 1) / maxSources) * 9)

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className="h-[420px] w-full"
      role="img"
      aria-label={`Knowledge graph with ${nodes.length} concepts and ${edges.length} relationships`}
    >
      <g>
        {edges.map((edge) => {
          const a = positions.get(edge.from)
          const b = positions.get(edge.to)
          if (!a || !b) return null
          const emphasises = selectedId && (edge.from === selectedId || edge.to === selectedId)
          return (
            <line
              key={edge.id}
              x1={a.x}
              y1={a.y}
              x2={b.x}
              y2={b.y}
              stroke={emphasises ? colors.accentInk : colors.line}
              strokeWidth={emphasises ? 1.6 : Math.min(2.4, 0.8 + (edge.weight ?? 1) * 0.3)}
              strokeOpacity={emphasises ? 0.9 : 0.55}
            />
          )
        })}
      </g>

      <g>
        {nodes.map((node) => {
          const point = positions.get(node.id)
          if (!point) return null
          const selected = node.id === selectedId
          const linked =
            selectedId &&
            edges.some(
              (edge) =>
                (edge.from === selectedId && edge.to === node.id) ||
                (edge.to === selectedId && edge.from === node.id)
            )
          const dim = Boolean(selectedId) && !selected && !linked

          return (
            <g
              key={node.id}
              transform={`translate(${point.x} ${point.y})`}
              onClick={() => onSelect?.(node.id)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault()
                  onSelect?.(node.id)
                }
              }}
              tabIndex={0}
              role="button"
              aria-label={`${node.label}, ${node.sourceCount ?? 0} sources`}
              className="cursor-pointer outline-none focus-visible:opacity-100"
              opacity={dim ? 0.28 : 1}
            >
              <circle
                r={nodeRadius(node)}
                fill={selected ? colors.accent : colors.accentSoft}
                stroke={selected ? colors.accentInk : colors.accentInk}
                strokeWidth={selected ? 2.4 : 1.2}
              />
              <text
                y={nodeRadius(node) + 11}
                textAnchor="middle"
                fontSize="9"
                fill={selected ? colors.ink : colors.ink500}
                style={{ pointerEvents: "none", fontWeight: selected ? 600 : 400 }}
              >
                {truncate(node.label)}
              </text>
            </g>
          )
        })}
      </g>
    </svg>
  )
}
