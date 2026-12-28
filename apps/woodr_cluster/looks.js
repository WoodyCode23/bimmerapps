'use strict';
/**
 * looks.js - six more themes for the engine in theme_space.js: Deep sea, Storm, Volcano, Northern lights, Sound wave,
 * Steampunk. A look is a scene (the whole back) and a dial, both drawn by the cluster itself, and a few colours.
 *
 * What a scene gets: p (0,0 a little above the middle, 1 = the picture's height, x to about +-1.48, y down), T (a
 * clock that runs faster with the car's speed and jumps from 1 to 0, so everything moves in whole turns of it), u_revs
 * and u_warp (revs and speed, 0 to 1). It sets c. What a dial gets: p, r, f (0 to 1 round the scale), lit, red, t (the
 * numbers' picture). It sets c with its own opacity.
 *
 * Nothing may flash faster than three times a second (Storm's lightning): this is in front of a driver.
 */
const HEAD = ['#ifdef GL_FRAGMENT_PRECISION_HIGH', 'precision highp float;', '#else', 'precision mediump float;', '#endif', 'varying vec2 v_uv;'].join('\n');
const LIB = `
const float TAU = 6.2831853;
float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float noise(vec2 p, vec2 per) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    vec2 a = mod(i, per), b = mod(i + 1.0, per);
    return mix(mix(hash(a), hash(vec2(b.x, a.y)), f.x), mix(hash(vec2(a.x, b.y)), hash(b), f.x), f.y);
}
float fbm(vec2 p, vec2 per) { return 0.55 * noise(p, per) + 0.29 * noise(p * 2.0, per * 2.0) + 0.16 * noise(p * 4.0, per * 4.0); }
`;
const scene = (lib, body) => HEAD + '\nuniform float u_travel;\nuniform float u_warp;\nuniform float u_open;\nuniform float u_revs;' + LIB + lib + `
void main() {
    vec2 p = (v_uv - vec2(0.5, 0.47)) * vec2(2.97, 1.0);
    float T = u_travel;
    vec3 c = vec3(0.0);
` + body + `
    float calm = min(smoothstep(0.22, 0.60, length(p * vec2(0.85, 1.0))), smoothstep(0.08, 0.26, length(p - vec2(0.0, 0.33))));      /* behind the speed and the gear */
    c *= mix(0.22 + 0.78 * calm, 1.0, u_open);
    vec2 o = abs((v_uv - vec2(0.528, 0.580)) / vec2(0.163, 0.385));
    float a = 1.0 - u_open * smoothstep(1.0, 0.90, pow(pow(o.x, 5.0) + pow(o.y, 5.0), 0.2));
    gl_FragColor = vec4(clamp(c, 0.0, 1.0) * a, a);
}`;
const dial = (body) => HEAD + `
uniform sampler2D u_labels;
uniform float u_fill;
uniform vec4 u_a;
uniform vec4 u_color;
uniform vec4 u_planet;` + LIB + `
void main() {
    vec2 p = (v_uv - 0.5) * 2.0;
    float r = length(p);
    float f = (degrees(atan(p.x, -p.y)) + 135.0) / 270.0;
    float inside = step(0.0, f) * step(f, 1.0), lit = step(f, u_fill) * inside, red = step(u_a.y, f);
    float t = texture2D(u_labels, v_uv).r * u_a.z;
    float major = step(abs(fract(f * u_a.x + 0.5) - 0.5) / u_a.x * 4.712 * r, 0.010) * inside;
    float ang = radians(u_fill * 270.0 - 135.0);
    vec2 dir = vec2(sin(ang), -cos(ang));
    vec4 c = vec4(0.0);
` + body + `
    gl_FragColor = vec4(clamp(c.rgb, 0.0, 1.0) * c.a, c.a);
}`;
const NUMBERS = '    c = mix(c, vec4(0.93, 0.96, 1.0, 1.0), t);\n';

/* ---- Deep sea: the revs are the depth; light fades, jellyfish glow ---- */
const DEEP = scene(`
vec3 jelly(vec2 p, vec2 at, float s, float ph, vec3 col, float T) {
    vec2 q = (p - at) / s; q.y += 0.25 * sin(TAU * T * 5.0 + ph);
    float beat = 0.5 + 0.5 * sin(TAU * T * 12.0 + ph);
    vec3 c = col * 0.35 * exp(-dot(q, q) * 0.7);
    float R = length(vec2(q.x / (0.88 + 0.16 * beat), q.y * (1.35 - 0.25 * beat)));
    float bell = smoothstep(1.0, 0.94, R) * smoothstep(0.16, 0.08, q.y);
    c += bell * (col * (0.25 + 0.9 * pow(min(R, 1.0), 4.0)) + vec3(1.0) * 0.35 * smoothstep(0.45, 0.0, length(q - vec2(0.0, -0.25))));
    float sway = 0.16 * q.y * sin(q.y * 2.6 - TAU * T * 12.0 + ph);
    float x = (q.x - sway) / max(0.25, 0.80 - 0.13 * q.y);
    float line = smoothstep(0.16, 0.0, abs(fract(x * 3.0 + 0.5) - 0.5)) * step(abs(x), 0.85);
    return c + col * 0.75 * line * smoothstep(0.05, 0.2, q.y) * smoothstep(3.2, 0.6, q.y);
}`, `
    float deep = smoothstep(0.0, 0.85, u_revs), y = v_uv.y;
    c = mix(mix(vec3(0.03, 0.36, 0.44), vec3(0.01, 0.11, 0.22), y), mix(vec3(0.004, 0.045, 0.11), vec3(0.0, 0.008, 0.035), y), deep);
    float a1 = p.x * 1.2 + y * 0.5;
    float ray = sin(a1 * 9.0 + 0.6 * sin(TAU * T * 3.0)) * sin(a1 * 5.3 + 1.0 + sin(TAU * T * 2.0));
    c += vec3(0.12, 0.34, 0.34) * max(ray, 0.0) * (1.0 - y) * (1.0 - y) * (1.0 - 0.9 * deep);
    for (int i = 0; i < 2; i++) {
        float k = float(i), s = 7.0 + 6.0 * k, M = 40.0 + 20.0 * k;
        vec2 q = vec2(p.x * s + 0.25 * sin(p.y * 6.0 + TAU * T * 4.0) + 60.0, p.y * s + T * M);
        vec2 id = vec2(floor(q.x), mod(floor(q.y), M));
        float h = hash(id + k * 13.0);
        vec2 g = fract(q) - 0.5 - (vec2(fract(h * 17.3), fract(h * 41.7)) - 0.5) * 0.5;
        float size = 0.05 + 0.11 * fract(h * 7.1), d = length(g);
        c += vec3(0.45, 0.85, 0.95) * step(0.72, h) * (0.55 * smoothstep(0.035, 0.0, abs(d - size)) + 0.12 * smoothstep(size, 0.0, d)) * (0.45 + 0.4 * (1.0 - deep));
    }
    float glow = 0.55 + 0.65 * deep;
    c += glow * jelly(p, vec2(-0.515, -0.16), 0.095, 0.0, vec3(1.0, 0.35, 0.75), T);
    c += glow * jelly(p, vec2(0.655, 0.02), 0.080, 2.0, vec3(0.30, 0.85, 1.0), T);
    c += glow * jelly(p, vec2(-1.37, 0.24), 0.065, 4.0, vec3(0.65, 0.45, 1.0), T);
    c += glow * jelly(p, vec2(1.36, -0.22), 0.070, 1.0, vec3(1.0, 0.55, 0.45), T);
`);
const DEEP_DIAL = dial(`
    c = vec4(0.0, 0.03, 0.07, 0.72) * smoothstep(0.99, 0.97, r);
    float rim = smoothstep(0.925, 0.935, r) * smoothstep(1.0, 0.985, r);
    float bolt = smoothstep(0.030, 0.022, length(vec2((fract(atan(p.y, p.x) / TAU * 16.0 + 0.5) - 0.5) / 16.0 * TAU * r, r - 0.962)));
    c = mix(c, vec4(vec3(0.42, 0.50, 0.52) * (0.55 - 0.55 * p.y) + 0.10 + bolt * 0.25 * (0.6 - p.y), 1.0), rim);
    vec3 hot = mix(mix(u_color.rgb, vec3(0.45, 0.55, 1.0), f), vec3(1.0, 0.22, 0.25), red);
    float ring = smoothstep(0.050, 0.035, abs(r - 0.855)) * inside;
    float bub = noise(vec2(f * 70.0, r * 34.0), vec2(512.0));
    c = mix(c, vec4(hot * (lit > 0.5 ? 0.75 + 0.5 * bub : 0.16), 1.0), ring);
    c.rgb += hot * lit * 0.25 * smoothstep(0.14, 0.0, abs(r - 0.855)) * (1.0 - rim);
    c.rgb += vec3(0.9, 1.0, 1.0) * smoothstep(0.10, 0.0, length(p - dir * 0.855));
    c = mix(c, vec4(mix(vec3(0.75, 0.95, 1.0), hot, red), 1.0), major * step(0.74, r) * step(r, 0.795));
    float z = smoothstep(0.42, 0.40, r);
    c = mix(c, vec4(mix(vec3(0.02, 0.22, 0.30), vec3(0.0, 0.03, 0.09), smoothstep(-0.4, 0.4 - 0.8 * u_fill, p.y)) + u_color.rgb * 0.5 * smoothstep(0.34, 0.42, r), 1.0), z);
` + NUMBERS);

/* ---- Storm: rain slants with the speed; lightning now and then, often near the redline ---- */
const STORM = scene('', `
    float n = fbm(vec2(p.x * 1.7 + T * 8.0 + 16.0, p.y * 2.6 + 8.0), vec2(8.0, 64.0));
    c = mix(vec3(0.015, 0.022, 0.04), vec3(0.20, 0.24, 0.32), n * n * 1.3) * (1.15 - 0.75 * v_uv.y);
    float wild = smoothstep(0.78, 0.92, u_revs);
    float b = mod(floor(T * 70.0), 70.0), age = fract(T * 70.0);
    float strike = step(mix(0.93, 0.30, wild), hash(vec2(b, 3.0))) * exp(-age * 5.0);
    float bx = hash(vec2(b, 7.0)) < 0.5 ? -0.53 + 0.10 * (hash(vec2(b, 9.0)) - 0.5) : 0.66 + 0.12 * (hash(vec2(b, 9.0)) - 0.5);
    float jag = bx + 0.22 * (noise(vec2(p.y * 8.0 + 8.0, b), vec2(256.0)) - 0.5) + 0.06 * (noise(vec2(p.y * 34.0 + 34.0, b + 90.0), vec2(256.0)) - 0.5);
    float d = abs(p.x - jag);
    float twig = abs(p.x - jag - (p.y + 0.05) * (0.7 - 1.4 * hash(vec2(b, 11.0)))) + step(p.y, -0.05) + smoothstep(0.1, 0.3, p.y);
    c += strike * (vec3(0.85, 0.92, 1.0) * (0.0035 / (d + 0.0025) + 0.0016 / (twig + 0.003)) + vec3(0.35, 0.45, 0.85) * (0.55 * exp(-d * 7.0) + 0.35 * n * exp(-d * 1.5)));
    for (int i = 0; i < 2; i++) {
        float k = float(i), M = 200.0;
        vec2 q = vec2((p.x + p.y * (0.10 + 0.75 * u_warp)) * (38.0 + 22.0 * k) + 200.0, p.y * (1.5 + 0.7 * k) - T * M);
        float col = floor(q.x), h0 = hash(vec2(col, 5.0 + k)); q.y += h0 * 13.0;
        float h = hash(vec2(col, mod(floor(q.y), M) + k * 31.0));
        float drop = smoothstep(0.14, 0.0, abs(fract(q.x) - 0.5)) * smoothstep(0.0, 0.25 + 0.3 * u_warp, fract(q.y)) * smoothstep(0.62 + 0.3 * u_warp, 0.55, fract(q.y));
        c += vec3(0.55, 0.68, 0.85) * drop * step(0.50, h) * (0.30 - 0.10 * k + 0.5 * strike);
    }
`);
const STORM_DIAL = dial(`
    c = vec4(0.01, 0.015, 0.03, 0.74) * smoothstep(0.99, 0.95, r);
    vec3 hot = mix(u_color.rgb, vec3(1.0, 0.30, 0.25), red);
    float w = 0.86 + 0.055 * (noise(vec2(f * 46.0, 1.0), vec2(512.0)) - 0.5) + 0.030 * (noise(vec2(f * 150.0, 5.0), vec2(512.0)) - 0.5);
    float d = abs(r - w);
    c = mix(c, vec4(hot * 0.30, 1.0), smoothstep(0.012, 0.006, abs(r - 0.86)) * inside);
    float arc = lit * min(1.0, 0.010 / (d + 0.004)), halo = lit * smoothstep(0.13, 0.0, d);
    c.rgb = mix(c.rgb, vec3(0.92, 0.96, 1.0), arc) + hot * halo * 0.65; c.a = max(c.a, max(arc, halo * 0.6));
    float s = length(p - dir * 0.86);
    float spark = min(1.0, 0.030 / (s + 0.012)) * smoothstep(0.24, 0.0, s);
    c.rgb += vec3(1.0) * spark; c.a = max(c.a, spark);
    c = mix(c, vec4(mix(vec3(0.80, 0.88, 1.0), hot, red), 1.0), major * step(0.73, r) * step(r, 0.79));
    float n = fbm(p * 4.0 + 20.0, vec2(256.0));
    c = mix(c, vec4(mix(vec3(0.04, 0.05, 0.08), vec3(0.26, 0.31, 0.42), n) * (0.95 - 0.8 * p.y) , 1.0), smoothstep(0.42 , 0.36, r + 0.07 * (n - 0.5)));
` + NUMBERS);

/* ---- Volcano: the lava rises with the revs, and throws at the redline ---- */
const LAVA = scene(`
float throwUp(vec2 p, float x0, float level, float T) {
    float up = level - p.y, wide = 0.020 + 0.16 * smoothstep(0.0, 0.55, up);
    float n = fbm(vec2((p.x - x0) * 16.0 + 40.0, p.y * 7.0 + T * 64.0), vec2(256.0, 64.0));
    return smoothstep(wide, 0.0, abs(p.x - x0)) * smoothstep(0.62, 0.05, up) * step(0.0, up) * smoothstep(0.28, 0.75, n);
}`, `
    float ridge = 0.05 - 0.22 * noise(vec2(p.x * 3.1 + 20.0, 3.0), vec2(256.0)) - 0.05 * noise(vec2(p.x * 11.0 + 60.0, 7.0), vec2(256.0));
    float smoke = fbm(vec2(p.x * 2.2 + 16.0, p.y * 3.0 + T * 8.0 + 8.0), vec2(256.0, 8.0));
    float level = mix(0.40, 0.06, u_revs) + 0.012 * sin(p.x * 7.0 + TAU * T * 9.0) + 0.008 * sin(p.x * 15.0 - TAU * T * 13.0);
    float up = level - p.y;
    c = mix(vec3(0.05, 0.015, 0.02), vec3(0.20, 0.055, 0.035), smoke * smoke * (0.6 + u_revs));
    c = mix(c, vec3(0.022, 0.012, 0.014), smoothstep(0.0, 0.008, p.y - ridge));
    c += vec3(0.75, 0.17, 0.02) * exp(-max(up, 0.0) * 7.0) * (0.30 + 0.55 * u_revs);
    if (up < 0.0) {
        float n = fbm(vec2(p.x * 5.0 + 20.0, p.y * 9.0 - T * 8.0), vec2(256.0, 8.0));
        float crack = smoothstep(0.10, 0.0, abs(n - 0.48));
        c = mix(vec3(0.16, 0.025, 0.01), vec3(0.75, 0.14, 0.01), smoothstep(0.35, 0.75, n)) + vec3(1.0, 0.62, 0.14) * crack * (0.55 + 0.6 * u_revs);
        c += vec3(1.0, 0.65, 0.2) * smoothstep(-0.018, 0.0, up);
    }
    float burst = smoothstep(0.82, 0.93, u_revs);
    float jet = burst * (throwUp(p, -0.52, level, T) + throwUp(p, 0.65, level, T));
    c += vec3(1.0, 0.45, 0.08) * jet * 1.3 + vec3(1.0, 0.9, 0.5) * jet * jet * 0.8;
    for (int i = 0; i < 2; i++) {
        float k = float(i), s = 13.0 + 8.0 * k, M = 60.0 + 30.0 * k;
        vec2 q = vec2(p.x * s + 0.5 * sin(p.y * 5.0 + TAU * T * 6.0 + k) + 80.0, p.y * s + T * M);
        float h = hash(vec2(floor(q.x), mod(floor(q.y), M) + k * 17.0));
        vec2 g = fract(q) - 0.5 - (vec2(fract(h * 17.3), fract(h * 41.7)) - 0.5) * 0.6;
        c += vec3(1.0, 0.50, 0.12) * smoothstep(0.12, 0.0, length(g)) * step(0.90 - 0.30 * u_revs, h) * step(0.0, up) * smoothstep(0.75, 0.1, up);
    }
`);
const LAVA_DIAL = dial(`
    float n = fbm(p * 6.0 + 30.0, vec2(256.0));
    c = vec4(mix(vec3(0.03, 0.018, 0.018), vec3(0.10, 0.065, 0.06), n), 0.86) * smoothstep(0.995, 0.96, r + 0.05 * (n - 0.5));
    float ring = smoothstep(0.075, 0.055, abs(r - 0.855 + 0.03 * (n - 0.5))) * inside;
    float crack = smoothstep(0.10, 0.0, abs(n - 0.48));
    vec3 hot = mix(mix(vec3(0.75, 0.12, 0.01), vec3(1.0, 0.50, 0.06), f), vec3(1.0, 0.82, 0.45), red);
    c = mix(c, vec4(lit > 0.5 ? hot * (0.70 + 0.35 * n) + vec3(1.0, 0.8, 0.3) * crack * 0.6 : mix(vec3(0.085, 0.05, 0.045), vec3(0.30, 0.05, 0.03), red) * (0.5 + n), 1.0), ring);
    float halo = lit * smoothstep(0.17, 0.0, abs(r - 0.855)) * 0.40;
    c.rgb += vec3(1.0, 0.30, 0.03) * halo; c.a = max(c.a, halo);
    c.rgb += vec3(1.0, 0.92, 0.6) * smoothstep(0.12, 0.0, length(p - dir * 0.855));
    c = mix(c, vec4(mix(vec3(1.0, 0.80, 0.62), vec3(1.0, 0.25, 0.10), red), 1.0), major * step(0.715, r) * step(r, 0.77));
    float z = smoothstep(0.43, 0.40, r + 0.04 * (n - 0.5));
    c = mix(c, vec4(mix(vec3(0.16, 0.05, 0.035), vec3(0.62, 0.13, 0.02), u_fill * (0.45 + 0.8 * n)) + vec3(1.0, 0.42, 0.06) * smoothstep(0.30, 0.42, r) * (0.25 + 0.75 * u_fill), 1.0), z);
    c = mix(c, vec4(1.0, 0.95, 0.90, 1.0), t);
`);

/* ---- Northern lights: slow ribbons; the revs lift them and turn them from green to violet ---- */
const AURORA = scene('', `
    c = mix(vec3(0.008, 0.016, 0.055), vec3(0.015, 0.060, 0.095), v_uv.y);
    vec2 sq = p * 26.0 + 60.0; float sh = hash(floor(sq));
    c += vec3(0.85, 0.92, 1.0) * step(0.90, sh) * smoothstep(0.13, 0.0, length(fract(sq) - 0.5 - (vec2(fract(sh * 91.0), fract(sh * 57.0)) - 0.5) * 0.6)) * (0.55 + 0.45 * sin(TAU * T * 12.0 + sh * 80.0));
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float base = 0.03 + 0.09 * k + 0.085 * sin(p.x * (1.9 + 0.7 * k) + TAU * T * (3.0 + k) + k * 2.1) + 0.035 * sin(p.x * 5.1 - TAU * T * 5.0 + k);
        float h = base - p.y;
        float rays = 0.62 + 0.38 * sin(p.x * (46.0 + 9.0 * k) + 5.0 * sin(p.x * 4.0 + TAU * T * 4.0 + k));
        float sheet = smoothstep(-0.012, 0.018, h) * exp(-max(h, 0.0) * (7.5 - 4.0 * u_revs)) * rays;
        vec3 col = mix(vec3(0.10, 1.0, 0.50), vec3(0.62, 0.22, 1.0), clamp(h * 3.2 + 0.55 * u_revs, 0.0, 1.0));
        col = mix(col, vec3(1.0, 0.20, 0.48), smoothstep(0.80, 0.95, u_revs) * 0.75);
        c += col * sheet * (0.42 + 0.40 * u_revs) * (1.0 - 0.18 * k);
    }
    float far1 = 0.34 - 0.13 * noise(vec2(p.x * 2.7 + 30.0, 2.0), vec2(256.0)) - 0.035 * noise(vec2(p.x * 12.0 + 90.0, 4.0), vec2(256.0));
    float snow = smoothstep(0.075, 0.0, p.y - far1 + 0.05 * noise(p * 22.0 + 90.0, vec2(512.0)));
    c = mix(c, mix(vec3(0.010, 0.026, 0.045), vec3(0.16, 0.30, 0.36), snow * 0.8), smoothstep(0.0, 0.006, p.y - far1));
`);
const AURORA_DIAL = dial(`
    c = vec4(0.005, 0.02, 0.05, 0.62) * smoothstep(0.99, 0.94, r);
    vec3 hot = mix(mix(vec3(0.12, 1.0, 0.55), vec3(0.20, 0.75, 1.0), smoothstep(0.0, 0.5, f)), vec3(0.72, 0.32, 1.0), smoothstep(0.45, 0.9, f));
    hot = mix(hot, vec3(1.0, 0.22, 0.45), red);
    float rays = 0.65 + 0.35 * sin(f * 230.0 + 4.0 * sin(f * 31.0));
    float sheet = smoothstep(0.765, 0.785, r) * smoothstep(0.985, 0.79, r) * inside;
    c.rgb = mix(c.rgb, hot, sheet * (lit > 0.5 ? rays : 0.13)); c.a = max(c.a, sheet * lit * rays);
    float edge = smoothstep(0.012, 0.004, abs(r - 0.782)) * inside;
    c = mix(c, vec4(hot * (lit > 0.5 ? 1.15 : 0.35), 1.0), edge);
    c.rgb += vec3(0.95, 1.0, 1.0) * smoothstep(0.10, 0.0, length(p - dir * 0.80));
    c = mix(c, vec4(vec3(0.85, 0.95, 1.0), 1.0), major * step(0.715, r) * step(r, 0.765));
    if (r < 0.42) {
        vec2 s = p / 0.42; float z = sqrt(max(0.0, 1.0 - dot(s, s)));
        float n = fbm(s * 2.6 + 12.0, vec2(256.0));
        c = mix(c, vec4(mix(vec3(0.20, 0.28, 0.36), vec3(0.46, 0.58, 0.66), n) * (0.15 + 0.85 * clamp(dot(vec3(s, z), vec3(-0.55, -0.50, 0.67)), 0.0, 1.0)) + hot * pow(1.0 - z, 3.0) * 0.4, 1.0), smoothstep(1.0, 0.97, length(s)));
    }
` + NUMBERS);

/* ---- Sound wave: a scope and a band display that grow with the revs ---- */
const SOUND = scene('', `
    vec2 grid = abs(fract(p * 12.0 + 0.5) - 0.5);
    c = vec3(0.006, 0.010, 0.022) + vec3(0.02, 0.05, 0.08) * smoothstep(0.035, 0.0, min(grid.x, grid.y));
    float amp = 0.03 + 0.20 * u_revs, env = 0.45 + 0.55 * sin(p.x * 2.3 + TAU * T * 6.0) * sin(p.x * 1.1 - TAU * T * 4.0);
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float y = -0.04 + amp * env * (sin(p.x * (16.0 + 34.0 * u_revs) + TAU * T * (34.0 + 6.0 * k) + k * 0.9) + 0.45 * sin(p.x * (37.0 + 60.0 * u_revs) - TAU * T * 25.0 + k));
        float slope = amp * env * (16.0 + 34.0 * u_revs), d = abs(p.y - y) / sqrt(1.0 + slope * slope * 0.6);
        vec3 col = i == 0 ? vec3(0.15, 0.95, 1.0) : i == 1 ? vec3(0.95, 0.20, 0.85) : vec3(0.35, 0.40, 1.0);
        c += col * (0.0032 / (d + 0.0025)) * (0.75 - 0.2 * k);
    }
    float X = v_uv.x * 96.0, n = floor(X), up = (0.53 - p.y) / 0.30;
    float tall = (0.12 + 0.88 * u_revs) * (0.30 + 0.70 * abs(sin(n * 0.71 + TAU * T * (14.0 + mod(n, 5.0))) * sin(n * 0.33 - TAU * T * 9.0)));
    float cell = step(0.14, fract(X)) * step(fract(X), 0.86) * step(0.22, fract(up * 12.0));
    float step1 = floor(up * 12.0) / 12.0;
    vec3 band = step1 < 0.55 ? vec3(0.10, 0.95, 0.55) : step1 < 0.8 ? vec3(1.0, 0.80, 0.15) : vec3(1.0, 0.22, 0.25);
    c = mix(c, band * (step1 < tall ? 0.85 : 0.07), cell * step(up, 1.0) * step(0.0, up));
`);
const SOUND_DIAL = dial(`
    c = vec4(0.008, 0.010, 0.022, 0.84) * smoothstep(0.99, 0.97, r);
    float seg = step(0.16, fract(f * 54.0)) * step(fract(f * 54.0), 0.90);
    float on1 = step(floor(f * 54.0) / 54.0 + 0.004, u_fill) * inside;
    vec3 col = f < 0.55 ? vec3(0.10, 0.95, 0.60) : f < 0.78 ? vec3(1.0, 0.82, 0.15) : vec3(1.0, 0.50, 0.12);
    col = mix(mix(col, u_color.rgb, u_color.a), vec3(1.0, 0.18, 0.24), red);
    float ring = smoothstep(0.800, 0.806, r) * smoothstep(0.930, 0.924, r);
    c = mix(c, vec4(col * (on1 > 0.5 ? 1.0 : 0.13), 1.0), ring * seg * inside);
    c.rgb += col * on1 * 0.22 * smoothstep(0.15, 0.0, abs(r - 0.865));
    c = mix(c, vec4(vec3(0.80, 0.88, 1.0), 1.0), major * step(0.735, r) * step(r, 0.780));
    float cone = 0.5 + 0.5 * sin((r - 0.10 * u_fill) * 62.0);
    vec3 speaker = vec3(0.050, 0.055, 0.075) + vec3(0.075, 0.085, 0.11) * cone * (0.8 - p.y) + mix(vec3(0.10, 0.95, 0.60), u_color.rgb, u_color.a) * 0.16 * u_fill;
    c = mix(c, vec4(mix(speaker, vec3(0.02, 0.022, 0.035), smoothstep(0.30, 0.20, r)), 1.0), smoothstep(0.42, 0.41, r));
    c = mix(c, vec4(vec3(0.30, 0.33, 0.40) * (0.9 - p.y), 1.0), smoothstep(0.016, 0.010, abs(r - 0.425)));
` + NUMBERS);

/* ---- Steampunk: brass, copper pipes, wheels that turn with the speed, steam that comes with the revs ---- */
const STEAM = scene(`
vec4 wheel(vec2 p, vec2 at, float R, float teeth, float a, vec3 metal) {
    vec2 q = p - at; float r = length(q) / R, g = atan(q.y, q.x) + a;
    float edge = 0.90 + 0.09 * smoothstep(-0.35, 0.35, sin(g * teeth));
    float on1 = smoothstep(edge + 0.02, edge, r);
    float spokes = smoothstep(0.10, 0.06, abs(sin(g * 2.5)) * r);
    float hole = smoothstep(0.30, 0.33, r) * smoothstep(0.70, 0.67, r) * (1.0 - spokes);
    float light = 0.55 - 0.45 * q.y / R + 0.25 * smoothstep(0.05, 0.0, abs(r - 0.78)) - 0.25 * smoothstep(0.03, 0.0, abs(r - 0.71));
    return vec4(metal * light * (1.0 - 0.6 * smoothstep(0.12, 0.10, r)), on1 * (1.0 - hole));
}
vec3 pipe(vec3 c, float d, float along, float R) {
    float x = d / R, flange = step(0.92, fract(along * 2.2));
    float w = 1.0 + 0.28 * flange;
    if (abs(x) < w) c = vec3(0.72, 0.36, 0.18) * (0.16 + 1.0 * pow(max(0.0, 1.0 - (x / w + 0.35) * (x / w + 0.35)), 1.5)) * (1.0 - 0.25 * flange);
    else c *= 1.0 - 0.45 * smoothstep(w + 0.9, w, abs(x)) * step(0.0, x);
    return c;
}`, `
    vec2 tile = fract(vec2(p.x * 2.4 + 0.5, p.y * 2.4 + 0.33)), e = min(tile, 1.0 - tile);
    float n = fbm(vec2(p.x * 3.0 + 40.0, p.y * 24.0 + 40.0), vec2(512.0));
    c = vec3(0.105, 0.070, 0.048) * (0.65 + 0.75 * n) * (1.15 - 0.5 * v_uv.y);
    c *= 0.45 + 0.55 * smoothstep(0.0, 0.018, min(e.x, e.y));
    float rv = length(e - 0.055);
    c = mix(c, vec3(0.42, 0.28, 0.14) * (0.7 - 9.0 * (tile.y - 0.5 > 0.0 ? 0.055 - e.y : e.y - 0.055)), smoothstep(0.026, 0.020, rv));
    vec4 w;
    w = wheel(p, vec2(-1.355, 0.335), 0.170, 18.0, TAU * T * 6.0, vec3(0.80, 0.56, 0.24)); c = mix(c, w.rgb, w.a);
    w = wheel(p, vec2(-1.130, 0.455), 0.098, 10.0, -TAU * T * 11.0 + 0.2, vec3(0.62, 0.36, 0.20)); c = mix(c, w.rgb, w.a);
    w = wheel(p, vec2(1.335, 0.320), 0.180, 18.0, -TAU * T * 6.0, vec3(0.80, 0.56, 0.24)); c = mix(c, w.rgb, w.a);
    w = wheel(p, vec2(1.090, 0.440), 0.105, 10.0, TAU * T * 11.0 + 0.1, vec3(0.62, 0.36, 0.20)); c = mix(c, w.rgb, w.a);
    c = pipe(c, p.y + 0.385, p.x + 9.0, 0.030);
    c = pipe(c, p.x + 0.525, p.y + 9.1, 0.026);
    c = pipe(c, p.x - 0.660, p.y + 9.3, 0.026);
    w = wheel(p, vec2(-0.525, 0.10), 0.075, 6.0, TAU * T * 2.0, vec3(0.70, 0.14, 0.10)); c = mix(c, w.rgb, w.a);
    w = wheel(p, vec2(0.660, 0.16), 0.075, 6.0, -TAU * T * 2.0, vec3(0.70, 0.14, 0.10)); c = mix(c, w.rgb, w.a);
    float puff = fbm(vec2(p.x * 5.0 + 40.0, p.y * 4.5 + T * 48.0), vec2(512.0, 48.0));
    float up = 0.10 - p.y, wide = 0.05 + 0.30 * max(up, 0.0);
    float plume = (smoothstep(wide, 0.0, abs(p.x + 0.525)) + smoothstep(wide, 0.0, abs(p.x - 0.660))) * smoothstep(-0.02, 0.06, up) * smoothstep(0.60, 0.20, up);
    c = mix(c, vec3(0.80, 0.77, 0.72), clamp(plume * smoothstep(0.30, 0.75, puff) * (0.10 + 1.25 * u_revs), 0.0, 0.85));
`);
const STEAM_DIAL = dial(`
    float shade = 0.62 - 0.42 * p.y - 0.18 * p.x;
    float n = noise(p * 9.0 + 30.0, vec2(256.0));
    c = vec4(vec3(0.80, 0.56, 0.25) * shade, 1.0) * smoothstep(1.0, 0.985, r);
    c.rgb *= 1.0 - 0.45 * smoothstep(0.020, 0.0, abs(r - 0.915));
    float screw = length(vec2((fract(atan(p.y, p.x) / TAU * 8.0 + 0.5) - 0.5) / 8.0 * TAU * r, r - 0.955));
    c.rgb = mix(c.rgb, vec3(0.34, 0.21, 0.09), smoothstep(0.026, 0.020, screw));
    vec3 face = vec3(0.80, 0.735, 0.59) * (0.90 + 0.10 * n) * (1.0 - 0.40 * smoothstep(0.55, 0.92, r));
    c = mix(c, vec4(face, 1.0), smoothstep(0.90, 0.89, r));
    c = mix(c, vec4(0.70, 0.12, 0.08, 1.0), smoothstep(0.024, 0.018, abs(r - 0.835)) * inside * red);
    float minor = step(abs(fract(f * u_a.x * 5.0 + 0.5) - 0.5) / (u_a.x * 5.0) * 4.712 * r, 0.004) * inside;
    c = mix(c, vec4(0.13, 0.08, 0.04, 1.0), max(major * step(0.765, r), minor * step(0.815, r)) * step(r, 0.862));
    c = mix(c, vec4(0.13, 0.08, 0.04, 1.0), t);
    float along = dot(p, dir), across = abs(dot(p, vec2(-dir.y, dir.x)));
    c.rgb *= 1.0 - 0.35 * step(0.40, along) * smoothstep(0.85, 0.80, along) * smoothstep(0.045, 0.0, abs(dot(p - vec2(0.015, 0.025), vec2(-dir.y, dir.x))));
    float needle = smoothstep(0.006, 0.0, across - 0.026 * (1.0 - smoothstep(0.40, 0.84, along))) * step(0.38, along) * step(along, 0.84);
    c = mix(c, vec4(0.60, 0.08, 0.05, 1.0), needle);
    c = mix(c, vec4(vec3(0.80, 0.56, 0.25) * (0.75 - 1.1 * p.y), 1.0), smoothstep(0.43, 0.42, r));
    c = mix(c, vec4(vec3(0.075, 0.050, 0.035) * (1.3 + p.y), 1.0), smoothstep(0.375, 0.365, r));
`);

const cool = [0.95, 0.97, 1.0, 1.0], warm = [1.0, 0.94, 0.84, 1.0];
/* clock: turns a second standing still, and more at full speed */
const LOOKS = {
    deep: { title: 'Deep sea', back: DEEP, dial: DEEP_DIAL, rev: [0.10, 0.90, 0.85, 1.0], speed: [0.30, 0.65, 1.0, 1.0], number: cool, gear: [0.55, 1.0, 0.95, 1.0], clock: [0.018, 0.050] },
    storm: { title: 'Storm', back: STORM, dial: STORM_DIAL, rev: [0.35, 0.60, 1.0, 1.0], speed: [0.62, 0.48, 1.0, 1.0], number: cool, gear: [0.70, 0.82, 1.0, 1.0], clock: [0.022, 0.018] },
    volcano: { title: 'Volcano', back: LAVA, dial: LAVA_DIAL, rev: [1.0, 0.45, 0.08, 1.0], speed: [1.0, 0.45, 0.08, 1.0], number: warm, gear: [1.0, 0.90, 0.72, 1.0], clock: [0.018, 0.030] },
    aurora: { title: 'Northern lights', back: AURORA, dial: AURORA_DIAL, rev: [0.12, 1.0, 0.55, 1.0], speed: [0.40, 0.60, 1.0, 1.0], number: cool, gear: [0.55, 1.0, 0.80, 1.0], clock: [0.012, 0.035] },
    sound: { title: 'Sound wave', back: SOUND, dial: SOUND_DIAL, rev: [0.0, 0.0, 0.0, 0.0], speed: [0.15, 0.85, 1.0, 0.85], number: cool, gear: [0.30, 1.0, 0.75, 1.0], clock: [0.020, 0.020] },
    steam: { title: 'Steampunk', back: STEAM, dial: STEAM_DIAL, rev: [0.8, 0.56, 0.25, 1.0], speed: [0.8, 0.56, 0.25, 1.0], number: warm, gear: [1.0, 0.80, 0.45, 1.0], clock: [0.006, 0.075] },
};

module.exports = { LOOKS };
