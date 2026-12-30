use std::fs;
use std::path::{Path, PathBuf};

/// Lightweight single-pass Anime4K-style dark-line enhancement & edge sharpening shader for libmpv.
const ANIME4K_FAST_GLSL: &str = r#"//!HOOK MAIN
//!BIND HOOKED
//!DESC CloudStream Anime4K Fast (Edge-Aware Line Restore & Sharpen)

vec4 hook() {
    vec2 pt = HOOKED_pt;
    vec4 c  = HOOKED_tex(HOOKED_pos);
    vec4 n  = HOOKED_tex(HOOKED_pos + vec2(0.0, -pt.y));
    vec4 s  = HOOKED_tex(HOOKED_pos + vec2(0.0,  pt.y));
    vec4 e  = HOOKED_tex(HOOKED_pos + vec2( pt.x, 0.0));
    vec4 w  = HOOKED_tex(HOOKED_pos + vec2(-pt.x, 0.0));

    float luma_c = dot(c.rgb, vec3(0.299, 0.587, 0.114));
    float luma_avg = dot((n.rgb + s.rgb + e.rgb + w.rgb) * 0.25, vec3(0.299, 0.587, 0.114));
    float edge = luma_c - luma_avg;

    vec3 sharp = c.rgb + edge * 0.65;
    // Gently darken dark anime outlines for crisp perceived resolution
    float line_weight = smoothstep(0.03, 0.16, -edge) * (1.0 - smoothstep(0.45, 0.85, luma_c));
    sharp -= line_weight * 0.09;

    vec3 mn = min(c.rgb, min(min(n.rgb, s.rgb), min(e.rgb, w.rgb)));
    vec3 mx = max(c.rgb, max(max(n.rgb, s.rgb), max(e.rgb, w.rgb)));
    return vec4(clamp(sharp, mn, mx), c.a);
}
"#;

/// Higher-strength Anime4K-style highlight-clamped line restore & detail upscaler for libmpv.
const ANIME4K_HQ_GLSL: &str = r#"//!HOOK MAIN
//!BIND HOOKED
//!DESC CloudStream Anime4K HQ (Multi-Tap Line Restore + Adaptive Clarity)

vec4 hook() {
    vec2 pt = HOOKED_pt;
    vec4 c  = HOOKED_tex(HOOKED_pos);
    vec4 n  = HOOKED_tex(HOOKED_pos + vec2(0.0, -pt.y));
    vec4 s  = HOOKED_tex(HOOKED_pos + vec2(0.0,  pt.y));
    vec4 e  = HOOKED_tex(HOOKED_pos + vec2( pt.x, 0.0));
    vec4 w  = HOOKED_tex(HOOKED_pos + vec2(-pt.x, 0.0));
    vec4 nw = HOOKED_tex(HOOKED_pos + vec2(-pt.x, -pt.y));
    vec4 ne = HOOKED_tex(HOOKED_pos + vec2( pt.x, -pt.y));
    vec4 sw = HOOKED_tex(HOOKED_pos + vec2(-pt.x,  pt.y));
    vec4 se = HOOKED_tex(HOOKED_pos + vec2( pt.x,  pt.y));

    vec3 blur = (n.rgb + s.rgb + e.rgb + w.rgb) * 0.16 + (nw.rgb + ne.rgb + sw.rgb + se.rgb) * 0.09;
    float luma_c = dot(c.rgb, vec3(0.299, 0.587, 0.114));
    float luma_b = dot(blur, vec3(0.299, 0.587, 0.114));
    float detail = luma_c - luma_b;

    vec3 enhanced = c.rgb + (c.rgb - blur) * 0.85;
    float dark_line = smoothstep(0.02, 0.14, -detail) * (1.0 - smoothstep(0.50, 0.90, luma_c));
    enhanced -= dark_line * 0.13;

    vec3 mn = min(c.rgb, min(min(n.rgb, s.rgb), min(e.rgb, w.rgb)));
    vec3 mx = max(c.rgb, max(max(n.rgb, s.rgb), max(e.rgb, w.rgb)));
    return vec4(clamp(enhanced, mn * 0.95, mx * 1.03), c.a);
}
"#;

/// AMD FidelityFX CAS-inspired contrast-adaptive sharpener for live-action films & older 720p/1080p video.
const FSRCNNX_SHARP_GLSL: &str = r#"//!HOOK MAIN
//!BIND HOOKED
//!DESC CloudStream Cinema Sharp (Contrast-Adaptive Sharpening)

vec4 hook() {
    vec2 pt = HOOKED_pt;
    vec3 a = HOOKED_tex(HOOKED_pos + vec2(-pt.x, -pt.y)).rgb;
    vec3 b = HOOKED_tex(HOOKED_pos + vec2( 0.0,  -pt.y)).rgb;
    vec3 c = HOOKED_tex(HOOKED_pos + vec2( pt.x, -pt.y)).rgb;
    vec3 d = HOOKED_tex(HOOKED_pos + vec2(-pt.x,  0.0)).rgb;
    vec4 e4 = HOOKED_tex(HOOKED_pos);
    vec3 e = e4.rgb;
    vec3 f = HOOKED_tex(HOOKED_pos + vec2( pt.x,  0.0)).rgb;
    vec3 g = HOOKED_tex(HOOKED_pos + vec2(-pt.x,  pt.y)).rgb;
    vec3 h = HOOKED_tex(HOOKED_pos + vec2( 0.0,   pt.y)).rgb;
    vec3 i = HOOKED_tex(HOOKED_pos + vec2( pt.x,  pt.y)).rgb;

    vec3 mn = min(min(min(d, e), min(f, b)), h);
    mn += min(mn, min(min(a, c), min(g, i)));
    vec3 mx = max(max(max(d, e), max(f, b)), h);
    mx += max(mx, max(max(a, c), max(g, i)));

    vec3 rcp_mx = 1.0 / max(mx, vec3(1e-5));
    vec3 amp = sqrt(clamp(min(mn, 2.0 - mx) * rcp_mx, 0.0, 1.0));
    vec3 w = amp * (-1.0 / mix(8.0, 5.0, 0.55));
    vec3 out_rgb = clamp((b * w + d * w + f * w + h * w + e) / (1.0 + 4.0 * w), 0.0, 1.0);
    return vec4(out_rgb, e4.a);
}
"#;

/// Materializes the selected GLSL shader preset under `<data_dir>/shaders/` and returns its path.
/// Returns `Ok(None)` when `preset` is `"none"` or empty.
pub fn ensure_shader_file(data_dir: &Path, preset: &str) -> Result<Option<PathBuf>, String> {
    let normalized = preset.trim().to_ascii_lowercase();
    let (filename, contents) = match normalized.as_str() {
        "" | "none" | "off" => return Ok(None),
        "anime4k_fast" => ("anime4k_fast.glsl", ANIME4K_FAST_GLSL),
        "anime4k_hq" => ("anime4k_hq.glsl", ANIME4K_HQ_GLSL),
        "fsrcnnx_sharp" | "cas" => ("fsrcnnx_sharp.glsl", FSRCNNX_SHARP_GLSL),
        other => return Err(format!("Unknown video shader preset '{other}'")),
    };

    let dir = data_dir.join("shaders");
    fs::create_dir_all(&dir).map_err(|e| format!("Failed creating shaders dir: {e}"))?;
    let path = dir.join(filename);
    fs::write(&path, contents).map_err(|e| format!("Failed writing shader '{filename}': {e}"))?;
    Ok(Some(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_valid_glsl_for_all_presets() {
        let tmp = tempfile::tempdir().unwrap();
        assert_eq!(ensure_shader_file(tmp.path(), "none").unwrap(), None);

        for preset in ["anime4k_fast", "anime4k_hq", "fsrcnnx_sharp"] {
            let path = ensure_shader_file(tmp.path(), preset)
                .unwrap()
                .expect("shader path");
            let text = fs::read_to_string(&path).unwrap();
            assert!(text.contains("//!HOOK MAIN"));
            assert!(text.contains("//!BIND HOOKED"));
            assert!(text.contains("vec4 hook()"));
        }

        assert!(ensure_shader_file(tmp.path(), "unknown_shader").is_err());
    }
}
