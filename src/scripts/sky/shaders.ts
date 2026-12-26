/**
 * GLSL for the live sky. Three passes, all in linear light:
 *
 *   gas    the nebula, half-float, possibly below screen resolution. Three textured
 *          sheets at different depths are warped, streamed and absorbed by dust.
 *          rgb is the light, alpha is how much of the far starlight gets through.
 *   stars  the gas is scaled up to the screen buffer and every star is added as a
 *          point, dimmed and reddened by that alpha.
 *   final  exposure, the headline's brightness limit, a film curve and sensor grain.
 */

/** Full-screen quad */
export const QUAD_VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/**
 * Defines: MODES (warp eddies used, 4 to 8), FLOW (0 or 1, the streaming), RELIEF
 * (steps marched onto the relief surface), DETAIL (octaves of fine filaments).
 */
export const GAS_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;

uniform sampler2D tGas;       // the Lagoon Nebula with its stars removed
uniform sampler2D tEnvelope;  // rgb: the same picture heavily blurred, a: relief height
uniform sampler2D tRidge;     // near dust: rgb light on its rim, a: thickness
uniform sampler2D tVeil;      // faint far haze
uniform sampler2D tFilament;  // tiling fine structure

uniform vec4 uModes[8];       // warp eddies: wave vector xy, amplitude, phase
uniform vec4 uCamera;         // x, y, z, roll
uniform float uCycle;         // two-phase flow clock, in cycles (wrapped on the CPU)
uniform vec2 uTurn;           // how far the flow pattern turns per cycle: gas, ridge
uniform vec4 uGasBox;         // centre xy and half size xy, in screen heights
uniform vec4 uRidgeBox;
uniform vec4 uVeilBox;
uniform float uAspect;
uniform float uDetail;        // strength of the fine filaments
uniform vec4 uTextArea;       // centre xy and spread xy of the headline, in screen fractions
uniform vec2 uTextHold;       // half size xy of the part of it held back in full
uniform float uCeiling;       // brightest the broad glow may be there

// Depths, in the units the camera moves in
const float Z_VEIL = 7.0;
const float Z_GLOW = 4.4;
const float Z_GAS = 3.0;
const float Z_RIDGE = 1.55;
const vec3 LUMA = vec3(0.3, 0.5, 0.2);

// sRGB to linear, polynomial fit
vec3 toLinear(vec3 c) {
  return c * c * (c * 0.305306011 + 0.682171111) + c * 0.012522878;
}

// A sum of divergence-free eddies: a bounded, smooth displacement that shears and
// folds the gas but never tears it or lets it drift away.
vec2 warp(vec2 p, float seed) {
  vec2 d = vec2(0.0);
  for (int i = 0; i < MODES; i++) {
    vec4 m = uModes[i];
    vec2 q = p + d * 0.9; // nested: small eddies ride on the larger ones
    float phase = dot(m.xy, q) + m.w + seed * float(i * 2 + 1);
    d += vec2(-m.y, m.x) / length(m.xy) * m.z * cos(phase);
  }
  return d;
}

// Local direction the gas streams in during one flow cycle
vec2 stream(vec2 p, float angle) {
  vec2 a = vec2(
    sin(p.y * 9.1 + 1.3 * sin(p.x * 5.3 + angle) + angle),
    sin(p.x * 8.3 + 1.7 * sin(p.y * 6.1 - angle) - angle * 0.7)
  );
  vec2 b = vec2(cos(p.y * 23.0 + a.x * 2.0 + angle), cos(p.x * 21.0 + a.y * 2.0 - angle));
  return a * 0.65 + b * 0.35;
}

// Texture coordinate where the ray through screen point p meets a sheet at depth z.
// Written relative to the home camera, so parallax appears only as the camera moves.
vec2 onSheet(vec2 p, vec4 box, float z) {
  vec2 hit = p + (uCamera.xy - p * uCamera.z) / z;
  return ((hit - box.xy) / box.zw) * vec2(0.5, -0.5) + 0.5;
}

void main() {
  float cr = cos(uCamera.w), sr = sin(uCamera.w);
  vec2 p = mat2(cr, sr, -sr, cr) * ((vUv - 0.5) * vec2(uAspect, 1.0));

  // ---- Far veil: cool, almost colourless haze
  vec2 veilUv = onSheet(p, uVeilBox, Z_VEIL);
  veilUv += warp(veilUv * vec2(1.87, 1.0) * 0.8, 2.1) * vec2(0.54, 1.0) * 0.8;
  vec3 veil = toLinear(texture(tVeil, veilUv).rgb);
  veil = mix(dot(veil, LUMA) * vec3(0.55, 0.85, 1.25), veil, 0.3);

  // ---- Main nebula: a deep glow seen through sculpted, nearer dust and rims
  float gasAspect = uGasBox.z / uGasBox.w;
  vec2 toUv = vec2(1.0 / gasAspect, 1.0);
  vec2 g = onSheet(p, uGasBox, Z_GAS);
  vec2 gp = g * vec2(gasAspect, 1.0);
  vec2 bend = warp(gp, 0.0);
  for (int i = 0; i < RELIEF; i++) { // march the ray onto the relief surface
    float height = texture(tEnvelope, g + bend * toUv).a;
    g = onSheet(p, uGasBox, Z_GAS + (0.5 - height) * 1.7);
  }
  gp = g * vec2(gasAspect, 1.0);
  vec2 w = g + bend * toUv;
  vec2 deep = onSheet(p, uGasBox, Z_GLOW) + (bend * 0.7 + warp(gp * 0.6, 4.0) * 0.25) * toUv;
  vec3 glowHere = toLinear(texture(tEnvelope, w).rgb) + 0.004;
  vec3 glowDeep = toLinear(texture(tEnvelope, deep).rgb) + 0.004;

  vec3 gas;
#if FLOW
  // Two copies of the picture stream along the flow half a cycle apart. Each fades
  // out before it has moved far enough to smear, so the streaming never ends.
  float offset = 0.5 + 0.5 * sin(gp.x * 3.7 + 2.0 * sin(gp.y * 2.9)); // no common pulse
  float ta = uCycle + offset, tb = ta + 0.5;
  float fa = fract(ta), fb = fract(tb);
  float wa = smoothstep(0.22, 0.78, 1.0 - abs(2.0 * fa - 1.0)), wb = 1.0 - wa;
  vec2 va = stream(gp + bend, floor(ta) * uTurn.x);
  vec2 vb = stream(gp + bend, floor(tb) * uTurn.x + 0.35);
  const float REACH = 0.009;
  vec3 ca = toLinear(texture(tGas, w - va * toUv * REACH * (fa - 0.5)).rgb);
  vec3 cb = toLinear(texture(tGas, w - vb * toUv * REACH * (fb - 0.5)).rgb);
  gas = ca * wa + cb * wb;
  // Give back the contrast that averaging the two copies loses
  vec3 smoothed = toLinear(textureLod(tGas, w, 4.5).rgb);
  float gain = 1.0 / sqrt(wa * wa + wb * wb);
  gas = max(smoothed + (gas - smoothed) * mix(1.0, gain, 0.6), gas * 0.35);
#else
  gas = toLinear(texture(tGas, w).rgb);
#endif
  vec3 ratio = min(gas / glowHere, vec3(1.8)); // structure without the broad glow
  float structure = dot(ratio, LUMA);

  // Fine filaments that ride on the gas and follow its contours
  vec2 fp = w * vec2(gasAspect, 1.0) + structure * 0.018;
  float f = texture(tFilament, fp * 3.3).r - 0.5;
#if DETAIL > 1
  f = f * 0.8 + (texture(tFilament, mat2(0.8, 0.6, -0.6, 0.8) * fp * 7.9 + f * 0.02).r - 0.5) * 0.9;
#endif
  ratio *= exp(f * uDetail * smoothstep(0.02, 0.5, structure));

  // The sheet thins out into darkness along its own structure, so it has no edge
  float edgeY = min(w.y, 1.0 - w.y);
  float fade = smoothstep(-0.14, 0.24, w.x + (structure - 0.5) * 0.10)
             * smoothstep(0.0, 0.10, min(edgeY, 1.0 - w.x));
  vec3 nebula = glowDeep * ratio * fade * vec3(0.90, 0.98, 1.10);
  nebula *= 1.0 + 1.1 * nebula; // open the highlights back up to high range

  // Behind the headline a bright bank of gas is held under a ceiling as it drifts past.
  // Only the broad glow is measured, so the fine structure in it keeps its contrast.
  vec2 t = max(abs(vUv - uTextArea.xy) - uTextHold, 0.0) / uTextArea.zw;
  float behindText = smoothstep(0.2, 0.55, exp(-dot(t, t)));
  float glow = dot(glowDeep, vec3(0.2126, 0.7152, 0.0722)) * fade;
  float over = glow * (1.0 + 1.1 * glow) * behindText / uCeiling;
  over *= over;
  nebula /= sqrt(sqrt(1.0 + over * over)); // a soft minimum
  float dust = 1.0 - smoothstep(0.04, 0.75, structure);
  float through = mix(1.0, mix(0.9, 0.05, dust), fade);
  vec3 light = veil * 0.55 * mix(1.0, through, 0.85) + nebula;

  // ---- Near ridge: absorbs and reddens everything behind it
  float ridgeAspect = uRidgeBox.z / uRidgeBox.w;
  vec2 r = onSheet(p, uRidgeBox, Z_RIDGE);
  vec2 rp = r * vec2(ridgeAspect, 1.0);
  vec2 ridgeBend = warp(rp * 0.9 + 3.0, 1.7) * 0.75;
#if FLOW
  ridgeBend += stream(rp * 0.8, uCycle * uTurn.y) * 0.004;
#endif
  r += ridgeBend * vec2(1.0 / ridgeAspect, 1.0);
  vec4 ridge = texture(tRidge, r);
  ridge.rgb = toLinear(ridge.rgb);
  float grain = texture(tFilament, rp * 2.7 + ridgeBend * 2.0).r - 0.5;
  float depth = ridge.a * ridge.a * 5.5 * exp(grain * 0.9 * (1.0 - ridge.a));
  vec3 pass = exp(-depth * vec3(0.72, 1.0, 1.32));
  float rim = 0.3 * ridge.a * (1.0 - ridge.a) * smoothstep(0.02, 0.3, glowHere.g + glowHere.b);
  vec3 lit = mix(vec3(dot(ridge.rgb, LUMA)), ridge.rgb, 0.6) * vec3(0.95, 0.97, 1.10);
  light = light * pass + lit * ((1.0 - pass.g) * 0.55 + rim) * (1.0 + grain * uDetail);

  outColor = vec4(light, through * pass.g);
}`;

/**
 * Scales the gas up to the screen buffer. SHARP: Catmull-Rom in five taps, so the
 * filaments stay crisp when the gas pass ran below full size. For a moment after a
 * change of quality, tPrevious holds the last picture drawn the old way and fades out.
 */
export const UPSCALE_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tSky;
uniform sampler2D tPrevious;
uniform float uPrevious; // weight of the old picture, 0 when there is none
uniform vec2 uTexel;     // 1 / size of tSky

void main() {
#if SHARP
  vec2 at = vUv / uTexel, t1 = floor(at - 0.5) + 0.5, f = at - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 a = (t1 - 1.0) * uTexel, b = (t1 + w2 / w12) * uTexel, c = (t1 + 2.0) * uTexel;
  vec4 sum = texture(tSky, vec2(b.x, a.y)) * w12.x * w0.y
           + texture(tSky, vec2(a.x, b.y)) * w0.x * w12.y
           + texture(tSky, b) * w12.x * w12.y
           + texture(tSky, vec2(c.x, b.y)) * w3.x * w12.y
           + texture(tSky, vec2(b.x, c.y)) * w12.x * w3.y;
  float weight = w12.x * w0.y + w0.x * w12.y + w12.x * w12.y + w3.x * w12.y + w12.x * w3.y;
  outColor = max(sum / weight, 0.0);
#else
  outColor = texture(tSky, vUv);
#endif
  if (uPrevious > 0.0) outColor = mix(outColor, texture(tPrevious, vUv), uPrevious);
}`;

export const STAR_VERTEX = /* glsl */ `
precision highp float;
in vec4 aColor; // linear rgb, opacity
in vec4 aStar;  // brightness, spike brightness, kind (0 star, 1 galaxy), angle
uniform sampler2D tSky;
uniform vec4 uCamera;
uniform float uAspect;
uniform float uPixelRatio;
uniform float uCount; // stars shown; a fraction fades the last one in
out vec4 vColor;
out vec4 vStar;
out float vSize;

void main() {
  vec2 q = (position.xy - uCamera.xy) / (position.z - uCamera.z);
  float cr = cos(uCamera.w), sr = sin(uCamera.w);
  q = mat2(cr, -sr, sr, cr) * q;
  vec2 ndc = q * 2.0 / vec2(uAspect, 1.0);

  // How much of this star the gas in front of it lets through, and how red it leaves it
  float clear = textureLod(tSky, clamp(ndc * 0.5 + 0.5, 0.0, 1.0), 0.0).a;
  float seen = position.z < 1.5
    ? 1.0
    : pow(clear, mix(0.22, 1.5, smoothstep(2.8, 4.5, position.z)));
  vec3 tint = mix(vec3(1.0), vec3(1.12, 0.95, 0.72), 1.0 - seen);
  seen *= clamp(uCount - float(gl_VertexID), 0.0, 1.0);

  vColor = vec4(aColor.rgb * tint, seen * aColor.a);
  vStar = aStar;
  float size = aStar.z > 0.5
    ? 26.0
    : clamp(7.0 + 9.0 * sqrt(aStar.x) + 160.0 * aStar.y, 5.0, 420.0);
  vSize = size * uPixelRatio;
  gl_PointSize = vSize;
  // Too faint to register: move it off screen rather than shade it
  gl_Position = seen * aStar.x < 0.004 ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(ndc, 0.0, 1.0);
}`;

export const STAR_FRAGMENT = /* glsl */ `
precision highp float;
in vec4 vColor;
in vec4 vStar;
in float vSize;
out vec4 outColor;
uniform float uPixelRatio;

void main() {
  vec2 d = (gl_PointCoord - 0.5) * vSize / uPixelRatio;
  d.y = -d.y;
  float r2 = dot(d, d), r = sqrt(r2);
  float c = cos(vStar.w), s = sin(vStar.w);
  vec2 q = mat2(c, -s, s, c) * d;
  vec3 color;

  if (vStar.z > 0.5) {
    // Faint background galaxy: an inclined exponential disc and a core
    float rr = length(q * vec2(1.0, vColor.a > 0.0 ? 1.9 : 1.0)) / 2.1;
    color = vColor.rgb * vStar.x * (exp(-rr * 1.15) * 0.5 + 0.8 * exp(-rr * rr * 3.0));
  } else {
    float core = exp(-r2 / (2.0 * 0.52)) * 0.30;    // sharp telescope core, about 1.7 px wide
    float wing = 0.010 / pow(1.0 + r2 / 3.2, 1.55); // the faint halo round it
    color = vColor.rgb * vStar.x * (core + wing);
    if (vStar.y > 0.0) {
      // Four spikes from the struts holding the secondary mirror, spread by wavelength
      vec2 a = abs(q);
      vec3 reach = (16.0 + 70.0 * vStar.y) * vec3(1.15, 1.0, 0.86);
      vec3 alongX = exp(-a.x / reach) / (1.0 + a.x * a.x * 0.012);
      vec3 alongY = exp(-a.y / reach) / (1.0 + a.y * a.y * 0.012);
      vec3 bead = 0.78 + 0.22 * cos(vec3(r) * vec3(0.62, 0.74, 0.88));
      vec2 width = 0.42 + a * 0.012; // each spike widens and dims away from the core
      vec3 spikes = (alongX * exp(-a.y * a.y / (2.0 * width.x * width.x)) * 0.42 / width.x
                   + alongY * exp(-a.x * a.x / (2.0 * width.y * width.y)) * 0.42 / width.y) * bead;
      color += vColor.rgb * vStar.x * spikes * 0.040;
      color += vColor.rgb * vec3(0.85, 0.95, 1.15) * vStar.x
             * (0.0016 * exp(-r / (5.0 + 13.0 * vStar.y)) + 0.00007 * exp(-r / (16.0 + 30.0 * vStar.y)));
    }
  }
  float edge = smoothstep(1.0, 0.45, 2.0 * r * uPixelRatio / vSize);
  outColor = vec4(color * vColor.a * edge, 0.0);
}`;

export const FINAL_FRAGMENT = /* glsl */ `
precision highp float;
in vec2 vUv;
out vec4 outColor;
uniform sampler2D tScene;
uniform float uExposure;
uniform float uSeed;
uniform vec4 uTextArea;  // centre xy and spread xy of the headline, in screen fractions
uniform vec2 uTextHold;  // half size xy of the part of it held back in full
uniform vec2 uTextLimit; // highlight compression and overall dimming there

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

void main() {
  const vec3 LUMINANCE = vec3(0.2126, 0.7152, 0.0722);
  vec3 c = texture(tScene, vUv).rgb * uExposure;

  // Soft brightness limit round the headline. It holds back bright values far more
  // than dark ones, so there is no visible box.
  vec2 t = max(abs(vUv - uTextArea.xy) - uTextHold, 0.0) / uTextArea.zw;
  float near = exp(-dot(t, t));
  float l = dot(c, LUMINANCE);
  c *= mix(1.0, 1.0 / (1.0 + l * uTextLimit.x), near) * (1.0 - uTextLimit.y * near);

  // Film curve: neutral shadows, a long shoulder, highlights that lose colour as a sensor does
  l = dot(c, LUMINANCE);
  vec3 keepHue = c * ((1.0 - exp(-l * 1.15)) / max(l, 1e-5));
  c = mix(keepHue, 1.0 - exp(-c * 1.15), 0.65);
  c = mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));

  // Photon noise, which also hides banding in the dark gradients
  float g = hash(gl_FragCoord.xy + uSeed) + hash(gl_FragCoord.xy + uSeed + 71.7) - 1.0;
  c += g * (1.0 / 255.0 + 0.011 * sqrt(max(l, 0.0)) * exp(-l * 2.0));
  outColor = vec4(clamp(c + vec3(0.0, 0.001, 0.003), 0.0, 1.0), 1.0);
}`;
