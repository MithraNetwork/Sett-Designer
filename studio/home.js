// Your own home as a Sett scene: an address in, a diorama out, in the look of the page heroes.
//
// Everything comes from open Dutch data, fetched straight from the browser (all three allow it):
// - PDOK Locatieserver: the address (as you type) → its point (RD New, EPSG:28992)
// - 3DBAG: every building around it as a 3D model with its real roof (LoD 2.2, CityJSON)
// - BGT (PDOK OGC API): the ground around it: roads, pavements, gardens, green, water, trees
// The home gets windows, a door and solar panels on its best roof; the Sett, its pole and the
// car (as on the particulieren hero) go in front of it, with the energy lines of the homepage.
// Units are centimetres, like the rest of the studio; the street side faces the camera (−z).
import { THREE, C, P, homeSet, tree, bush, slab, energyLine, originDot, cableCenterline, chargeCable, filletPath, named, mat, shade, rng, v, roleMaterial, GRADE } from "./core.js"
import { homeSett } from "./heroes.js"
import { mergeGeometries } from "https://esm.sh/three@0.185.1/examples/jsm/utils/BufferGeometryUtils.js"

const LOCATIE = "https://api.pdok.nl/bzk/locatieserver/search/v3_1/suggest" // made for typing: half words match
const BAG3D = "https://api.3dbag.nl/collections/pand/items"
const BGT = "https://api.pdok.nl/lv/bgt/ogc/v1/collections/"
const RD = "http://www.opengis.net/def/crs/EPSG/0/28992"

// ---------------------------------------------------------------- the address
// suggestions while typing: the addresses that match, each with its point
export async function findAddress(q, rows = 6) {
    if (!q || q.trim().length < 3) return []
    const u = LOCATIE + "?q=" + encodeURIComponent(q) + "&fq=type:adres&rows=" + rows + "&fl=id,weergavenaam,centroide_rd"
    const d = await getJSON(u)
    return (d.response?.docs || []).map((x) => {
        const m = /POINT\(([\d.]+) ([\d.]+)\)/.exec(x.centroide_rd || "")
        return { id: x.id, name: x.weergavenaam, x: m ? +m[1] : null, y: m ? +m[2] : null }
    }).filter((a) => a.x != null)
}

async function getJSON(u, tries = 2) {
    for (let i = 0; ; i++) {
        try {
            const r = await fetch(u)
            if (!r.ok) throw new Error(r.status + " " + u.split("?")[0])
            return await r.json()
        } catch (e) {
            if (i >= tries) throw e
            await new Promise((ok) => setTimeout(ok, 400 * (i + 1)))
        }
    }
}

// ---------------------------------------------------------------- fetching the data
// 3DBAG: its paging skips (pages of 5, the next link jumps 10), so the box is asked for in
// quarters until each answer fits on one page; every answer brings its own vertex transform, so
// the buildings come back with their vertices already in RD metres
async function fetchBuildings(b, onPage) {
    const out = new Map()
    const take = (d) => {
        const t = d.metadata?.transform || { scale: [1, 1, 1], translate: [0, 0, 0] }
        for (const f of d.features || []) {
            if (out.has(f.id)) continue
            f.verts = f.vertices.map((p) => [p[0] * t.scale[0] + t.translate[0], p[1] * t.scale[1] + t.translate[1], p[2] * t.scale[2] + t.translate[2]])
            out.set(f.id, f)
        }
    }
    let queue = [b], asked = 0
    while (queue.length && asked < 400) {
        const batch = queue.splice(0, 8)
        asked += batch.length
        const answers = await Promise.all(batch.map((bb) => getJSON(BAG3D + "?bbox=" + bb.map((n) => n.toFixed(2)).join(",")).then((d) => [bb, d])))
        for (const [bb, d] of answers) {
            take(d)
            // numberMatched counts each building twice (the building and its part); a short
            // page is the last one
            const got = d.numberReturned ?? 0
            const more = got >= 5 && (d.numberMatched ?? 0) > 2 * got
            const w = bb[2] - bb[0]
            if (more && w > 3) {
                const mx = (bb[0] + bb[2]) / 2, my = (bb[1] + bb[3]) / 2
                queue.push([bb[0], bb[1], mx, my], [mx, bb[1], bb[2], my], [bb[0], my, mx, bb[3]], [mx, my, bb[2], bb[3]])
            }
        }
        onPage && onPage(out.size)
    }
    return [...out.values()]
}
// one BGT layer in the box, in RD
async function fetchLayer(name, b) {
    let u = BGT + name + "/items?f=json&limit=1000&bbox=" + b.join(",") + "&bbox-crs=" + encodeURIComponent(RD) + "&crs=" + encodeURIComponent(RD)
    const out = []
    for (let n = 0; u && n < 10; n++) {
        const d = await getJSON(u)
        for (const f of d.features || []) {
            const p = f.properties || {}
            if (p.eind_registratie || (p.relatieve_hoogteligging || 0) !== 0) continue
            out.push(f)
        }
        const next = (d.links || []).find((l) => l.rel === "next")
        u = next ? next.href : null
    }
    return out
}

// ---------------------------------------------------------------- the ground's look
// what each piece of BGT ground becomes: a material name the hero knows (so the light
// moods recolour it), its colour in daylight, its top (roads lie lower: a kerb), and how
// good a spot it is for the Sett and the car (lower is better)
const KIND = {
    road: { name: "road", color: "#8E9199", top: 2, spot: 6 },
    parking: { name: "parking", color: "#A6A9B1", top: 2, spot: 1 },
    bike: { name: "bikePath", color: "#D3B8AE", top: 4, spot: 6 },
    pavement: { name: "pavement", color: "#D9D6CF", top: 10, spot: 2 },
    paving: { name: "paving", color: "#D6CFC2", top: 10, spot: 0 },
    yard: { name: "lawn", color: "#C9D4B8", top: 10, spot: 0.4 },
    green: { name: "lawn", color: "#C9D4B8", top: 10, spot: 2.5 },
    sand: { name: "sand", color: "#E6DAC0", top: 10, spot: 3 },
    water: { name: "water", color: "#A9C6E6", top: -1, spot: 100 },
}
function kindOf(layer, p) {
    const f = (p.functie || p.fysiek_voorkomen || p.type || "").toLowerCase()
    if (layer === "waterdeel") return "water"
    if (layer === "wegdeel") {
        if (/^(rijbaan|busbaan|ov-baan|overweg|spoorbaan)/.test(f)) return "road"
        if (/parkeer/.test(f)) return "parking"
        if (/fietspad/.test(f)) return "bike"
        if (/inrit/.test(f)) return "paving"
        return "pavement"
    }
    if (layer === "ondersteunendwegdeel") return /groen|gras|berm/.test((p.fysiek_voorkomen || "") + f) ? "green" : "pavement"
    if (layer === "ondersteunendwaterdeel") return "green"
    if (layer === "begroeidterreindeel") return /zand|duin/.test(f) ? "sand" : "green"
    if (layer === "onbegroeidterreindeel") {
        if (/^erf/.test(f)) return "yard"
        if (/zand/.test(f)) return "sand"
        return "paving"
    }
    return null
}
const GROUND_LAYERS = ["wegdeel", "ondersteunendwegdeel", "begroeidterreindeel", "onbegroeidterreindeel", "waterdeel", "ondersteunendwaterdeel"]

// ---------------------------------------------------------------- 2D helpers (x, z in cm)
function ringArea(r) {
    let a = 0
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1])
    return a / 2
}
function inRing(x, z, r) {
    let ins = false
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
        const [xi, zi] = r[i], [xj, zj] = r[j]
        if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) ins = !ins
    }
    return ins
}
function inPoly(x, z, p) {
    if (x < p.box[0] || x > p.box[2] || z < p.box[1] || z > p.box[3]) return false
    if (!inRing(x, z, p.outer)) return false
    for (const h of p.holes) if (inRing(x, z, h)) return false
    return true
}
function boxOf(ring) {
    const b = [Infinity, Infinity, -Infinity, -Infinity]
    for (const [x, z] of ring) {
        b[0] = Math.min(b[0], x)
        b[1] = Math.min(b[1], z)
        b[2] = Math.max(b[2], x)
        b[3] = Math.max(b[3], z)
    }
    return b
}
function centroid(ring) {
    let a = 0, cx = 0, cz = 0
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1]
        a += f
        cx += (ring[j][0] + ring[i][0]) * f
        cz += (ring[j][1] + ring[i][1]) * f
    }
    if (Math.abs(a) < 1e-9) return ring[0]
    return [cx / (3 * a), cz / (3 * a)]
}
// Sutherland–Hodgman against a box [x0, x1] × [z0, z1]
function clipBox(ring, x0, z0, x1, z1) {
    let pts = ring
    const edges = [
        (p) => p[0] >= x0, (p) => p[0] <= x1, (p) => p[1] >= z0, (p) => p[1] <= z1,
    ]
    const cut = [
        (a, b) => lerpAt(a, b, 0, x0), (a, b) => lerpAt(a, b, 0, x1), (a, b) => lerpAt(a, b, 1, z0), (a, b) => lerpAt(a, b, 1, z1),
    ]
    for (let e = 0; e < 4 && pts.length; e++) {
        const inside = edges[e], out = []
        for (let i = 0; i < pts.length; i++) {
            const a = pts[(i + pts.length - 1) % pts.length], b = pts[i]
            if (inside(b)) {
                if (!inside(a)) out.push(cut[e](a, b))
                out.push(b)
            } else if (inside(a)) out.push(cut[e](a, b))
        }
        pts = out
    }
    return pts
}
function lerpAt(a, b, axis, val) {
    const t = (val - a[axis]) / (b[axis] - a[axis])
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
function segDist(px, pz, a, b) {
    const dx = b[0] - a[0], dz = b[1] - a[1]
    const L = dx * dx + dz * dz
    const t = L ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / L)) : 0
    return Math.hypot(px - (a[0] + t * dx), pz - (a[1] + t * dz))
}
function ringDist(x, z, r) {
    let d = Infinity
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) d = Math.min(d, segDist(x, z, r[j], r[i]))
    return d
}
function clean(ring) {
    const out = []
    for (const p of ring) {
        const q = out[out.length - 1]
        if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5) out.push(p)
    }
    if (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) <= 0.5) out.pop()
    return out
}

// ---------------------------------------------------------------- 3D helpers
function newell(pts) {
    const n = new THREE.Vector3()
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length]
        n.x += (a.y - b.y) * (a.z + b.z)
        n.y += (a.z - b.z) * (a.x + b.x)
        n.z += (a.x - b.x) * (a.y + b.y)
    }
    return n.lengthSq() ? n.normalize() : n.set(0, 1, 0)
}
// a planar polygon (with holes) → triangles, wound so they face along its normal
function triangulate(rings, out) {
    const outer = rings[0]
    if (outer.length < 3) return
    const n = newell(outer)
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z)
    const to2 = ax >= ay && ax >= az ? (p) => new THREE.Vector2(p.y, p.z) : ay >= az ? (p) => new THREE.Vector2(p.x, p.z) : (p) => new THREE.Vector2(p.x, p.y)
    const all = rings.flat()
    let faces
    try {
        faces = THREE.ShapeUtils.triangulateShape(outer.map(to2), rings.slice(1).filter((r) => r.length >= 3).map((r) => r.map(to2)))
    } catch {
        return
    }
    const ab = new THREE.Vector3(), ac = new THREE.Vector3()
    for (const [i, j, k] of faces) {
        const a = all[i], b = all[j], c = all[k]
        if (!a || !b || !c) continue
        ab.subVectors(b, a)
        ac.subVectors(c, a)
        const flip = ab.cross(ac).dot(n) < 0
        const tri = flip ? [a, c, b] : [a, b, c]
        for (const p of tri) out.push(p.x, p.y, p.z)
    }
}
function meshOf(positions, material) {
    const g = new THREE.BufferGeometry()
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
    g.computeVertexNormals()
    const m = new THREE.Mesh(g, material)
    m.castShadow = m.receiveShadow = true
    return m
}
// boxes (windows, panels) merged into one mesh: each is [w, h, d, matrix]
function boxesMesh(list, material) {
    if (!list.length) return null
    const geos = list.map(([w, h, d, m]) => new THREE.BoxGeometry(w, h, d).applyMatrix4(m))
    const g = mergeGeometries(geos, false)
    geos.forEach((x) => x.dispose())
    const mesh = new THREE.Mesh(g, material)
    mesh.castShadow = mesh.receiveShadow = true
    return mesh
}
// a box's matrix from its centre and its axes (u across, v up the face, n out of it)
function basis(center, u, vv, n) {
    return new THREE.Matrix4().makeBasis(u, vv, n).setPosition(center)
}

// ---------------------------------------------------------------- the look of the buildings
const LOOK = {
    walls: named("walls", C.walls),
    roof: named("roof", "#B9BCC4"),
    flatRoof: named("flatRoof", "#CDCFD5"),
    windows: roleMaterial("windows"),
    door: named("door", C.door),
    // the neighbours: a few steps darker, so the home (clay white) stands out
    nWalls: named("neighbourWalls", "#9EA2AC"),
    nRoof: named("neighbourRoof", "#838894"),
    nFlat: named("neighbourFlatRoof", "#8F94A0"),
    panels: roleMaterial("solarPanels"),
}

// ---------------------------------------------------------------- the scene
// the data of an address, fetched once per address and size: changing the panels or moving
// the Sett only rebuilds the scene
const AREAS = new Map()
async function loadArea(addr, size, onStep) {
    const key = addr.x + "," + addr.y + "," + size
    if (AREAS.has(key)) return AREAS.get(key)
    const X0 = addr.x, Y0 = addr.y
    const R = size * 1.6 + 10
    const bbox = [X0 - R, Y0 - R, X0 + R, Y0 + R].map((n) => Math.round(n * 100) / 100)
    onStep("Gebouwen ophalen (3DBAG)…")
    const layersP = Promise.all(GROUND_LAYERS.concat(["vegetatieobject_punt", "pand"]).map((l) => fetchLayer(l, bbox).then((f) => [l, f]).catch(() => [l, []])))
    const feats = await fetchBuildings(bbox, (n) => onStep("Gebouwen ophalen (3DBAG): " + n + "…"))
    onStep("Omgeving ophalen (BGT)…")
    const layers = Object.fromEntries(await layersP)
    const area = { feats, layers }
    AREAS.set(key, area)
    if (AREAS.size > 6) AREAS.delete(AREAS.keys().next().value)
    return area
}

// opts: size (half the side of the diorama, m), sett (the Sett, pole and car), settAt ({ x, z, rot }:
// a grid cell's centre in scene cm and quarter turns; else the best spot is picked), panels (how
// many; null picks a field on the best roof face), trees, neighbours, grid (the placing grid)
export async function buildHome(addr, opts = {}, onStep = () => {}) {
    const o = Object.assign({ size: 30, sett: true, settAt: null, panels: null, trees: true, neighbours: true, grid: false }, opts)
    const X0 = addr.x, Y0 = addr.y
    const { feats, layers } = await loadArea(addr, o.size, onStep)

    // the local frame before turning: east → +x, north → −z, in cm from the address
    const loc = (X, Y) => [(X - X0) * 100, -(Y - Y0) * 100]

    // ---- the buildings, with their footprints
    const buildings = []
    for (const f of feats) {
        const objs = f.CityObjects || {}
        const main = objs[f.id]
        if (!main) continue
        const a = main.attributes || {}
        const ground = a.b3_h_maaiveld ?? 0
        const fp = []
        for (const gm of main.geometry || []) {
            if (String(gm.lod) !== "0") continue
            for (const surf of gm.boundaries) {
                const rings = surf.map((r) => clean(r.map((i) => loc(f.verts[i][0], f.verts[i][1]))))
                if (rings[0].length >= 3) fp.push({ outer: rings[0], holes: rings.slice(1).filter((r) => r.length >= 3), box: boxOf(rings[0]) })
            }
        }
        // the parts' best geometry: 2.2, else 1.3, else 1.2
        const parts = []
        for (const cid of main.children || []) {
            const c = objs[cid]
            if (!c || !c.geometry) continue
            const best = ["2.2", "1.3", "1.2"].map((l) => c.geometry.find((g) => String(g.lod) === l)).find(Boolean)
            if (best) parts.push(best)
        }
        if (!fp.length && !parts.length) continue
        buildings.push({ id: f.id, attrs: a, ground, fp, parts, verts: f.verts, top: ((a.b3_h_dak_max ?? a.b3_h_nok ?? ground + 6) - ground) * 100 })
    }
    // panden the 3DBAG doesn't have yet (new builds, sheds): their BGT footprint, as a block
    const known = new Set(buildings.map((b) => b.id.replace("NL.IMBAG.Pand.", "")))
    for (const f of layers.pand || []) {
        const id = f.properties?.bag_pnd
        if (!id || known.has(id)) continue
        for (const poly of polys(f.geometry)) {
            const rings = poly.map((r) => clean(r.map((p) => loc(p[0], p[1]))))
            if (rings[0].length < 3) continue
            known.add(id)
            buildings.push({ id: "NL.IMBAG.Pand." + id, attrs: {}, ground: 0, fp: [{ outer: rings[0], holes: rings.slice(1), box: boxOf(rings[0]) }], parts: [], block: 380, top: 380 })
        }
    }
    if (!buildings.length) throw new Error("Geen gebouwen gevonden rond dit adres.")

    // ---- the home: the building the address lies in, else the nearest
    let home = buildings.find((b) => b.fp.some((p) => inPoly(0, 0, p)))
    if (!home) {
        let best = Infinity
        for (const b of buildings) for (const p of b.fp) {
            const d = ringDist(0, 0, p.outer)
            if (d < best) (best = d), (home = b)
        }
    }
    const homeFp = home.fp.reduce((a, b) => (Math.abs(ringArea(b.outer)) > Math.abs(ringArea(a.outer)) ? b : a))
    const [cx, cz] = centroid(homeFp.outer)

    // ---- the ground, in the same frame
    const ground = []
    for (const name of GROUND_LAYERS) {
        for (const f of layers[name] || []) {
            const kind = kindOf(name, f.properties || {})
            if (!kind) continue
            for (const poly of polys(f.geometry)) {
                const rings = poly.map((r) => clean(r.map((p) => loc(p[0], p[1]))))
                if (rings[0].length >= 3) ground.push({ kind, outer: rings[0], holes: rings.slice(1).filter((r) => r.length >= 3), box: boxOf(rings[0]) })
            }
        }
    }
    const trees = (layers.vegetatieobject_punt || []).filter((f) => f.geometry?.type === "Point").map((f) => loc(f.geometry.coordinates[0], f.geometry.coordinates[1]))

    // ---- which side is the street: the home's longest outside wall that faces the nearest
    // road (a wall against a neighbour doesn't count)
    let roads = ground.filter((g) => g.kind === "road")
    if (!roads.length) roads = ground.filter((g) => g.kind === "pavement" || g.kind === "parking")
    const others = buildings.filter((b) => b !== home)
    const inOther = (x, z) => others.some((b) => b.fp.some((p) => inPoly(x, z, p)))
    let facing = null
    {
        const r = homeFp.outer
        const ccw = ringArea(r) < 0 // in x/z (z = −north) the sign flips; tested below anyway
        let best = -Infinity
        for (let i = 0; i < r.length; i++) {
            const a = r[i], b = r[(i + 1) % r.length]
            const len = Math.hypot(b[0] - a[0], b[1] - a[1])
            if (len < 150) continue
            const mx = (a[0] + b[0]) / 2, mz = (a[1] + b[1]) / 2
            let nx = (b[1] - a[1]) / len, nz = -(b[0] - a[0]) / len
            if (inPoly(mx + nx * 40, mz + nz * 40, homeFp)) (nx = -nx), (nz = -nz)
            void ccw
            if (inOther(mx + nx * 60, mz + nz * 60)) continue // a party wall
            // how far a step out of this wall is from a road
            let dRoad = Infinity
            for (const g of roads) {
                if (g.box[0] - 4000 > mx || g.box[2] + 4000 < mx || g.box[1] - 4000 > mz || g.box[3] + 4000 < mz) continue
                const px = mx + nx * 300, pz = mz + nz * 300
                const d = inPoly(px, pz, g) ? 0 : ringDist(px, pz, g.outer)
                dRoad = Math.min(dRoad, d)
            }
            const score = Math.min(len, 1500) / 3000 - Math.min(dRoad, 4000) / 300
            if (score > best) (best = score), (facing = { nx, nz, a, b })
        }
    }
    const turnAngle = facing ? -Math.PI / 2 - Math.atan2(facing.nz, facing.nx) : 0
    const cs = Math.cos(turnAngle), sn = Math.sin(turnAngle)
    // the scene frame: around the home's centre, the street towards the camera
    const T = ([x, z]) => {
        const dx = x - cx, dz = z - cz
        return [dx * cs - dz * sn, dx * sn + dz * cs]
    }
    const Tv = (X, Y, Z, base) => {
        const [x, z] = T(loc(X, Y))
        return new THREE.Vector3(x, (Z - base) * 100, z)
    }
    const H = o.size * 100
    const turnPoly = (p) => {
        const outer = p.outer.map(T), holes = p.holes.map((h) => h.map(T))
        return { ...p, outer, holes, box: boxOf(outer) }
    }
    buildings.forEach((b) => (b.fp = b.fp.map(turnPoly)))
    const groundT = ground.map(turnPoly)
    const treesT = trees.map(T)

    // which buildings stay: the ones that lie inside the diorama (the home always)
    const M = 900
    const inside = (b) => b === home || (o.neighbours && b.fp.every((p) => p.box[0] > -H - M && p.box[2] < H + M && p.box[1] > -H - M && p.box[3] < H + M) && b.fp.some((p) => { const [x, z] = centroid(p.outer); return Math.abs(x) < H && Math.abs(z) < H }))
    const kept = buildings.filter(inside)
    // where a building is left out (the neighbours off, or past the edge), its plot is garden
    for (const b of buildings) if (!kept.includes(b)) for (const p of b.fp) groundT.push({ kind: "yard", outer: p.outer, holes: [], box: p.box })

    onStep("Scène bouwen…")
    const root = new THREE.Group()
    root.name = "sett-home"
    // the diorama stands a little above the hero's own ground, so its edge shows as a tile
    root.position.y = BASE

    // ---- everything that stands on the ground: a step up from the street, at the kerb's height
    const lift = new THREE.Group()
    lift.name = "onGround"
    lift.position.y = 10
    root.add(lift)

    // ---- the buildings
    const homeInfo = { panels: 0, windows: 0 }
    const floorH = (b) => {
        const a = b.attrs
        const n = a.b3_bouwlagen
        const eave = ((a.b3_h_dak_min ?? a.b3_h_dak_50p ?? b.ground + 6) - b.ground) * 100
        return n ? Math.max(250, Math.min(380, eave / n)) : 280
    }
    // a window spot is blocked if a neighbour stands right outside it
    const blocked = (x, z, y, self) => buildings.some((b) => b !== self && b.top > y && b.fp.some((p) => inPoly(x, z, p)))
    let frontWall = null // the home's wall on the street, for the door
    let homeWins = []
    const homeWalls = {} // the home's outside walls (not on the plot line), by index
    for (const b of kept) {
        const isHome = b === home
        const wallPos = [], roofPos = [], flatPos = [], wins = [], outer = []
        const roofs = [] // the home's roof faces, for the panels
        if (b.parts.length) {
            for (const gm of b.parts) {
                const sem = gm.semantics
                const shells = gm.type === "Solid" ? gm.boundaries : gm.type === "MultiSolid" ? gm.boundaries.flat() : [gm.boundaries]
                shells.forEach((shell, si) => {
                    shell.forEach((surf, fi) => {
                        const vi = sem ? (gm.type === "Solid" ? sem.values?.[si]?.[fi] : sem.values?.[fi]) : null
                        const st = vi != null ? sem.surfaces[vi] : null
                        const type = st?.type || "WallSurface"
                        if (type === "GroundSurface") return
                        const rings = surf.map((r) => r.map((i) => Tv(b.verts[i][0], b.verts[i][1], b.verts[i][2], b.ground)))
                        if (type === "RoofSurface") {
                            const n = newell(rings[0])
                            const sloped = n.y < 0.94
                            triangulate(rings, sloped ? roofPos : flatPos)
                            if (isHome) roofs.push({ rings, n, slope: st.b3_hellingshoek ?? THREE.MathUtils.radToDeg(Math.acos(Math.min(1, n.y))), azimuth: st.b3_azimut })
                        } else {
                            triangulate(rings, wallPos)
                            if (type === "WallSurface" && st?.on_footprint_edge !== false) outer.push(rings[0])
                        }
                    })
                })
            }
            // windows, but not in a wall on the plot line: one with a neighbour against it, or one
            // in the same plane as such a wall (a row house's extension along the boundary,
            // with the neighbour's garden beside it). The free end of an end house keeps them
            const party = []
            const planeOf = (ring) => {
                const n = newell(ring)
                const nh = new THREE.Vector3(n.x, 0, n.z)
                if (Math.abs(n.y) > 0.25 || nh.lengthSq() < 1e-6) return null
                nh.normalize()
                return { nh, d: ring[0].x * nh.x + ring[0].z * nh.z }
            }
            for (const ring of outer) {
                const pl = planeOf(ring)
                if (!pl) continue
                // along the wall, a metre up: is there a neighbour right outside?
                const u = new THREE.Vector3(pl.nh.z, 0, -pl.nh.x)
                const us = ring.map((p) => p.x * u.x + p.z * u.z)
                const u0 = Math.min(...us), u1 = Math.max(...us)
                let hits = 0, n = 0
                for (let t = 0.1; t <= 0.91; t += 0.2) {
                    const uu = u0 + (u1 - u0) * t
                    const x = u.x * uu + pl.nh.x * (pl.d + 60), z = u.z * uu + pl.nh.z * (pl.d + 60)
                    n++
                    if (blocked(x, z, 100, b)) hits++
                }
                if (hits && hits / n >= 0.4) party.push(pl)
            }
            outer.forEach((ring, wi) => {
                const pl = planeOf(ring)
                if (pl && party.some((q) => q.nh.dot(pl.nh) > 0.94 && Math.abs(q.d - pl.d) < 150)) return
                wallWindows(b, ring, wins, isHome, wi)
            })
        } else {
            // a block from its footprint
            for (const p of b.fp) {
                const s = new THREE.Shape(p.outer.map(([x, z]) => new THREE.Vector2(x, z)))
                p.holes.forEach((h) => s.holes.push(new THREE.Path(h.map(([x, z]) => new THREE.Vector2(x, z)))))
                const geo = new THREE.ExtrudeGeometry(s, { depth: b.block, bevelEnabled: false })
                geo.rotateX(Math.PI / 2)
                geo.translate(0, b.block, 0)
                const m = new THREE.Mesh(geo, [isHome ? LOOK.flatRoof : LOOK.nFlat, isHome ? LOOK.walls : LOOK.nWalls])
                m.castShadow = m.receiveShadow = true
                lift.add(m)
            }
        }
        const g = new THREE.Group()
        g.name = isHome ? "home" : "building"
        if (wallPos.length) g.add(meshOf(wallPos, isHome ? LOOK.walls : LOOK.nWalls))
        if (roofPos.length) g.add(meshOf(roofPos, isHome ? LOOK.roof : LOOK.nRoof))
        if (flatPos.length) g.add(meshOf(flatPos, isHome ? LOOK.flatRoof : LOOK.nFlat))
        if (isHome) homeWins = wins
        else {
            const wm = boxesMesh(wins, LOOK.windows)
            if (wm) g.add(wm)
        }
        if (isHome) {
            const pm = solarPanels(roofs, o.panels, o.panelSlots)
            homeInfo.maxPanels = pm ? pm.max : 0
            homeInfo.slots = pm ? pm.slots : []
            homeInfo.panelIds = pm ? pm.used : []
            homeInfo.panels = pm ? pm.count : 0
            if (pm && pm.mesh && !o.panelsHidden) g.add(pm.mesh), (homeInfo.panelAnchor = pm.anchor)
        }
        lift.add(g)
    }

    // a window place on one of the home's walls, at uc along it, on floor f (null if it doesn't fit)
    function placeOn(wi, f, uc) {
        const W = homeWalls[wi]
        if (!W) return null
        const h = f === 0 ? 150 : 135, w = 105
        const vc = f * W.fh + (f === 0 ? 75 : 80) + h / 2
        const corners = [[uc - w / 2 - 10, vc - h / 2 - 10], [uc + w / 2 + 10, vc - h / 2 - 10], [uc + w / 2 + 10, vc + h / 2 + 10], [uc - w / 2 - 10, vc + h / 2 + 10], [uc, vc]]
        // the wall may come in strips in the same plane: together they're the wall
        const same = Object.values(homeWalls).filter((V) => V.pk === W.pk)
        if (!corners.every(([a, c]) => same.some((V) => inRing(a, c, V.o2)))) return null
        const c = new THREE.Vector3().addScaledVector(W.u, uc).addScaledVector(W.nh, W.d0 + 2)
        c.y = vc
        const m = { f, uc, ring: W.ring, c, u: W.u, nh: W.nh, d0: W.d0, w, h }
        return { m, w: [w, h, 8, basis(c, W.u, new THREE.Vector3(0, 1, 0), W.nh), m] }
    }
    // windows on one wall: rows per floor, evenly spaced, where they fit the wall
    function wallWindows(b, ring, out, isHome, wi = 0) {
        const n = newell(ring)
        if (Math.abs(n.y) > 0.25) return
        const nh = new THREE.Vector3(n.x, 0, n.z).normalize()
        const u = new THREE.Vector3(nh.z, 0, -nh.x) // along the wall (u × up = n)
        const up = new THREE.Vector3(0, 1, 0)
        const o2 = ring.map((p) => [p.x * u.x + p.z * u.z, p.y])
        const ub = boxOf(o2)
        const width = ub[2] - ub[0]
        if (width < 160) return
        const d0 = ring[0].x * nh.x + ring[0].z * nh.z // the wall's plane
        const fh = floorH(b)
        // the floors the wall reaches (a top floor counts once most of its height is there)
        const floors = Math.max(1, Math.min(30, Math.floor((ub[3] + 60) / fh)))
        const pitch = 210
        const nWin = Math.max(1, Math.floor((width - 80) / pitch))
        const start = ub[0] + (width - (nWin - 1) * pitch) / 2
        if (isHome) {
            // strips of wall in one plane (within a few cm) share a key: together they're one wall
            const twin = Object.values(homeWalls).find((V) => V.nh.dot(nh) > 0.998 && Math.abs(V.d0 - d0) < 12)
            homeWalls[wi] = { wi, ring, nh, u, d0, o2, fh, floors, pk: twin ? twin.pk : "w" + wi }
        }
        const front = isHome && frontFacing(nh)
        if (front && (!frontWall || width > frontWall.width)) frontWall = { ring, nh, u, d0, ub, width, fh }
        for (let f = 0; f < floors; f++) {
            const h = f === 0 ? 150 : 135, w = 105
            const vc = f * fh + (f === 0 ? 75 : 80) + h / 2
            for (let i = 0; i < nWin; i++) {
                const uc = start + i * pitch
                const corners = [[uc - w / 2 - 15, vc - h / 2 - 15], [uc + w / 2 + 15, vc - h / 2 - 15], [uc + w / 2 + 15, vc + h / 2 + 15], [uc - w / 2 - 15, vc + h / 2 + 15]]
                if (!corners.every(([a, c]) => inRing(a, c, o2))) continue
                const c = new THREE.Vector3().addScaledVector(u, uc).addScaledVector(nh, d0 + 2)
                c.y = vc
                if (blocked(c.x + nh.x * 50, c.z + nh.z * 50, vc, b)) continue
                // its id stays the same for this home: wall, floor, column
                out.push([w, h, 8, basis(c, u, up, nh), { f, uc, ring, id: wi + ":" + f + ":" + i, c, u, nh, d0, w, h }])
            }
        }
    }
    function frontFacing(nh) {
        return nh.z < -0.8
    }

    // solar panels: every place on the home's roof faces where one fits, the sunniest faces
    // first, each face filled from the eave up and from the middle out; the first `want` of
    // them get a panel (null: a field on the best face, at most 12)
    function solarPanels(roofs, want, ids) {
        if (!roofs.length) return null
        // sunny: facing south (in RD: north is +y; the azimuth is from north, clockwise)
        const sun = (r) => (r.azimuth == null ? 0.5 : 0.5 - 0.5 * Math.cos(THREE.MathUtils.degToRad(r.azimuth)))
        const area = (r) => {
            const pts = r.rings[0]
            const s2 = new THREE.Vector3()
            for (let i = 0; i < pts.length; i++) s2.add(new THREE.Vector3().crossVectors(pts[i], pts[(i + 1) % pts.length]))
            return Math.abs(s2.dot(r.n)) / 2
        }
        const flatOf = (r) => r.slope <= 8
        const cand = roofs.map((r) => ({ r, a: area(r) })).filter((x) => x.a > 3e4 && (flatOf(x.r) || (x.r.slope < 65 && sun(x.r) > 0.2)))
        if (!cand.length) return null
        const score = (x) => (flatOf(x.r) ? x.a * 0.55 : x.a * (0.25 + sun(x.r)))
        cand.sort((p, q) => score(q) - score(p))
        const pw = 104, ph = 172, gap = 5, edge = 45
        const faces = []
        for (const { r } of cand) {
            const n = r.n.clone()
            // in-plane axes: a across (level), b up the slope
            let a = flatOf(r) ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(-n.z, 0, n.x).normalize()
            if (a.lengthSq() < 1e-6) a = new THREE.Vector3(1, 0, 0)
            const bb = new THREE.Vector3().crossVectors(a, n).normalize() // up the slope
            const pts = r.rings[0]
            const o0 = pts[0]
            const p2 = pts.map((p) => [p.clone().sub(o0).dot(a), p.clone().sub(o0).dot(bb)])
            const bx = boxOf(p2)
            const ok = (x, y) => [[x - pw / 2, y - ph / 2], [x + pw / 2, y - ph / 2], [x + pw / 2, y + ph / 2], [x - pw / 2, y + ph / 2]].every(([p, q]) => inRing(p, q, p2) && ringDist(p, q, p2) >= edge - 1)
            // the columns centred on the face
            const cols = Math.max(1, Math.floor((bx[2] - bx[0] - 2 * edge + gap) / (pw + gap)))
            const x0 = (bx[0] + bx[2]) / 2 - ((cols - 1) * (pw + gap)) / 2
            const mid = (bx[0] + bx[2]) / 2
            const slots = []
            for (let y = bx[1] + edge + ph / 2, row = 0; y + ph / 2 <= bx[3] - edge; y += ph + gap, row++)
                for (let c = 0; c < cols; c++) {
                    const x = x0 + c * (pw + gap)
                    if (ok(x, y)) slots.push({ x, y, row, d: Math.abs(x - mid) })
                }
            slots.sort((p, q) => p.row - q.row || p.d - q.d)
            if (slots.length) faces.push({ n, a, bb, o0, slots })
        }
        // every slot, in order, with an id that stays the same for this home ("face:slot") and
        // its box in the scene (for the editor's markings: lifted onto the ground like the home)
        const all = []
        faces.forEach((f, fi) =>
            f.slots.forEach((sl, si) => {
                const c = f.o0.clone().addScaledVector(f.a, sl.x).addScaledVector(f.bb, sl.y).addScaledVector(f.n, 6)
                const m = basis(c, f.bb, f.a, f.n)
                const world = m.clone().premultiply(new THREE.Matrix4().makeTranslation(0, BASE + 10, 0)).multiply(new THREE.Matrix4().makeScale(ph, pw, 6))
                all.push({ id: fi + ":" + si, face: f, sl, m, center: c.clone().add(new THREE.Vector3(0, BASE + 10, 0)).toArray(), box: world.toArray() })
            })
        )
        const slots = all.slice(0, 120)
        const max = slots.length
        let use
        if (Array.isArray(ids)) {
            const want2 = new Set(ids)
            use = slots.filter((x) => want2.has(x.id))
        } else {
            const n = want == null ? Math.min(12, faces[0] ? faces[0].slots.length : 0) : Math.max(0, Math.min(max, Math.round(want)))
            use = slots.slice(0, n)
        }
        const boxes = use.map((x) => [ph, pw, 5, x.m])
        // where the solar line starts: the lowest middle of the field on the first face in use
        let anchor = null
        if (use.length) {
            const f = use[0].face
            const on = use.filter((x) => x.face === f)
            const ub = boxOf(on.map((u) => [u.sl.x, u.sl.y]))
            anchor = f.o0.clone().addScaledVector(f.a, (ub[0] + ub[2]) / 2).addScaledVector(f.bb, ub[1] - ph / 2 - 12).addScaledVector(f.n, 8)
        }
        return {
            mesh: boxes.length ? boxesMesh(boxes, LOOK.panels) : null,
            count: use.length,
            anchor,
            max,
            used: use.map((x) => x.id),
            slots: slots.map((x) => ({ id: x.id, center: x.center, box: x.box })),
        }
    }

    // ---- the front door: on the street wall, near its middle (and away from the Sett's side)
    root.updateMatrixWorld(true)
    const homeBox = new THREE.Box3()
    lift.children.filter((c) => c.name === "home").forEach((c) => homeBox.expandByObject(c))
    const zFront = frontWall ? -frontWall.d0 : homeBox.min.z
    // the openings: every window place is a slot that holds a window, the door or nothing.
    // The door goes on the street wall's ground floor, in the slot a little right of its
    // middle; what you set (opts.openings: { id: "window" | "door" | "none" }) wins
    const UP = new THREE.Vector3(0, 1, 0)
    const openings = homeWins.map((w) => ({ w, m: w[4], id: w[4].id, f: w[4].f, type: "window" }))
    // openings you added yourself (opts.extraOpenings: [{ wall, f, uc, type }]): anywhere on a wall
    for (const e of o.extraOpenings || []) {
        const pl = placeOn(e.wall, e.f, e.uc)
        if (pl) openings.push({ w: pl.w, m: pl.m, id: "x:" + e.wall + ":" + e.f + ":" + Math.round(e.uc), f: e.f, type: e.type || "window", extra: true })
    }
    let freeDoor = null
    if (frontWall) {
        const { ub, ring } = frontWall
        const want = (ub[0] + ub[2]) / 2 + Math.min(120, (ub[2] - ub[0]) / 4)
        let best = null
        for (const op of openings) if (op.f === 0 && op.m.ring === ring && (!best || Math.abs(op.m.uc - want) < Math.abs(best.m.uc - want))) best = op
        if (best) best.type = "door"
        // a street wall too narrow for a slot still gets its door
        else freeDoor = { ...frontWall, uc: want }
    }
    const asked = o.openings || {}
    for (const op of openings) {
        if (asked[op.id]) op.type = asked[op.id]
        if (op.type === "door" && op.f > 0) op.type = "window" // doors only downstairs
    }
    const doorBox = (m) => {
        const c = new THREE.Vector3().addScaledVector(m.u, m.uc).addScaledVector(m.nh, m.d0 + 3)
        c.y = 110
        return basis(c, m.u, UP, m.nh)
    }
    const homeG = lift.children.find((c2) => c2.name === "home")
    const doors = openings.filter((op) => op.type === "door").map((op) => ({ m: doorBox(op.m), at: op.m }))
    if (freeDoor) doors.push({ m: doorBox(freeDoor), at: freeDoor })
    if (doors.length) homeG.add(boxesMesh(doors.map((d) => [100, 220, 10, d.m]), LOOK.door))
    const wm = boxesMesh(openings.filter((op) => op.type === "window").map((op) => op.w), LOOK.windows)
    if (wm) homeG.add(wm)
    homeInfo.windows = openings.filter((op) => op.type === "window").length
    // the door the energy goes to: the one on the street wall, else the first
    const main = doors.find((d) => frontWall && d.at.ring === frontWall.ring) || doors[0]
    const door = main ? new THREE.Vector3().addScaledVector(main.at.u, main.at.uc).addScaledVector(main.at.nh, main.at.d0) : null
    const doorN = main ? main.at.nh.clone() : null
    // for the editor: each slot's place, and a box the size of a window and of a door there
    const LIFTW = new THREE.Matrix4().makeTranslation(0, BASE + 10, 0)
    homeInfo.openings = openings.map((op) => {
        const m = op.m
        const c = new THREE.Vector3().addScaledVector(m.u, m.uc).addScaledVector(m.nh, m.d0 + 6)
        c.y = m.c.y
        const win = basis(c, m.u, UP, m.nh).premultiply(LIFTW).multiply(new THREE.Matrix4().makeScale(m.w + 10, m.h + 10, 8))
        const dc = c.clone()
        dc.y = 110
        const dr = basis(dc, m.u, UP, m.nh).premultiply(LIFTW).multiply(new THREE.Matrix4().makeScale(110, 230, 8))
        const wk = homeWalls[op.extra ? +op.id.split(":")[1] : +op.id.split(":")[0]]
        return { id: op.id, type: op.type, f: op.f, extra: !!op.extra, pk: wk ? wk.pk : null, wall: op.extra ? +op.id.split(":")[1] : null, uc: m.uc, center: c.clone().add(new THREE.Vector3(0, BASE + 10, 0)).toArray(), win: win.toArray(), door: dr.toArray() }
    })

    // ---- the Sett, its pole and the car: where asked, else the best spot in front of the home
    // what lies at a point: a building, or the kind of ground (null outside the diorama)
    const kindAt = (x, z) => {
        if (Math.abs(x) > H || Math.abs(z) > H) return null
        if (kept.some((b) => b.fp.some((p) => inPoly(x, z, p)))) return "building"
        for (const g of groundT) if (inPoly(x, z, g)) return g.kind
        return "none"
    }
    const spotOf = (k) => (k === null ? 50 : k === "building" ? 100 : k === "none" ? 3 : KIND[k].spot)
    const Y = new THREE.Vector3(0, 1, 0)
    let settAt = null, settRot = 0, settNote = ""
    let checkPlace = null
    if (o.sett) {
        const cl = settCluster()
        // the Sett's and the car's boxes, turned, as sample points around the origin
        const samples = (rot) => {
            const out = []
            for (const [a0, b0, a1, b1, wgt] of cl.footprints)
                for (let px = a0; px <= a1; px += 60)
                    for (let pz = b0; pz <= b1; pz += 60) out.push([new THREE.Vector3(px, 0, pz).applyAxisAngle(Y, (rot * Math.PI) / 2), wgt])
            return out
        }
        // the Sett itself may not stand in a building or the water; the car is the driver's business
        checkPlace = (x, z, rot) => {
            const bad = samples(rot).filter(([, w]) => w === 2).some(([p]) => { const k = kindAt(x + p.x, z + p.z); return k === "building" || k === "water" || k === null })
            return bad ? "Daar past de Sett niet: hij zou (deels) in een gebouw, in het water of buiten het gebied staan." : ""
        }
        if (o.settAt) {
            settRot = ((Math.round(o.settAt.rot || 0) % 4) + 4) % 4
            const sb = settBlock(o.settAt.x, o.settAt.z, settRot)
            settAt = new THREE.Vector3(sb.x, 0, sb.z)
            settNote = checkPlace(settAt.x, settAt.z, settRot)
        } else {
            const pts = samples(0)
            const x0 = homeBox.min.x - 200, x1 = homeBox.max.x + 200
            let best = Infinity
            for (let z = zFront - 40 - cl.reach; z > zFront - 1400; z -= 50) {
                for (let x = x0; x <= x1; x += 50) {
                    let sc = 0, n = 0
                    for (const [p, wgt] of pts) (sc += spotOf(kindAt(x + p.x, z + p.z)) * wgt), (n += wgt)
                    sc = sc / n + (zFront - z) / 400 + Math.abs(x - (homeBox.min.x + homeBox.max.x) / 2) / 900
                    if (sc < best) (best = sc), (settAt = new THREE.Vector3(x, 0, z))
                }
            }
            // on the grid: a cell's centre
            const sb = settBlock(settAt.x, settAt.z, 0)
            settAt.x = sb.x
            settAt.z = sb.z
        }
        const turn = (settRot * Math.PI) / 2
        const R3 = (x, y, z) => new THREE.Vector3(x, y, z).applyAxisAngle(Y, turn)
        cl.group.position.copy(settAt)
        cl.group.rotation.y = turn
        lift.add(cl.group)
        // energy, as on the hero: sun from the panels to the Sett, the Sett into the home
        const bat = cl.battery.clone().applyAxisAngle(Y, turn).add(settAt)
        if (homeInfo.panelAnchor) {
            const p0 = homeInfo.panelAnchor
            const zIn = Math.max(zFront + 70, Math.min(p0.z, homeBox.max.z - 70))
            const side = bat.clone().add(R3(-47, 0, 0))
            const run = [p0, new THREE.Vector3(p0.x, 8, p0.z), new THREE.Vector3(p0.x, 8, zIn), new THREE.Vector3(side.x, 8, zIn), new THREE.Vector3(side.x, 8, side.z), new THREE.Vector3(side.x, -2, side.z)]
            lift.add(energyLine(dedupe(run), C.energyDay, Object.assign({ name: "energy_solar" }, LINE)))
            lift.add(originDot(p0, "energy_solar"))
        }
        if (door) {
            const out = bat.clone().add(R3(84, 0, 0))
            const before = door.clone().addScaledVector(doorN, 45)
            const run = [bat, new THREE.Vector3(bat.x, 8, bat.z), new THREE.Vector3(out.x, 8, out.z), new THREE.Vector3(out.x, 8, before.z), new THREE.Vector3(before.x, 8, before.z), door.clone().addScaledVector(doorN, 4).setY(8), door.clone().addScaledVector(doorN, -4).setY(22)]
            lift.add(energyLine(dedupe(run), C.green, Object.assign({ name: "energy_flow" }, LINE)))
        }
        lift.add(originDot(bat, "energy_flow"))
    }

    // ---- the base and the ground pieces, clipped to the square
    // the Sett's pit: the ground is open over the unit, as on the particulieren hero, so you look
    // into it (and its lid doesn't fight the lawn)
    const pit = settAt ? pitRect(settAt, settRot) : null
    root.add(slab({ w: 2 * H, d: 2 * H, depth: BASE + 2, radius: 1, bevel: 0, y: -2, top: "#DCDCE1", side: "#BFC0C7", sideName: "groundSide", holes: pit ? [{ x0: pit[0], z0: pit[1], x1: pit[2], z1: pit[3] }] : [] }))
    const byKind = {}
    const shapeOf = (outerRing, holeRings, box) => {
        const outer = clean(clipBox(outerRing, ...box))
        if (outer.length < 3 || Math.abs(ringArea(outer)) < 400) return null
        const sh = new THREE.Shape(outer.map(([x, z]) => new THREE.Vector2(x, z)))
        for (const h of holeRings) {
            const hc = clean(clipBox(h, ...box))
            if (hc.length >= 3 && Math.abs(ringArea(hc)) > 100) sh.holes.push(new THREE.Path(hc.map(([x, z]) => new THREE.Vector2(x, z))))
        }
        return sh
    }
    for (const g of groundT) {
        if (g.box[2] < -H || g.box[0] > H || g.box[3] < -H || g.box[1] > H) continue
        // the square, or (over the pit) the square minus the pit, as four strips around it
        const touches = pit && !(g.box[2] < pit[0] || g.box[0] > pit[2] || g.box[3] < pit[1] || g.box[1] > pit[3])
        const regions = !touches
            ? [[-H, -H, H, H]]
            : [[-H, -H, pit[0], H], [pit[2], -H, H, H], [pit[0], -H, pit[2], pit[1]], [pit[0], pit[3], pit[2], H]].map((r) => [Math.max(-H, r[0]), Math.max(-H, r[1]), Math.min(H, r[2]), Math.min(H, r[3])])
        for (const r of regions) {
            if (r[0] >= r[2] || r[1] >= r[3]) continue
            const sh = shapeOf(g.outer, g.holes, r)
            if (sh) (byKind[g.kind] = byKind[g.kind] || []).push(sh)
        }
    }
    for (const [k, shapes] of Object.entries(byKind)) {
        const K = KIND[k]
        const depth = K.top + 2 // down to the base
        const geo = new THREE.ExtrudeGeometry(shapes, { depth, bevelEnabled: false, curveSegments: 1 })
        geo.rotateX(Math.PI / 2)
        const m = new THREE.Mesh(geo, [mat(K.color, { name: K.name }), mat(shade(K.color, -0.06), { name: K.name })])
        m.position.y = K.top
        m.receiveShadow = true
        m.name = "ground_" + k
        root.add(m)
    }

    // ---- the placing grid: 1 m cells around the home, wherever the Sett may stand, and the
    // cell the Sett is on marked in green
    if (o.grid) {
        const gx0 = cellEdge(Math.max(-H, homeBox.min.x - 1200)), gx1 = cellEdge(Math.min(H, homeBox.max.x + 1200))
        const gz0 = cellEdge(Math.max(-H, Math.min(homeBox.min.z, settAt ? settAt.z : homeBox.min.z) - 1500)), gz1 = cellEdge(Math.min(H, homeBox.max.z + 1200))
        const lines = new Map()
        const lineAt = (key, w, d, x, y, z) => {
            const prev = lines.get(key)
            if (!prev || prev[4] < y) lines.set(key, [w, 1.6, d, x, y, z])
        }
        for (let x = gx0; x < gx1; x += CELL)
            for (let z = gz0; z < gz1; z += CELL) {
                const k = kindAt(x + CELL / 2, z + CELL / 2)
                if (k === null || k === "building" || k === "water") continue
                const y = (k === "none" ? 0 : KIND[k].top - 10) + 1.5
                lineAt("h" + x + "," + z, CELL + 2, 2.4, x + CELL / 2, y, z)
                lineAt("h" + x + "," + (z + CELL), CELL + 2, 2.4, x + CELL / 2, y, z + CELL)
                lineAt("v" + x + "," + z, 2.4, CELL + 2, x, y, z + CELL / 2)
                lineAt("v" + (x + CELL) + "," + z, 2.4, CELL + 2, x + CELL, y, z + CELL / 2)
            }
        const boxes = [...lines.values()].map(([w, h, d, x, y, z]) => [w, h, d, new THREE.Matrix4().makeTranslation(x, y, z)])
        const gm = boxesMesh(boxes, named("placeGrid", "#FFFFFF"))
        if (gm) {
            gm.castShadow = false
            gm.name = "placeGrid"
            lift.add(gm)
        }
    }

    // ---- trees: the BGT's, kept clear of the home, the Sett and the car
    const planted = []
    if (o.trees) {
        const r = rng(Math.round(X0 + Y0))
        const clear = new THREE.Box3()
        if (settAt) clear.setFromCenterAndSize(settAt.clone(), new THREE.Vector3(1500, 10, 1500))
        treesT.forEach(([x, z], i) => {
            if (Math.abs(x) > H - 150 || Math.abs(z) > H - 150) return
            if (kept.some((b) => b.fp.some((p) => inPoly(x, z, p) || ringDist(x, z, p.outer) < 120))) return
            if (!clear.isEmpty() && clear.containsPoint(new THREE.Vector3(x, 5, z))) return
            const t = tree(r, 0.95 + r() * 0.3)
            t.name = "tree_" + i
            t.position.set(x, -1, z)
            lift.add(t)
            planted.push([x, z])
        })
    }

    // ---- without the neighbours: always some trees and shrubs in the gardens and the green
    // around the home, clear of the home, the Sett and the car, the street and each other
    if (!o.neighbours) {
        const r = rng(Math.round(X0 * 7 + Y0 * 3))
        const free = new THREE.Box3()
        if (settAt) free.setFromCenterAndSize(settAt.clone(), new THREE.Vector3(1500, 10, 1500))
        const reach = 1900
        const bx0 = Math.max(-H + 200, homeBox.min.x - reach), bx1 = Math.min(H - 200, homeBox.max.x + reach)
        const bz0 = Math.max(-H + 200, homeBox.min.z - reach), bz1 = Math.min(H - 200, homeBox.max.z + reach)
        const greenAt = (x, z) => {
            const k = kindAt(x, z)
            return k === "yard" || k === "green"
        }
        const roomAt = (x, z, gap, clearHome) => {
            if (!greenAt(x, z)) return false
            if (!free.isEmpty() && free.containsPoint(new THREE.Vector3(x, 5, z))) return false
            if (kept.some((b) => b.fp.some((p) => inPoly(x, z, p) || ringDist(x, z, p.outer) < clearHome))) return false
            return planted.every(([px, pz]) => Math.hypot(px - x, pz - z) > gap)
        }
        let trees = 0, shrubs = 0
        for (let i = 0; i < 900 && (trees < (o.trees ? 7 : 0) || shrubs < 16); i++) {
            const x = bx0 + r() * (bx1 - bx0), z = bz0 + r() * (bz1 - bz0)
            if (o.trees && trees < 7 && roomAt(x, z, 520, 260) && greenAt(x + 120, z) && greenAt(x - 120, z) && greenAt(x, z + 120) && greenAt(x, z - 120)) {
                const t = tree(r, 0.9 + r() * 0.35)
                t.name = "tree_g" + trees++
                t.position.set(x, -1, z)
                lift.add(t)
                planted.push([x, z])
            } else if (shrubs < 16 && roomAt(x, z, 160, 90)) {
                // a few bushes together, a little border
                const n = 2 + Math.floor(r() * 3), ang = r() * Math.PI
                for (let k = 0; k < n; k++) {
                    const bx = x + Math.cos(ang) * k * 62, bz = z + Math.sin(ang) * k * 62
                    if (!greenAt(bx, bz)) break
                    const bsh = bush(r, 1.1 + r() * 0.4)
                    bsh.position.set(bx, -1, bz)
                    lift.add(bsh)
                }
                planted.push([x, z])
                shrubs++
            }
        }
    }

    // ---- framing: the home and the Sett, with some room
    const focusBox = homeBox.clone()
    if (settAt) focusBox.expandByPoint(settAt.clone().add(new THREE.Vector3(-650, 0, -450)))
    focusBox.expandByVector(new THREE.Vector3(250, 0, 250))
    root.userData.frame = { min: focusBox.min.toArray(), max: focusBox.max.toArray() }

    const a = home.attrs
    return {
        group: root,
        // can the Sett stand at this cell, turned so? "" if so, else why not
        check: (x, z, rot = 0) => {
            if (!checkPlace) return ""
            const r = ((Math.round(rot) % 4) + 4) % 4
            const sb = settBlock(x, z, r)
            return checkPlace(sb.x, sb.z, r)
        },
        // the height of the ground's top at a point, in the scene (for markings on it)
        // the home wall under a point in the scene: { wall, f, uc, ok, box } (ok: a window fits there)
        wallAt: (p) => {
            const y = p.y - BASE - 10
            for (const W of Object.values(homeWalls)) {
                if (Math.abs(p.x * W.nh.x + p.z * W.nh.z - W.d0) > 25) continue
                const uc = p.x * W.u.x + p.z * W.u.z
                if (!inRing(uc, y, W.o2)) continue
                const f = Math.max(0, Math.min(W.floors - 1, Math.floor(y / W.fh)))
                const ucs = Math.round(uc / 5) * 5
                const pl = placeOn(W.wi, f, ucs)
                const box = pl ? basis(pl.m.c.clone().addScaledVector(W.nh, 4), W.u, new THREE.Vector3(0, 1, 0), W.nh).premultiply(new THREE.Matrix4().makeTranslation(0, BASE + 10, 0)).multiply(new THREE.Matrix4().makeScale(115, pl.m.h + 10, 8)).toArray() : null
                return { wall: W.wi, pk: W.pk, f, uc: ucs, ok: !!pl, box }
            }
            return null
        },
        groundY: (x, z) => {
            const k = kindAt(x, z)
            return BASE + 10 + (k && KIND[k] ? KIND[k].top - 10 : 0)
        },
        info: {
            address: addr.name,
            pand: home.id.replace("NL.IMBAG.Pand.", ""),
            year: a.oorspronkelijkbouwjaar || null,
            roof: { slanted: "schuin dak", "multiple horizontal": "platte daken, op verschillende hoogtes", "single horizontal": "plat dak", horizontal: "plat dak" }[a.b3_dak_type] || a.b3_dak_type || null,
            height: a.b3_h_nok != null ? a.b3_h_nok - home.ground : a.b3_h_dak_max != null ? a.b3_h_dak_max - home.ground : null,
            floors: a.b3_bouwlagen || null,
            area: a.b3_opp_grond || null,
            panels: homeInfo.panels,
            maxPanels: homeInfo.maxPanels || 0,
            sett: settAt ? { x: settAt.x, z: settAt.z, rot: settRot, note: settNote } : null,
            slots: homeInfo.slots || [],
            openings: homeInfo.openings || [],
            panelIds: homeInfo.panelIds || [],
            buildings: kept.length,
            trees: lift.children.filter((c) => /^tree_/.test(c.name)).length,
        },
    }
}
const LINE = { r: 2.8, radial: 6, segLen: 6, beads: false }
// the placing grid: 1 m cells; a cell's centre is where the Sett stands
const CELL = 100
const cellEdge = (v) => Math.floor(v / CELL) * CELL
export const cellCentre = (v) => cellEdge(v) + CELL / 2
// the Sett always fills a whole block of cells: as many as its pit needs (turned with it),
// centred in them. From any point near where you want it: the block around that point
export function settBlock(x, z, rot = 0) {
    const b = P.settBox
    let w = b.max.x - b.min.x, d = b.max.z - b.min.z
    if (rot % 2) [w, d] = [d, w]
    const nx = Math.ceil((w + 4) / CELL), nz = Math.ceil((d + 4) / CELL)
    const x0 = Math.round((x - (nx * CELL) / 2) / CELL) * CELL, z0 = Math.round((z - (nz * CELL) / 2) / CELL) * CELL
    return { x: x0 + (nx * CELL) / 2, z: z0 + (nz * CELL) / 2, x0, z0, x1: x0 + nx * CELL, z1: z0 + nz * CELL, nx, nz }
}
const BASE = 45
function dedupe(pts) {
    return pts.filter((p, i) => i === 0 || p.distanceTo(pts[i - 1]) > 1)
}
function pitRect(at, rot) {
    const b = P.settBox, c = P.settCenter, pad = 2
    const pts = [[b.min.x - c.x - pad, b.min.z - c.z - pad], [b.max.x - c.x + pad, b.max.z - c.z + pad]].map(([x, z]) => new THREE.Vector3(x, 0, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), (rot * Math.PI) / 2))
    return [Math.min(pts[0].x, pts[1].x) + at.x, Math.min(pts[0].z, pts[1].z) + at.z, Math.max(pts[0].x, pts[1].x) + at.x, Math.max(pts[0].z, pts[1].z) + at.z]
}
function polys(geom) {
    if (!geom) return []
    if (geom.type === "Polygon") return [geom.coordinates]
    if (geom.type === "MultiPolygon") return geom.coordinates
    return []
}

// the particulieren hero's Sett corner: the Sett and its pole, the car on the cable, the
// charge line, in the homepage colours; its origin is the Sett, the home lies towards +z
function settCluster() {
    const g = new THREE.Group()
    g.name = "sett"
    const set = homeSet({ carOn: true, trees: false, bushes: false, cable: true })
    // homeSet brings the homepage's own house and path too: this scene has the real home
    const drop = [set.children[0], set.children[3]]
    drop.forEach((c) => set.remove(c))
    set.traverse((o) => o.isMesh && /^Pipe\.002/.test(o.name) && (o.visible = false))
    g.add(set)
    const W = (x, y, z) => v(x - P.settCenter.x, y - GRADE, z - P.settCenter.z)
    const origin = new THREE.Vector3(P.settCenter.x, GRADE, P.settCenter.z)
    const socket = new THREE.Box3().setFromObject(P.parts["Extruded.009"]).getCenter(new THREE.Vector3())
    const cl = cableCenterline(P.parts["Pipe.002"], socket)
    const cablePts = cl.points.map((p) => p.clone().sub(origin))
    g.add(chargeCable(cablePts, cl.radius * 2.6))
    const battery = W(-2, 72, -12)
    const toSocket = filletPath([battery, W(-2, 82, -12), W(-39, 82, -12), W(-39, 82, 172), W(-39, socket.y - 4, 172)], 12)
    g.add(energyLine(toSocket.concat([cablePts[0]]), C.green, Object.assign({ name: "energy_flow" }, LINE)))
    homeSett(g)
    // where it stands: the Sett (with its pole) and the car, as boxes around the origin
    g.updateMatrixWorld(true)
    const settB = new THREE.Box3().setFromObject(set.children[0])
    set.children.slice(1, 2).forEach((c) => settB.union(new THREE.Box3().setFromObject(c)))
    const carB = new THREE.Box3().setFromObject(set.children[set.children.length - 1])
    return {
        group: g,
        battery,
        footprints: [
            [settB.min.x, settB.min.z, settB.max.x, settB.max.z, 2],
            [carB.min.x, carB.min.z, carB.max.x, carB.max.z, 1],
        ],
        reach: Math.max(settB.max.z, carB.max.z),
    }
}
