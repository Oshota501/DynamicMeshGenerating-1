/**
 * Example: balls on a wavy floor. The floor is a `DynamicMeshGenerator` height field drawn on the
 * GPU; `DynamicMeshCollider.fromMesh()` evaluates the same height field on the CPU and reports
 * sphere contacts (point, normal, penetration, surface velocity). The page runs its own fixed time
 * step physics in `simulation.ts`: gravity, bounces, rolling friction and ball to ball collisions.
 *
 * Click the floor to drop a ball there; press R to drop a new batch.
 */
import { color, mix, normalLocal, positionLocal, sign, step, vec3 } from 'three/tsl'
import {
  DirectionalLight,
  Fog,
  Mesh,
  MeshStandardNodeMaterial,
  Plane,
  Raycaster,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three/webgpu'
import { DynamicMeshCollider, DynamicMeshGenerator } from 'dynamic-mesh-generating'
import { installCapture } from '../capture.js'
import { createExample, frozenTime, showMessage } from '../common.js'
import { FLOOR_SIZE, floorProfile, floorSurface, random } from './floor.js'
import { BallSimulation, createBall, type Ball } from './simulation.js'

/** Most balls on the floor; the oldest is removed when a new one would exceed it. */
const MAX_BALLS = 48
/** Balls dropped at start and with R. */
const BATCH = 18
/** Ball colours. */
const COLORS = [0xe8505b, 0xf9d56e, 0x14b1ab, 0xf3ecc2, 0x7a77ff, 0xff9f43]

/** Builds the scene and starts the frame loop. */
async function main(): Promise<void> {
  const { renderer, scene, camera } = await createExample(new Vector3(7.5, 8.5, 10), new Vector3(0, -0.5, 0))
  scene.fog = new Fog(0xbfd9ea, 22, 48)
  const sun = scene.children.find((c): c is DirectionalLight => c instanceof DirectionalLight)
  sun?.position.set(-5, 9, 4)

  const floor = new DynamicMeshGenerator({ renderer, surface: floorSurface, profile: floorProfile, color: 0x3f8f9e })
  floor.material.roughness = 0.55
  // Darker in the troughs, lighter on the crests and the rim, using the library's own height function.
  const { height } = floor.sampleHeight(positionLocal.x, positionLocal.z)
  floor.material.colorNode = mix(color(0x1f5f73), color(0x9fd6c8), height.add(0.6).div(1.8).clamp(0, 1))
  scene.add(floor)
  floor.updateMatrixWorld()
  const collider = DynamicMeshCollider.fromMesh(floor)

  const geometry = new SphereGeometry(1, 40, 20)
  /**
   * A two-tone ball material: one hemisphere in the ball's colour, a white band around it, so the
   * rotation is visible while the ball rolls.
   *
   * @param hex - Ball colour.
   * @returns The material.
   */
  const ballMaterial = (hex: number): MeshStandardNodeMaterial => {
    const material = new MeshStandardNodeMaterial({ roughness: 0.35, metalness: 0.05 })
    const band = step(0.82, normalLocal.x.abs())
    const half = sign(positionLocal.y).mul(0.5).add(0.5)
    material.colorNode = mix(mix(color(hex), color(hex).mul(0.45), half), vec3(0.97), band)
    return material
  }
  const materials = COLORS.map(ballMaterial)

  /** A ball and the mesh that draws it. */
  interface Body {
    /** Simulation state. */
    readonly ball: Ball
    /** Drawn sphere. */
    readonly mesh: Mesh
  }
  let bodies: Body[] = []
  let sim = new BallSimulation(collider)
  let rng = random(7)

  /**
   * Adds a ball to the simulation and the scene.
   *
   * @param x - Drop position x.
   * @param z - Drop position z.
   * @param y - Drop height.
   */
  const drop = (x: number, z: number, y: number): void => {
    const radius = 0.22 + rng() * 0.28
    const ball = createBall([x, y, z], radius, [(rng() - 0.5) * 1.5, 0, (rng() - 0.5) * 1.5])
    const mesh = new Mesh(geometry, materials[Math.floor(rng() * materials.length)])
    mesh.scale.setScalar(radius)
    scene.add(mesh)
    sim.balls.push(ball)
    bodies.push({ ball, mesh })
    while (bodies.length > MAX_BALLS) {
      const old = bodies.shift()
      if (old) {
        scene.remove(old.mesh)
        sim.balls.splice(sim.balls.indexOf(old.ball), 1)
      }
    }
  }

  /** Drops a batch of balls over the middle of the floor. */
  const dropBatch = (): void => {
    for (let i = 0; i < BATCH; i++) {
      const angle = rng() * Math.PI * 2
      const r = Math.sqrt(rng()) * FLOOR_SIZE * 0.3
      drop(Math.cos(angle) * r, Math.sin(angle) * r, 3 + i * 0.35)
    }
  }

  /** Restarts the simulation from the initial batch at time 0. */
  const reset = (): void => {
    for (const body of bodies) scene.remove(body.mesh)
    bodies = []
    sim = new BallSimulation(collider)
    rng = random(7)
    dropBatch()
  }

  /** Copies the simulation state to the meshes and respawns balls that left the floor. */
  const sync = (): void => {
    for (const { ball, mesh } of bodies) {
      if (ball.position[1] < -12) {
        ball.position.splice(0, 3, (rng() - 0.5) * 6, 6, (rng() - 0.5) * 6)
        ball.velocity.splice(0, 3, 0, 0, 0)
      }
      mesh.position.fromArray(ball.position)
      mesh.quaternion.fromArray(ball.orientation)
    }
  }

  reset()

  // Click the floor to drop a ball above that point. The plane y = 0 is close enough for picking.
  const raycaster = new Raycaster()
  const ground = new Plane(new Vector3(0, 1, 0), 0)
  // A click (not a drag of the orbit controls) drops a ball.
  let pressed: Vector2 | null = null
  renderer.domElement.addEventListener('pointerdown', (event) => {
    pressed = event.button === 0 ? new Vector2(event.clientX, event.clientY) : null
  })
  renderer.domElement.addEventListener('pointerup', (event) => {
    if (!pressed || pressed.distanceTo(new Vector2(event.clientX, event.clientY)) > 5) return
    pressed = null
    raycaster.setFromCamera(new Vector2((event.clientX / innerWidth) * 2 - 1, -(event.clientY / innerHeight) * 2 + 1), camera)
    const hit = raycaster.ray.intersectPlane(ground, new Vector3())
    const half = FLOOR_SIZE / 2 - 0.5
    if (hit && Math.abs(hit.x) < half && Math.abs(hit.z) < half) drop(hit.x, hit.z, 4)
  })
  addEventListener('keydown', (event) => {
    if (event.key === 'r' || event.key === 'R') dropBatch()
  })

  // `?t=5` (and capture) replays the deterministic simulation from 0 to that time.
  const fixed = frozenTime()
  /**
   * Shows the simulation at a fixed time by replaying it from the start.
   *
   * @param t - Time in seconds.
   */
  const showAt = (t: number): void => {
    reset()
    sim.runUntil(t)
    sync()
    floor.tick(sim.time)
  }
  installCapture(renderer, scene, camera, showAt)
  if (fixed !== null) showAt(fixed)

  let last = performance.now()
  renderer.setAnimationLoop(() => {
    const now = performance.now()
    if (fixed === null) {
      sim.advance((now - last) / 1000)
      sync()
      // The floor is drawn at the simulation time, so the balls rest exactly on what is shown.
      floor.tick(sim.time)
    }
    last = now
    renderer.render(scene, camera)
  })
}

main().catch((error: unknown) => {
  console.error(error)
  showMessage(String(error))
})
