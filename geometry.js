// Angles in radians. Keep the vertical projection one-to-one at full lift.
const maxTilt = Math.PI / 12
const maxCurl = Math.PI * 0.45
const edgeFraction = 0.78
const cornerFraction = 1.24

// UV starts at the top left. Measure lengths in paper widths so a corner
// bends along a physical 45° diagonal even on a narrow test strip.
export function deform(u, v, aspect, [anchorU, anchorV, curl, tilt]) {
  if (curl === 0 && tilt === 0) return [u, v, 0, 1]

  const axisX = 2 * anchorU - 1
  const axisY = 2 * anchorV - 1
  const length = Math.hypot(axisX, axisY)
  const dx = axisX / length
  const dy = axisY / length
  const inward = (anchorU - u) * dx + (anchorV - v) * dy / aspect
  const span = Math.abs(dx) + Math.abs(dy) / aspect

  let angle, retreat, height
  if (tilt > 0) {
    const distance = span - inward
    angle = maxTilt * tilt
    retreat = distance * (1 - Math.cos(angle))
    height = distance * Math.sin(angle)
  } else {
    const width = (0.26 + 0.74 * curl) * (length > 1
      ? cornerFraction * Math.min(1, 1 / aspect) / length
      : edgeFraction * span)
    const arc = width - inward
    if (arc <= 0) return [u, v, 0, 1]

    const radius = width / (maxCurl * curl)
    angle = arc / radius
    retreat = arc - radius * Math.sin(angle)
    // 1 - cos(angle) loses precision near the join, especially in f32.
    const halfSine = Math.sin(angle / 2)
    height = 2 * radius * halfSine * halfSine
  }
  return [u - dx * retreat, v - dy * retreat * aspect, height, Math.cos(angle)]
}

export const geometryWGSL = `
fn deform(uv: vec2f, aspect: f32, bend: vec4f) -> vec4f {
  if (bend.z == 0.0 && bend.w == 0.0) { return vec4f(uv, 0.0, 1.0); }

  let axis = 2.0 * bend.xy - vec2f(1.0);
  let axisLength = length(axis);
  let direction = axis / axisLength;
  let dimensions = vec2f(1.0, 1.0 / aspect);
  let inward = dot((bend.xy - uv) * dimensions, direction);
  let span = dot(abs(direction), dimensions);

  var angle: f32;
  var retreat: f32;
  var height: f32;
  if (bend.w > 0.0) {
    let distanceFromPivot = span - inward;
    angle = ${maxTilt} * bend.w;
    retreat = distanceFromPivot * (1.0 - cos(angle));
    height = distanceFromPivot * sin(angle);
  } else {
    let width = (0.26 + 0.74 * bend.z) * select(${edgeFraction} * span,
      ${cornerFraction} * min(1.0, dimensions.y) / axisLength, axisLength > 1.0);
    let arc = width - inward;
    if (arc <= 0.0) { return vec4f(uv, 0.0, 1.0); }

    let radius = width / (${maxCurl} * bend.z);
    angle = arc / radius;
    retreat = arc - radius * sin(angle);
    let halfSine = sin(angle * 0.5);
    height = 2.0 * radius * halfSine * halfSine;
  }
  return vec4f(uv - direction * retreat / dimensions, height, cos(angle));
}
`
