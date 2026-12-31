// The shape of the sheet. A pose is eleven numbers: how far each of the four
// corners and four edges is curled up (0 to 1), the tilt of the whole sheet,
// and the edge or corner that the tilt lifts.
const maxTilt = Math.PI / 12
const maxCurl = Math.PI * 0.45
const edgeFraction = 0.78
const cornerFraction = 1.24
export const anchors = [[0, 0], [1, 0], [0, 1], [1, 1], [0, .5], [1, .5], [.5, 0], [.5, 1]]
export const anchorIndex = ([u, v]) => anchors.findIndex(a => a[0] === u && a[1] === v)
export const flatSheet = Object.freeze([0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1])
export const isFlat = bend => bend.slice(0, 9).every(v => v === 0)

const direction = ([u, v], aspect) => {
  const x = 2 * u - 1, y = 2 * v - 1, length = Math.hypot(x, y)
  return { dx: x / length, dy: y / length, length, span: (Math.abs(x) + Math.abs(y) / aspect) / length }
}
// How far in from its corner or edge a curl begins, in paper widths.
const widthOf = (curl, { length, span }, aspect) => (0.26 + 0.74 * curl) * (length > 1
  ? cornerFraction * Math.min(1, 1 / aspect) / length : edgeFraction * span)

// UV starts at the top left. Lengths are in paper widths, so a corner bends
// along a physical 45° diagonal whatever the proportions of the sheet.
// Returns u, v, height, and the cosine of the slope.
export function deform(u, v, aspect, bend) {
  let mu = 0, mv = 0, sum = 0, square = 0, cosine = 1
  for (let i = 0; i < 8; i++) {
    const curl = bend[i]
    if (!(curl > 0)) continue
    const a = anchors[i], d = direction(a, aspect), width = widthOf(curl, d, aspect)
    const arc = width - (a[0] - u) * d.dx - (a[1] - v) * d.dy / aspect
    if (arc <= 0) continue
    const radius = width / (maxCurl * curl), angle = arc / radius
    // 1 - cos(angle) loses precision near the join, especially in f32.
    const half = Math.sin(angle / 2), height = 2 * radius * half * half, retreat = arc - radius * Math.sin(angle)
    mu += d.dx * retreat; mv += d.dy * retreat
    sum += height; square += height * height; cosine *= Math.cos(angle)
  }
  // Where curls meet, their heights join as a smooth crest.
  let z = Math.sqrt(square)
  const share = sum > 0 ? z / sum : 0
  let x = u - mu * share, y = v - mv * share * aspect
  const tilt = bend[8]
  if (tilt > 0) {
    // Turn the sheet, curls included, about the edge that stays on the board.
    const a = [bend[9], bend[10]], d = direction(a, aspect), angle = maxTilt * tilt, c = Math.cos(angle), s = Math.sin(angle)
    const reach = d.span - (a[0] - x) * d.dx - (a[1] - y) * d.dy / aspect
    const retreat = reach * (1 - c) + z * s
    x -= d.dx * retreat; y -= d.dy * retreat * aspect
    z = reach * s + z * c
    cosine *= c
  }
  return [x, y, z, cosine]
}

// The highest point of the sheet. A curl is highest at its own corner or edge.
export const peak = (bend, aspect) => isFlat(bend) ? 0 : Math.max(...anchors.map(([u, v]) => deform(u, v, aspect, bend)[2]))

// Paper has to rest somewhere. Pulling one side far over draws the opposite
// curls down again, so a flat part always remains between them.
export function makeRoom(lift, held, aspect) {
  const [u, v] = anchors[held], mine = direction(anchors[held], aspect), next = [...lift]
  for (let j = 0; j < 8; j++) {
    if (j === held || !(lift[j] > 0)) continue
    const [p, q] = anchors[j], other = direction(anchors[j], aspect)
    // Opposite: across the sheet from the edge or corner being pulled.
    const across = (u !== .5 && p === 1 - u && (v === .5 || q === .5 || q === 1 - v)) || (v !== .5 && q === 1 - v && (u === .5 || p === .5 || p === 1 - u))
    if (!across) continue
    // Compare both along the direction of the edge, or along the diagonal.
    const edge = mine.length === 1 ? mine : other
    const k = d => edge.length === 1 && d.length > 1 ? d.length : 1
    const room = edge.span * (mine.length === other.length ? .94 : 1.15)
    const free = room - widthOf(lift[held], mine, aspect) * k(mine)
    const full = widthOf(1, other, aspect) * k(other)
    next[j] = Math.max(0, Math.min(lift[j], (free / full - .26) / .74))
  }
  return next
}

export const geometryWGSL = /* wgsl */`
fn curled(uv: vec2f, aspect: f32, corners: vec4f, edges: vec4f) -> vec4f {
  let dimensions = vec2f(1.0,1.0/aspect);
  var moved = vec2f(0); var sum = 0.0; var square = 0.0; var cosine = 1.0;
  for (var i=0; i<8; i++) {
    let k = i&3; let curl = select(corners[k],edges[k],i > 3);
    if (curl <= 0.0) { continue; }
    let side = f32(k&1);
    var anchor = vec2f(side,f32(k>>1u));
    if (i > 3) { anchor = select(vec2f(.5,side),vec2f(side,.5),k < 2); }
    let axis = 2.0*anchor-1.0; let size = length(axis); let toward = axis/size;
    let width = (.26+.74*curl)*select(${edgeFraction}*dot(abs(toward),dimensions),${cornerFraction}*min(1.0,dimensions.y)/size,size > 1.0);
    let arc = width-dot((anchor-uv)*dimensions,toward);
    if (arc <= 0.0) { continue; }
    let radius = width/(${maxCurl}*curl); let angle = arc/radius;
    let half = sin(angle*.5); let height = 2.0*radius*half*half;
    moved += toward*(arc-radius*sin(angle));
    sum += height; square += height*height; cosine *= cos(angle);
  }
  let z = sqrt(square);
  return vec4f(uv-moved*select(0.0,z/max(sum,1e-20),sum > 0.0)/dimensions,z,cosine);
}
// Whether any of these curls reaches this place. A tighter one reaches further.
fn liftedBy(uv: vec2f, aspect: f32, corners: vec4f, edges: vec4f) -> bool {
  let dimensions = vec2f(1.0,1.0/aspect);
  for (var i=0; i<8; i++) {
    let k = i&3; let curl = select(corners[k],edges[k],i > 3); if (curl <= 0.0) { continue; }
    let side = f32(k&1); var anchor = vec2f(side,f32(k>>1u)); if (i > 3) { anchor = select(vec2f(.5,side),vec2f(side,.5),k < 2); }
    let axis = 2.0*anchor-1.0; let size = length(axis); let toward = axis/size;
    let width = (.26+.74*curl)*select(${edgeFraction}*dot(abs(toward),dimensions),${cornerFraction}*min(1.0,dimensions.y)/size,size > 1.0);
    if (width-dot((anchor-uv)*dimensions,toward) > -.001) { return true; }
  }
  return false;
}
fn deform(uv: vec2f, aspect: f32, corners: vec4f, edges: vec4f, pivot: vec2f, tilt: f32) -> vec4f {
  var s = vec4f(uv,0.0,1.0);
  if (any(corners > vec4f(0)) || any(edges > vec4f(0))) { s = curled(uv,aspect,corners,edges); }
  if (tilt <= 0.0) { return s; }
  let dimensions = vec2f(1.0,1.0/aspect);
  let axis = 2.0*pivot-1.0; let toward = axis/length(axis);
  let a = ${maxTilt}*tilt; let c = cos(a); let n = sin(a);
  let reach = dot(abs(toward),dimensions)-dot((pivot-s.xy)*dimensions,toward);
  return vec4f(s.xy-toward*(reach*(1.0-c)+s.z*n)/dimensions,reach*n+s.z*c,s.w*c);
}
`
