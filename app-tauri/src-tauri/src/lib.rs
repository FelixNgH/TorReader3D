// Copyright (c) 2026 TorReader.cloud. All rights reserved.
// Proprietary. See EULA.txt. Third-party notices: THIRD-PARTY-NOTICES.txt
//
#[cfg(test)]
use serde::de::{IgnoredAny, MapAccess, Visitor};
use serde::Serialize;
use std::fs;
use std::io::{BufRead, Read};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tauri::http;
use tauri::AppHandle;
use tauri::Emitter;

#[derive(Debug, Serialize)]
pub struct GlbProbe {
    ok: bool,
    json_mb: f64,
    bin_mb: f64,
    needs_crush: bool,
    total_mb: f64,
}

#[derive(Debug, Serialize)]
pub struct CrushOut {
    glb: String,
    index: String,
    seconds: f64,
}

#[derive(Debug, Serialize)]
pub struct ConvertOut {
    glb: String,
    seconds: f64,
}

static CONVERT_CHILD: Mutex<Option<u32>> = Mutex::new(None);

struct HeadlessElevation {
    input: PathBuf,
    output: PathBuf,
    depth: Option<f64>,
    height: Option<f64>,
    resolution: Option<f64>,
    cell: Option<f64>,
    north: Option<f64>,
}

fn parse_elevation_args(args: &[std::ffi::OsString]) -> Result<HeadlessElevation, String> {
    if args.first().and_then(|s| s.to_str()) != Some("--mat-dung") {
        return Err(
            "expected --mat-dung <file.glb|file.skp> --out <directory> [--do-sau mm] [--cao-do mm] [--mm-px mm] [--cell mm] [--goc-bac degrees]".into(),
        );
    }
    let input = PathBuf::from(args.get(1).ok_or("missing input model")?);
    if !matches!(
        input
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("glb" | "skp")
    ) {
        return Err("input must be a .glb or .skp model".into());
    }
    let mut output = None;
    let mut depth = None;
    let mut height = None;
    let mut resolution = None;
    let mut cell = None;
    let mut north = None;
    let mut i = 2;
    while i < args.len() {
        let option = args[i].to_string_lossy();
        let value = args
            .get(i + 1)
            .ok_or_else(|| format!("missing value for {option}"))?;
        match option.as_ref() {
            "--out" if output.is_none() => output = Some(PathBuf::from(value)),
            "--do-sau" if depth.is_none() => {
                let parsed = value
                    .to_string_lossy()
                    .parse::<f64>()
                    .map_err(|_| "--do-sau must be a positive number in model units")?;
                if !parsed.is_finite() || parsed <= 0.0 {
                    return Err("--do-sau must be a positive number in model units".into());
                }
                depth = Some(parsed);
            }
            "--cao-do" if height.is_none() => {
                height = Some(parse_finite_option(&option, value)?);
            }
            "--mm-px" if resolution.is_none() => {
                let parsed = parse_finite_option(&option, value)?;
                if parsed <= 0.0 {
                    return Err("--mm-px must be positive".into());
                }
                resolution = Some(parsed);
            }
            "--cell" if cell.is_none() => {
                let parsed = parse_finite_option(&option, value)?;
                if parsed <= 0.0 {
                    return Err("--cell must be positive".into());
                }
                cell = Some(parsed);
            }
            "--goc-bac" if north.is_none() => north = Some(parse_finite_option(&option, value)?),
            _ => return Err(format!("unsupported or repeated option: {option}")),
        }
        i += 2;
    }
    Ok(HeadlessElevation {
        input,
        output: output.ok_or("--out <directory> is required")?,
        depth,
        height,
        resolution,
        cell,
        north,
    })
}

fn parse_finite_option(option: &str, value: &std::ffi::OsStr) -> Result<f64, String> {
    let parsed = value
        .to_string_lossy()
        .parse::<f64>()
        .map_err(|_| format!("{option} must be a finite number"))?;
    if !parsed.is_finite() {
        return Err(format!("{option} must be a finite number"));
    }
    Ok(parsed)
}

fn run_headless_elevation(args: &[std::ffi::OsString]) -> Result<(), String> {
    let job = parse_elevation_args(args)?;
    let input = fs::canonicalize(&job.input)
        .map_err(|e| format!("open model {}: {e}", job.input.display()))?;
    if !input.is_file() {
        return Err("input model must be a file".into());
    }
    fs::create_dir_all(&job.output).map_err(|e| format!("create output directory: {e}"))?;
    match export_headless_elevations(&job, &input) {
        Ok(stdout) => {
            print!("{}", String::from_utf8_lossy(&stdout));
            if !stdout.ends_with(b"\n") {
                println!();
            }
            Ok(())
        }
        Err(reason) => {
            write_elevation_failure(&job.output, &reason)?;
            println!(
                "{}",
                serde_json::json!({"ok": false, "code": "TR3D_ELEVATION_FAILED", "input": input, "output": job.output, "error": reason})
            );
            Err(reason)
        }
    }
}

fn export_headless_elevations(job: &HeadlessElevation, input: &Path) -> Result<Vec<u8>, String> {
    let runner = find_elevation_runner()?;
    let node = find_node();
    let mut converted = None;
    let model = if input
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("skp"))
    {
        let converter = find_openskp()?;
        let path = std::env::temp_dir().join(format!(
            "tr3d-elevation-{}-{}.glb",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|e| format!("system clock: {e}"))?
                .as_nanos()
        ));
        let mut command = Command::new(converter);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let result = command
            .arg(input)
            .arg(&path)
            .arg("--tex-avg-color")
            .arg("--batch-threshold")
            .arg("2")
            .output()
            .map_err(|e| format!("start skpgrind: {e}"))?;
        if !result.status.success() {
            let _ = fs::remove_file(&path);
            let _ = fs::remove_file(path.with_extension("index.json"));
            return Err(format!(
                "skpgrind failed: {}",
                String::from_utf8_lossy(&result.stderr)
            ));
        }
        converted = Some(path.clone());
        path
    } else {
        input.to_path_buf()
    };
    let mut command = Command::new(node);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
        .arg("--max-old-space-size=8192")
        .arg(runner)
        .arg(&model)
        .arg(&job.output);
    for (option, value) in [
        ("--do-sau", job.depth),
        ("--cao-do", job.height),
        ("--mm-px", job.resolution),
        ("--cell", job.cell),
        ("--goc-bac", job.north),
    ] {
        if let Some(value) = value {
            command.arg(option).arg(value.to_string());
        }
    }
    let result = command
        .output()
        .map_err(|e| format!("start elevation runner: {e}"));
    if let Some(path) = converted {
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("index.json"));
    }
    let result = result?;
    if result.status.success() {
        return Ok(result.stdout);
    }
    let reason = String::from_utf8_lossy(&result.stderr).trim().to_owned();
    let reason = if reason.is_empty() {
        format!("elevation runner exited with {}", result.status)
    } else {
        reason
    };
    Err(reason)
}

fn find_elevation_runner() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Some(path) = std::env::var_os("TR3D_ELEVATION_RUNNER") {
        let path = PathBuf::from(path);
        return path
            .is_file()
            .then_some(path)
            .ok_or_else(|| "TR3D_ELEVATION_RUNNER does not point to a file".into());
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("resources/tools_ai/tr3d_elevations.mjs"));
            candidates.push(dir.join("tools_ai/tr3d_elevations.mjs"));
        }
    }
    candidates
        .push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tools_ai/tr3d_elevations.mjs"));
    candidates
        .into_iter()
        .find(|path| path.is_file())
        .ok_or_else(|| "TR3D elevation runner is missing; reinstall the app resources".into())
}

fn find_node() -> PathBuf {
    if let Some(path) = std::env::var_os("TR3D_NODE") {
        return PathBuf::from(path);
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            for path in [
                dir.join("node.exe"),
                dir.join("node-x86_64-pc-windows-msvc.exe"),
                dir.join("resources/node.exe"),
                dir.join("resources/node-x86_64-pc-windows-msvc.exe"),
            ] {
                if path.is_file() {
                    return path;
                }
            }
        }
    }
    PathBuf::from(if cfg!(windows) { "node.exe" } else { "node" })
}

fn write_elevation_failure(output: &Path, reason: &str) -> Result<(), String> {
    let path = output.join("KET.md");
    fs::write(
        &path,
        format!("# Mặt đứng chưa xuất được\n\n{reason}\n\nLần xuất chưa hoàn tất. Kiểm tra lỗi trước khi dùng tệp trong thư mục.\n"),
    )
    .map_err(|e| format!("write elevation failure {}: {e}", path.display()))?;
    Ok(())
}

#[cfg(test)]
struct BoundsVisitor;

#[cfg(test)]
impl<'de> Visitor<'de> for BoundsVisitor {
    type Value = Option<[f64; 6]>;

    fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
        formatter.write_str("a converter bounds sidecar")
    }

    fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
        let mut core = None;
        let mut full = None;
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "coreBox" => core = map.next_value::<Option<[f64; 6]>>()?,
                "fullBox" => full = map.next_value::<Option<[f64; 6]>>()?,
                _ => {
                    map.next_value::<IgnoredAny>()?;
                }
            }
        }
        Ok(core.or(full))
    }
}

#[cfg(test)]
fn sidecar_bounds(path: &Path) -> Option<[f64; 6]> {
    let file = fs::File::open(path).ok()?;
    serde::Deserializer::deserialize_map(
        &mut serde_json::Deserializer::from_reader(file),
        BoundsVisitor,
    )
    .ok()
    .flatten()
}

#[cfg(test)]
fn glb_bounds(path: &Path) -> Result<[f64; 6], String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut header = [0u8; 20];
    file.read_exact(&mut header).map_err(|e| e.to_string())?;
    if u32::from_le_bytes(header[0..4].try_into().unwrap()) != 0x46546C67 {
        return Err("not a GLB file".into());
    }
    let json_len = u32::from_le_bytes(header[12..16].try_into().unwrap()) as usize;
    if json_len > 256 * 1024 * 1024 {
        return Err("GLB JSON chunk exceeds 256 MB".into());
    }
    let mut json = vec![0; json_len];
    file.read_exact(&mut json).map_err(|e| e.to_string())?;
    let doc: serde_json::Value = serde_json::from_slice(&json).map_err(|e| e.to_string())?;
    let accessors = doc["accessors"].as_array().ok_or("GLB has no accessors")?;
    let meshes = doc["meshes"].as_array().ok_or("GLB has no meshes")?;
    let nodes = doc["nodes"].as_array().ok_or("GLB has no nodes")?;
    type Matrix = [[f64; 4]; 4];
    let identity: Matrix = [
        [1.0, 0.0, 0.0, 0.0],
        [0.0, 1.0, 0.0, 0.0],
        [0.0, 0.0, 1.0, 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ];
    fn multiply(a: &Matrix, b: &Matrix) -> Matrix {
        let mut out = [[0.0; 4]; 4];
        for r in 0..4 {
            for c in 0..4 {
                for k in 0..4 {
                    out[r][c] += a[r][k] * b[k][c];
                }
            }
        }
        out
    }
    fn transform(node: &serde_json::Value) -> Matrix {
        if let Some(values) = node["matrix"].as_array().filter(|v| v.len() == 16) {
            let mut m = [[0.0; 4]; 4];
            for r in 0..4 {
                for c in 0..4 {
                    m[r][c] = values[c * 4 + r].as_f64().unwrap_or(0.0);
                }
            }
            return m;
        }
        let n = |key: &str, i: usize, fallback: f64| {
            node[key]
                .get(i)
                .and_then(serde_json::Value::as_f64)
                .unwrap_or(fallback)
        };
        let (x, y, z, w) = (
            n("rotation", 0, 0.0),
            n("rotation", 1, 0.0),
            n("rotation", 2, 0.0),
            n("rotation", 3, 1.0),
        );
        let (sx, sy, sz) = (n("scale", 0, 1.0), n("scale", 1, 1.0), n("scale", 2, 1.0));
        [
            [
                (1.0 - 2.0 * (y * y + z * z)) * sx,
                2.0 * (x * y - z * w) * sy,
                2.0 * (x * z + y * w) * sz,
                n("translation", 0, 0.0),
            ],
            [
                2.0 * (x * y + z * w) * sx,
                (1.0 - 2.0 * (x * x + z * z)) * sy,
                2.0 * (y * z - x * w) * sz,
                n("translation", 1, 0.0),
            ],
            [
                2.0 * (x * z - y * w) * sx,
                2.0 * (y * z + x * w) * sy,
                (1.0 - 2.0 * (x * x + y * y)) * sz,
                n("translation", 2, 0.0),
            ],
            [0.0, 0.0, 0.0, 1.0],
        ]
    }
    fn accessor_box(
        accessors: &[serde_json::Value],
        index: Option<usize>,
    ) -> Option<([f64; 3], [f64; 3], usize)> {
        let a = accessors.get(index?)?;
        let min = a["min"].as_array()?;
        let max = a["max"].as_array()?;
        if min.len() != 3 || max.len() != 3 {
            return None;
        }
        Some((
            [min[0].as_f64()?, min[1].as_f64()?, min[2].as_f64()?],
            [max[0].as_f64()?, max[1].as_f64()?, max[2].as_f64()?],
            a["count"].as_u64()? as usize,
        ))
    }
    fn add_box(bounds: ([f64; 3], [f64; 3]), matrix: &Matrix, out: &mut [f64; 6]) {
        for mask in 0..8 {
            let p = [
                if mask & 1 == 0 {
                    bounds.0[0]
                } else {
                    bounds.1[0]
                },
                if mask & 2 == 0 {
                    bounds.0[1]
                } else {
                    bounds.1[1]
                },
                if mask & 4 == 0 {
                    bounds.0[2]
                } else {
                    bounds.1[2]
                },
            ];
            for axis in 0..3 {
                let q = matrix[axis][0] * p[0]
                    + matrix[axis][1] * p[1]
                    + matrix[axis][2] * p[2]
                    + matrix[axis][3];
                out[axis] = out[axis].min(q);
                out[axis + 3] = out[axis + 3].max(q);
            }
        }
    }
    fn visit(
        index: usize,
        parent: &Matrix,
        nodes: &[serde_json::Value],
        meshes: &[serde_json::Value],
        accessors: &[serde_json::Value],
        out: &mut [f64; 6],
        active: &mut std::collections::HashSet<usize>,
    ) {
        let Some(node) = nodes.get(index) else {
            return;
        };
        if !active.insert(index) {
            return;
        }
        let world = multiply(parent, &transform(node));
        if let Some(mesh) = node["mesh"].as_u64().and_then(|i| meshes.get(i as usize)) {
            let attrs = &node["extensions"]["EXT_mesh_gpu_instancing"]["attributes"];
            for primitive in mesh["primitives"].as_array().into_iter().flatten() {
                let Some(position) = primitive["attributes"]["POSITION"]
                    .as_u64()
                    .map(|i| i as usize)
                    .and_then(|i| accessor_box(accessors, Some(i)))
                else {
                    continue;
                };
                if attrs.is_object() {
                    let translation =
                        accessor_box(accessors, attrs["TRANSLATION"].as_u64().map(|i| i as usize));
                    let scale =
                        accessor_box(accessors, attrs["SCALE"].as_u64().map(|i| i as usize));
                    let count = translation.or(scale).map(|a| a.2).unwrap_or(1);
                    if count == 0 {
                        continue;
                    }
                    let (tmin, tmax) = translation
                        .map(|a| (a.0, a.1))
                        .unwrap_or(([0.0; 3], [0.0; 3]));
                    let scale_max = scale
                        .map(|a| {
                            (0..3)
                                .map(|i| a.0[i].abs().max(a.1[i].abs()))
                                .fold(1.0, f64::max)
                        })
                        .unwrap_or(1.0);
                    let radius = (0..8)
                        .map(|mask| {
                            let p = [
                                if mask & 1 == 0 {
                                    position.0[0]
                                } else {
                                    position.1[0]
                                },
                                if mask & 2 == 0 {
                                    position.0[1]
                                } else {
                                    position.1[1]
                                },
                                if mask & 4 == 0 {
                                    position.0[2]
                                } else {
                                    position.1[2]
                                },
                            ];
                            (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt() * scale_max
                        })
                        .fold(0.0, f64::max);
                    add_box(
                        (
                            [tmin[0] - radius, tmin[1] - radius, tmin[2] - radius],
                            [tmax[0] + radius, tmax[1] + radius, tmax[2] + radius],
                        ),
                        &world,
                        out,
                    );
                } else {
                    add_box((position.0, position.1), &world, out);
                }
            }
        }
        for child in node["children"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(serde_json::Value::as_u64)
        {
            visit(
                child as usize,
                &world,
                nodes,
                meshes,
                accessors,
                out,
                active,
            );
        }
        active.remove(&index);
    }
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut roots = doc["scenes"]
        .as_array()
        .and_then(|s| s.get(doc["scene"].as_u64().unwrap_or(0) as usize))
        .and_then(|s| s["nodes"].as_array())
        .cloned()
        .unwrap_or_default();
    if roots.is_empty() {
        let children: std::collections::HashSet<u64> = nodes
            .iter()
            .flat_map(|n| {
                n["children"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(serde_json::Value::as_u64)
            })
            .collect();
        roots = (0..nodes.len() as u64)
            .filter(|i| !children.contains(i))
            .map(serde_json::Value::from)
            .collect();
    }
    let mut active = std::collections::HashSet::new();
    for root in roots.iter().filter_map(serde_json::Value::as_u64) {
        visit(
            root as usize,
            &identity,
            nodes,
            meshes,
            accessors,
            &mut bounds,
            &mut active,
        );
    }
    if bounds.iter().all(|v| v.is_finite()) {
        Ok(bounds)
    } else {
        Err("GLB scene has no positioned mesh bounds".into())
    }
}

#[derive(Debug, Serialize)]
struct DxfExport {
    file: String,
    polyline: u64,
    layer: Vec<String>,
    warnings: Vec<String>,
}

fn legacy_log_path(path: &str) -> PathBuf {
    let lower = path.to_ascii_lowercase();
    let Some(name) = lower.strip_prefix("c:\\build\\") else {
        return PathBuf::from(path);
    };
    if !name.ends_with(".log") && name != "build-id.txt" {
        return PathBuf::from(path);
    }
    let base = std::env::var_os("APPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("XDG_STATE_HOME").map(PathBuf::from))
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/state")))
        .unwrap_or_else(std::env::temp_dir);
    base.join("TorReader 3D").join("logs").join(name)
}

#[tauri::command]
fn inspect_dxf(path: String) -> Result<DxfExport, String> {
    let file = fs::File::open(&path).map_err(|e| format!("{}: {}", path, e))?;
    let mut lines = std::io::BufReader::new(file).lines();
    let mut entity = String::new();
    let mut polyline = 0;
    let mut layer = Vec::new();
    let mut warnings = Vec::new();
    while let Some(code) = lines.next() {
        let code = code.map_err(|e| e.to_string())?;
        let value = match lines.next() {
            Some(value) => value.map_err(|e| e.to_string())?,
            None => break,
        };
        if code.trim() == "0" {
            entity = value.trim().to_owned();
            if entity == "POLYLINE" || entity == "LWPOLYLINE" || entity == "LINE" {
                polyline += 1;
            }
        } else if entity == "LAYER" && code.trim() == "2" {
            layer.push(value);
        } else if code.trim() == "999"
            && (value.to_ascii_lowercase().contains("warning")
                || value.to_ascii_lowercase().contains("warn"))
        {
            warnings.push(value);
        }
    }
    Ok(DxfExport {
        file: path,
        polyline,
        layer,
        warnings,
    })
}

// CEO 30/11: nhận GLB do ifc2glb (TorReader 3D) tạo — đọc 4 KB đầu phần JSON tìm generator
fn json_str_contains_ifc2glb(path: &str) -> bool {
    use std::io::Read;
    let mut buf = vec![0u8; 4096];
    match fs::File::open(path).and_then(|mut f| f.read(&mut buf)) {
        Ok(n) => String::from_utf8_lossy(&buf[..n]).contains("TorReader 3D ifc2glb"),
        Err(_) => false,
    }
}

#[tauri::command]
fn probe_glb(path: String) -> GlbProbe {
    let p = Path::new(&path);
    let meta = match fs::metadata(p) {
        Ok(m) => m,
        Err(_) => {
            return GlbProbe {
                ok: false,
                json_mb: 0.0,
                bin_mb: 0.0,
                needs_crush: false,
                total_mb: 0.0,
            };
        }
    };
    let total_mb = meta.len() as f64 / (1024.0 * 1024.0);

    let mut head = [0u8; 16];
    let mut f = match fs::File::open(p) {
        Ok(f) => f,
        Err(_) => {
            return GlbProbe {
                ok: false,
                json_mb: 0.0,
                bin_mb: 0.0,
                needs_crush: false,
                total_mb,
            };
        }
    };
    if f.read_exact(&mut head).is_err() {
        return GlbProbe {
            ok: false,
            json_mb: 0.0,
            bin_mb: 0.0,
            needs_crush: false,
            total_mb,
        };
    }

    if meta.len() < 20 {
        return GlbProbe {
            ok: false,
            json_mb: 0.0,
            bin_mb: 0.0,
            needs_crush: false,
            total_mb,
        };
    }

    // GLB magic: 0x46546C67 ("glTF")
    let magic = u32::from_le_bytes([head[0], head[1], head[2], head[3]]);
    if magic != 0x46546C67 {
        return GlbProbe {
            ok: false,
            json_mb: 0.0,
            bin_mb: 0.0,
            needs_crush: false,
            total_mb,
        };
    }

    let json_len = u32::from_le_bytes([head[12], head[13], head[14], head[15]]) as f64;
    let json_mb = json_len / (1024.0 * 1024.0);
    let bin_mb = total_mb - json_mb;
    // CEO 30/11: GLB do ifc2glb tạo đã gộp sẵn (không cần Python/numpy để nén)
    let needs_crush = json_mb > 20.0 && !json_str_contains_ifc2glb(&path);

    GlbProbe {
        ok: true,
        json_mb,
        bin_mb,
        needs_crush,
        total_mb,
    }
}

#[tauri::command]
fn crushed_paths(path: String) -> Option<(String, String)> {
    let p = Path::new(&path);
    let stem = p.file_stem()?.to_str()?;
    let parent = p.parent()?;
    let glb_path = parent.join(format!("{}.crushed.glb", stem));
    let index_path = parent.join(format!("{}.index.json", stem));

    if !glb_path.exists() || !index_path.exists() {
        return None;
    }

    let orig_modified = fs::metadata(p).ok()?.modified().ok()?;
    let glb_modified = fs::metadata(&glb_path).ok()?.modified().ok()?;
    let index_modified = fs::metadata(&index_path).ok()?.modified().ok()?;

    if glb_modified >= orig_modified && index_modified >= orig_modified {
        Some((
            glb_path.to_string_lossy().into_owned(),
            index_path.to_string_lossy().into_owned(),
        ))
    } else {
        None
    }
}

fn find_python() -> Result<String, String> {
    // 1. SKPVIEWER_PYTHON env
    if let Ok(p) = std::env::var("SKPVIEWER_PYTHON") {
        if Command::new(&p)
            .arg("-c")
            .arg("import numpy")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
        {
            return Ok(p);
        }
    }

    // 2. <repo>/projects/SkpViewer/.venv/Scripts/python.exe (Windows)
    let venv_scripts =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.venv/Scripts/python.exe");
    if venv_scripts.exists()
        && Command::new(&venv_scripts)
            .arg("-c")
            .arg("import numpy")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    {
        return Ok(venv_scripts.to_string_lossy().into_owned());
    }

    // 3. <repo>/projects/SkpViewer/.venv/bin/python (Linux)
    let venv_bin = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.venv/bin/python");
    if venv_bin.exists()
        && Command::new(&venv_bin)
            .arg("-c")
            .arg("import numpy")
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    {
        return Ok(venv_bin.to_string_lossy().into_owned());
    }

    // 4. py -3
    if Command::new("py")
        .arg("-3")
        .arg("-c")
        .arg("import numpy")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    {
        return Ok("py".to_string());
    }

    // 5. python
    if Command::new("python")
        .arg("-c")
        .arg("import numpy")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    {
        return Ok("python".to_string());
    }

    Err("No Python found that can import numpy. Tried: SKPVIEWER_PYTHON, .venv/Scripts/python.exe, .venv/bin/python, py -3, python".to_string())
}

#[tauri::command]
fn crush_glb(app: AppHandle, path: String) -> Result<CrushOut, String> {
    let python = find_python()?;
    let script_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../skpcrush/glbcrush.py");
    if !script_path.exists() {
        return Err(format!("Script not found: {}", script_path.display()));
    }

    let start = Instant::now();

    let mut cmd = Command::new(&python);
    cmd.arg(script_path.to_string_lossy().to_string());
    cmd.arg(&path);

    // Windows: CREATE_NO_WINDOW to avoid flashing console
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let mut child = cmd
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn Python: {}", e))?;

    let stdout = child.stdout.take().expect("Failed to capture stdout");
    let reader = std::io::BufReader::new(stdout);

    use std::io::BufRead;
    for line in reader.lines() {
        let line = line.map_err(|e| format!("Read error: {}", e))?;
        let _ = app.emit("crush://progress", &line);
    }

    let status = child.wait().map_err(|e| format!("Wait error: {}", e))?;
    if !status.success() {
        let mut err_out = String::new();
        if let Some(stderr) = child.stderr.take() {
            use std::io::Read;
            let _ = std::io::BufReader::new(stderr).read_to_string(&mut err_out);
        }
        return Err(format!("glbcrush.py failed ({}): {}", status, err_out));
    }

    let elapsed = start.elapsed().as_secs_f64();
    let p = Path::new(&path);
    let stem = p
        .file_stem()
        .ok_or("No file stem")?
        .to_str()
        .ok_or("Bad stem")?;
    let parent = p.parent().ok_or("No parent")?;
    let glb = parent.join(format!("{}.crushed.glb", stem));
    let index = parent.join(format!("{}.index.json", stem));

    Ok(CrushOut {
        glb: glb.to_string_lossy().into_owned(),
        index: index.to_string_lossy().into_owned(),
        seconds: elapsed,
    })
}

fn find_openskp() -> Result<String, String> {
    let mut tried = Vec::new();

    // 1. SKPVIEWER_SKPGRIND env
    if let Ok(p) = std::env::var("SKPVIEWER_SKPGRIND") {
        tried.push(p.clone());
        if Path::new(&p).exists() {
            return Ok(p);
        }
    }

    // 2. Beside the app executable
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let names: &[&str] = if cfg!(target_os = "windows") {
                &["skpgrind.exe", "skpgrind-x86_64-pc-windows-msvc.exe"]
            } else {
                &["skpgrind", "skpgrind-x86_64-unknown-linux-gnu"]
            };
            for name in names {
                let p = dir.join(name);
                tried.push(p.to_string_lossy().into_owned());
                if p.exists() {
                    return Ok(p.to_string_lossy().into_owned());
                }
            }
        }
    }

    let name = if cfg!(target_os = "windows") {
        "skpgrind-x86_64-pc-windows-msvc.exe"
    } else {
        "skpgrind-x86_64-unknown-linux-gnu"
    };
    let development = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("bin")
        .join(name);
    tried.push(development.to_string_lossy().into_owned());
    if development.is_file() {
        return Ok(development.to_string_lossy().into_owned());
    }

    Err(format!(
        "skpgrind.exe not found. Tried: {}",
        tried.join(", ")
    ))
}

fn validate_new_glb_output(path: &Path) -> Result<(), String> {
    if path.exists()
        || !path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("glb"))
    {
        return Err(format!(
            "conversion output must be a new .glb file: {}",
            path.display()
        ));
    }
    Ok(())
}

#[tauri::command]
fn convert_skp(
    app: AppHandle,
    path: String,
    output_path: Option<String>,
    textures: Option<bool>,
    edges: Option<bool>,
    keep_hidden: Option<bool>,
    batch_threshold: Option<i32>,
) -> Result<ConvertOut, String> {
    let openskp = find_openskp()?;
    let p = Path::new(&path);
    let parent = p.parent().ok_or("No parent dir")?;
    let stem = p.file_stem().ok_or("No file stem")?;
    let custom_output = output_path.is_some();
    let out_glb = output_path
        .map(PathBuf::from)
        .unwrap_or_else(|| parent.join(format!("{}.glb", stem.to_string_lossy())));
    if custom_output {
        validate_new_glb_output(&out_glb)?;
    }

    let start = Instant::now();

    let mut cmd = Command::new(&openskp);
    cmd.arg(&path).arg(&out_glb);
    if textures.unwrap_or(true) {
        cmd.arg("--textures");
    }
    if edges.unwrap_or(false) {
        cmd.arg("--edges");
    }
    if keep_hidden.unwrap_or(false) {
        cmd.arg("--keep-hidden");
    }
    let k = batch_threshold.unwrap_or(2).clamp(1, 64);
    cmd.arg("--batch-threshold").arg(k.to_string());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }

    let mut child = cmd
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn skpgrind: {}", e))?;

    // Store PID for cancel
    {
        let mut lock = CONVERT_CHILD.lock().unwrap();
        *lock = Some(child.id());
    }

    let stdout = child.stdout.take().expect("Failed to capture stdout");
    let reader = std::io::BufReader::new(stdout);

    use std::io::BufRead;
    for line in reader.lines() {
        let line = line.map_err(|e| format!("Read error: {}", e))?;
        let _ = app.emit("convert://progress", &line);
    }

    let status = child.wait().map_err(|e| format!("Wait error: {}", e))?;

    // Clear PID
    {
        let mut lock = CONVERT_CHILD.lock().unwrap();
        *lock = None;
    }

    if !status.success() {
        let mut err_out = String::new();
        if let Some(stderr) = child.stderr.take() {
            use std::io::Read;
            let _ = std::io::BufReader::new(stderr).read_to_string(&mut err_out);
        }
        return Err(format!("skpgrind failed ({}): {}", status, err_out));
    }

    // skpgrind already emits a lean GLB plus its .index.json sidecar, so there
    // is nothing left to post-process. The old pipeline ran glbcrush.py here
    // because openskp_export_glb flattened every instance into one fat mesh.
    let elapsed = start.elapsed().as_secs_f64();

    Ok(ConvertOut {
        glb: out_glb.to_string_lossy().into_owned(),
        seconds: elapsed,
    })
}

// CEO 30/11: IFC → GLB bằng Node + web-ifc 0.0.77 (tools_ai/ifc2glb.mjs). Lưu <tên>.ifc.glb cạnh tệp; lần sau dùng lại nếu mới hơn IFC.
fn find_ifc2glb() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("tools_ai/ifc2glb.mjs"));
            candidates.push(dir.join("resources/tools_ai/ifc2glb.mjs"));
        }
    }
    candidates.push(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tools_ai/ifc2glb.mjs"));
    candidates.into_iter().find(|p| p.is_file()).ok_or_else(|| "IFC converter is missing; reinstall the app".into())
}

#[tauri::command]
fn convert_ifc(app: AppHandle, path: String) -> Result<ConvertOut, String> {
    let p = Path::new(&path);
    let parent = p.parent().ok_or("No parent dir")?;
    let name = p.file_name().ok_or("No file name")?.to_string_lossy().to_string();
    let out_glb = parent.join(format!("{}.glb", name));
    let start = Instant::now();
    if let (Ok(src), Ok(dst)) = (fs::metadata(p), fs::metadata(&out_glb)) {
        if dst.len() > 0 && dst.modified().ok() >= src.modified().ok() {
            return Ok(ConvertOut { glb: out_glb.to_string_lossy().to_string(), seconds: 0.0 });
        }
    }
    let script = find_ifc2glb()?;
    let mut cmd = Command::new(find_node());
    cmd.arg("--max-old-space-size=12288").arg(&script).arg(&path).arg(&out_glb);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to start IFC converter: {}", e))?;
    { *CONVERT_CHILD.lock().unwrap() = Some(child.id()); }
    let stdout = child.stdout.take().expect("stdout");
    use std::io::BufRead;
    for line in std::io::BufReader::new(stdout).lines() {
        let line = line.map_err(|e| format!("Read error: {}", e))?;
        let _ = app.emit("convert://progress", &line);
    }
    let status = child.wait().map_err(|e| format!("Wait error: {}", e))?;
    { *CONVERT_CHILD.lock().unwrap() = None; }
    if !status.success() {
        let mut err_out = String::new();
        if let Some(stderr) = child.stderr.take() {
            use std::io::Read;
            let _ = std::io::BufReader::new(stderr).read_to_string(&mut err_out);
        }
        let _ = fs::remove_file(&out_glb);
        return Err(format!("IFC conversion failed ({}): {}", status, err_out.trim()));
    }
    Ok(ConvertOut { glb: out_glb.to_string_lossy().to_string(), seconds: start.elapsed().as_secs_f64() })
}

#[tauri::command]
fn cancel_convert() -> Result<(), String> {
    let mut lock = CONVERT_CHILD.lock().unwrap();
    if let Some(pid) = lock.take() {
        #[cfg(not(target_os = "windows"))]
        let _ = pid;
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/F", "/T"])
                .creation_flags(0x08000000)
                .output();
        }
    }
    Ok(())
}

#[tauri::command]
fn probe_config() -> (
    String,
    String,
    u64,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
    String,
) {
    (
        std::env::var("SKPV_OPEN").unwrap_or_default(),
        std::env::var("SKPV_SHOT").unwrap_or_default(),
        std::env::var("SKPV_WAIT")
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(25),
        std::env::var("SKPV_ZOOM").unwrap_or_default(),
        std::env::var("SKPV_ORBIT").unwrap_or_default(),
        std::env::var("SKPV_TARGET").unwrap_or_default(),
        std::env::var("SKPV_DIST").unwrap_or_default(),
        std::env::var("SKPV_LAYOUT").unwrap_or_default(),
        std::env::var("SKPV_SELFTEST").unwrap_or_default(),
        std::env::var("SKPV_EXPORT").unwrap_or_default(),
        std::env::var("SKPV_PERF").unwrap_or_default(),
        std::env::var("SKPV_LEVEL").unwrap_or_default(),
        std::env::var("SKPV_BIMTEST").unwrap_or_default(),
        std::env::var("SKPV_CAMTRACE").unwrap_or_default(),
    )
}

#[tauri::command]
fn write_text_file(path: String, contents: String) -> Result<(), String> {
    let path = legacy_log_path(&path);
    if path.parent().is_some_and(|p| p != Path::new("")) {
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    }
    fs::write(path, contents).map_err(|e| e.to_string())
}

#[tauri::command]
fn append_text_file(path: String, contents: String) -> Result<(), String> {
    use std::io::Write;
    let path = legacy_log_path(&path);
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .map_err(|e| e.to_string())?;
    f.write_all(contents.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
fn write_binary_file(path: String, contents: Vec<u8>) -> Result<(), String> {
    let path = PathBuf::from(path);
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(path, contents).map_err(|e| e.to_string())
}

#[tauri::command]
fn check_elevation_outputs(paths: Vec<String>) -> Result<(), String> {
    for path in paths {
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("check output {path}: {error}")),
            Ok(_) => return Err(format!("Không ghi đè tệp đã tồn tại: {path}")),
        }
    }
    Ok(())
}

#[tauri::command]
fn write_new_elevation_file(path: String, contents: Vec<u8>) -> Result<(), String> {
    use std::io::Write;
    let path = PathBuf::from(path);
    if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .and_then(|mut file| file.write_all(&contents))
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(legacy_log_path(&path)).map_err(|e| e.to_string())
}

fn install_tr3d_api(response: &mut http::Response<std::borrow::Cow<'static, [u8]>>) {
    let Ok(html) = std::str::from_utf8(response.body()) else {
        return;
    };
    let html = html.replace(
        "tauriListen = window.__TAURI_INTERNALS__.listen;",
        "tauriListen = window.__TAURI__?.event?.listen;",
    ).replace(
        "tauriInvoke = window.__TAURI_INTERNALS__.invoke;",
        "tauriInvoke = captureNativeLogs(window.__TAURI_INTERNALS__.invoke);",
    ).replace(
        r#"    if (filePath.toLowerCase().endsWith('.skp')) {
      showToast('Use Convert\u2026 to turn a .skp into a .glb first');
      return;
    }
    loadFileFromPath(filePath);"#,
        "    window.tr3d.open(filePath).catch(error => window.tr3d.log('error', error.message));",
    );
    let Some(script) = html.find("<script type=\"module\">") else {
        return;
    };
    let Some(close) = html[script..].find("</script>").map(|at| script + at) else {
        return;
    };
    let bridge = r#"
import { installTr3dApi } from './tr3d-api.js';
import { captureNativeLogs } from './tr3d-api.js';
import { drawElevationKeyPlan, elevationFilename } from './tr3d-elevation.js';
let __tr3dIsolated = null;
const __tr3dBox = b => b && !b.isEmpty() ? { min: [b.min.x,b.min.y,b.min.z], max: [b.max.x,b.max.y,b.max.z] } : { min: null, max: null };
const __tr3dRestore = () => {
  if (!__tr3dIsolated) return { isolated: false };
  const ps = window.psState(), state = __tr3dIsolated;
  if (state.model !== currentModel) { __tr3dIsolated = null; return { isolated: false }; }
  for (const [mesh, snap] of state.instanced) {
    mesh.instanceMatrix.array.set(snap.matrices); mesh.count = snap.count; mesh.instanceMatrix.needsUpdate = true;
    if (snap.colors && mesh.instanceColor) { mesh.instanceColor.array.set(snap.colors); mesh.instanceColor.needsUpdate = true; }
    for (const [entry, slot, inst] of snap.slots) { entry.slot = slot; entry.inst = inst; }
  }
  for (const [mesh, snap] of state.batches) {
    for (const [run, first] of snap.offsets) run.first = first;
    mesh.geometry.setIndex(snap.index); ps.batchOf.get(mesh).runs = snap.runs;
    _edgeCache.delete(mesh.geometry.uuid);
  }
  for (const [mesh, visible] of state.visibility) mesh.visible = visible;
  __tr3dIsolated = null;
  psSelectKeys([...ps.selected], 'replace');
  return { isolated: false };
};
const __tr3dName = (entry, kind) => {
  const placement = sidecarData?.placements?.[entry.pid];
  return kind === 'tag' ? (placement?.[2] || entry.mesh.userData?.tag) : (placement?.[1] || sidecarData?.definitions?.[placement?.[0]] || entry.mesh.name);
};
const __tr3dNamed = (filter, value) => {
  const ps = window.psState(), groups = new Map();
  if (!currentModel) throw new Error('No model is open');
  const kind = typeof filter === 'string' ? filter : (filter?.filter || 'model');
  const wanted = typeof filter === 'object' ? filter.value : value;
  if (kind === 'model') return { filter: kind, ...__tr3dBox(bounds), objects: ps.entries.filter(e => e.alive !== false).length };
  if (kind !== 'tag' && kind !== 'component' && kind !== 'selection') throw new TypeError('filter must be model, tag, component, or selection');
  const selected = kind === 'selection';
  for (let i = 0; i < ps.entries.length; i++) {
    const entry = ps.entries[i];
    if (entry.alive === false || (selected && !ps.selected.has(entry.key))) continue;
    const name = selected ? 'selection' : __tr3dName(entry, kind);
    if (!name || (wanted && name !== wanted)) continue;
    let group = groups.get(name);
    if (!group) groups.set(name, group = { name, objects: 0, box: new THREE.Box3() });
    group.objects++;
    if (ps.boxes[i]) group.box.union(ps.boxes[i]);
  }
  const result = [...groups.values()].map(g => ({ name: g.name, objects: g.objects, ...__tr3dBox(g.box) }));
  if (wanted && !result.length) throw new Error(`No ${kind} named "${wanted}"`);
  if (selected) return { filter: kind, ...__tr3dBox(ps.boxes.filter((_,i) => ps.selected.has(ps.entries[i]?.key)).reduce((a,b) => a.union(b), new THREE.Box3())), objects: result[0]?.objects || 0 };
  return { filter: kind, groups: result, objects: result.reduce((n,g) => n + g.objects,0) };
};
window.tr3d = installTr3dApi({
  open: async (path, progress) => {
    if (!IS_TAURI) throw new Error('Opening a filesystem path requires the desktop app');
    __tr3dRestore();
    const old = currentModel;
    let modelPath = path;
    if (/\.skp$/i.test(path)) {
      progress(10);
      const outputPath = path.replace(/\.skp$/i, `.tr3d-open-${Date.now()}.glb`);
      modelPath = (await tauriInvoke('convert_skp', { path, outputPath, textures: true })).glb;
    }
    const toast = document.querySelector('#vtoast'); if (toast) toast.textContent = '';
    let loadError;
    loadFileFromPath(modelPath).catch(error => { loadError = error; });
    const start = Date.now();
    while (Date.now() - start < 1800000) {
      if (loadError) throw loadError;
      if (currentModelPath === modelPath && currentModel && currentModel !== old && overlay.classList.contains('hd')) return { path: modelPath, triangles: totalTriangles };
      const message = document.querySelector('.ov-msg')?.textContent || '';
      const match = message.match(/(\d+)%/); if (match) progress(match[1]);
      const failure = document.querySelector('#vtoast')?.textContent || '';
      if (overlay.classList.contains('hd') && /not a valid glb|probe_glb failed|fetch failed|crush failed|^error:/i.test(failure)) throw new Error(failure);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('Model did not finish loading within 30 minutes');
  },
  status: () => ({ state: currentModel ? 'ready' : 'idle', path: currentModelPath, triangles: totalTriangles, objects: window.psState().entries.filter(e => e.alive !== false).length, message: document.querySelector('.ov-msg')?.textContent || '' }),
  bounds: __tr3dNamed,
  section: options => {
    if (!currentModel) throw new Error('No model is open');
    const { axis, at, depth, flip, colorBy, hlr } = options;
    if (axis !== undefined && !['x','y','z'].includes(axis)) throw new TypeError('axis must be x, y, or z');
    if (at !== undefined && !Number.isFinite(at)) throw new TypeError('at must be a finite model coordinate');
    if (depth !== undefined && (!Number.isFinite(depth) || depth < 0)) throw new TypeError('depth must be a non-negative number');
    if (flip !== undefined && typeof flip !== 'boolean') throw new TypeError('flip must be a boolean');
    if (hlr !== undefined && typeof hlr !== 'boolean') throw new TypeError('hlr must be a boolean');
    if (colorBy !== undefined && !['none','tag','component','comp','material','mat'].includes(colorBy)) throw new TypeError('colorBy must be none, tag, component, or material');
    if (axis) document.getElementById('sax').value = axis;
    if (depth !== undefined) document.getElementById('sdep').value = String(depth);
    if (flip !== undefined) document.getElementById('sflip').checked = !!flip;
    if (colorBy !== undefined) document.getElementById('scolor').value = ({ component: 'comp', material: 'mat' })[colorBy] || colorBy;
    if (hlr !== undefined) document.getElementById('shlr').checked = !!hlr;
    if (!secActive) window.toggleSec();
    if (at !== undefined) { document.getElementById('shh').value = String(at); window.updSecFromHeight(); }
    else window.updSec();
    return { active: secActive, axis: document.getElementById('sax').value, at: Number(document.getElementById('shh').value), depth: secDepth, flip: document.getElementById('sflip').checked, colorBy: document.getElementById('scolor').value, hlr: document.getElementById('shlr').checked };
  },
  exportDXF: async options => {
    if (!currentModel || !secActive) throw new Error('Open a model and set a section before exporting');
    if (!/\.dxf$/i.test(options.path)) throw new TypeError('DXF output path must end in .dxf');
    const previous = window.__skpvExportPath;
    window.__skpvExportPath = options.path;
    try {
      // Core cut/HLR traversals include invisible meshes; export only visible geometry.
      const traverse = currentModel.traverse;
      const overlays = window.psState().overlay.map(mesh => [mesh, mesh.visible]);
      for (const [mesh] of overlays) mesh.visible = false;
      currentModel.traverse = currentModel.traverseVisible;
      window._lastSectionStat = null;
      try { await window.exportSectionDXF(); }
      finally { currentModel.traverse = traverse; for (const [mesh, visible] of overlays) mesh.visible = visible; }
      const message = document.querySelector('#vtoast')?.textContent || '';
      if (!message.startsWith('DXF saved to ')) throw new Error(message || 'DXF export did not complete');
    }
    finally { window.__skpvExportPath = previous; }
    const result = await tauriInvoke('inspect_dxf', { path: options.path });
    if (!result.polyline) throw new Error('DXF contains no polylines');
    if (document.getElementById('shlr').checked) result.warnings.push('Viewer HLR uses the existing approximate depth buffer; exact elevations require the TR3D-MD module');
    result.warnings.push(...((window._lastSectionStat?.capped) ? ['Projected-edge limit reached; some lines are missing'] : []));
    if (window._lastSectionStat?.edgeSourceDerived > 0 && window._lastSectionStat?.edgeSourceReal === 0) result.warnings.push('Model contains no exported SketchUp edges; curved outlines are derived from triangles');
    return result;
  },
  elevations: async (options, progress) => {
    if (!IS_TAURI || typeof tauriInvoke !== 'function') throw new Error('Mặt đứng qua API cần ứng dụng desktop.');
    const controller = window.tr3dElevation, dialog = document.querySelector('.tr3d-elevation');
    if (!controller || !dialog) throw new Error('Module TR3D-MD chưa đăng ký Mặt đứng.');
    if (!currentModel) throw new Error('Hãy mở mô hình trước khi xuất mặt đứng.');
    if (!dialog.querySelector('[data-action="cancel"]').disabled) throw new Error('Một lệnh mặt đứng đang chạy.');
    const box = window.tr3d.bounds('model');
    const height = options.height ?? (box.min[2] + (box.max[2] - box.min[2]) * .25);
    const resolution = options.resolution ?? 25, north = options.northAngle ?? 0;
    if (![height, resolution, north].every(Number.isFinite) || resolution <= 0) throw new TypeError('height, resolution, northAngle phải là số hữu hạn; resolution phải dương.');
    if (options.depth !== undefined && (!Number.isFinite(options.depth) || options.depth <= 0)) throw new TypeError('depth phải là số hữu hạn, dương.');
    const fields = Object.fromEntries(['height','resolution','north','selection'].map(name => [name, dialog.querySelector(`[data-field="${name}"]`)]));
    fields.height.value = String(height); fields.resolution.value = String(resolution); fields.north.value = String(north);
    fields.selection.checked = !!options.selection;
    progress(2);
    await controller.refresh();
    const status = dialog.querySelector('[role="status"]');
    if (status.classList.contains('error')) throw new Error(status.textContent || 'Không lập được mặt bằng mặt đứng.');
    const plan = controller.plan;
    const slices = controller.slices.filter(slice => slice.enabled !== false && (!options.block || slice.block === options.block))
      .map(slice => ({ ...slice, ...(options.depth === undefined ? {} : { depth: options.depth }) }));
    if (!plan || !slices.length) throw new Error('Không có lát mặt đứng để xuất.');
    const names = slices.map(slice => elevationFilename(slice, north));
    if (new Set(names.map(name => name.toLowerCase())).size !== names.length) throw new Error('Tên DXF bị trùng.');
    const directory = options.path.replace(/[\\/]$/, '');
    const imagePath = `${directory}/MAT_BANG_CHI_DAN.png`;
    await tauriInvoke('check_elevation_outputs', { paths: [...names.map(name => `${directory}/${name}`), imagePath] });
    const controls = [...dialog.querySelectorAll('button,input,select')].map(element => [element, element.disabled]);
    controls.forEach(([element]) => { element.disabled = true; });
    const files = [];
    try {
    for (let i = 0; i < slices.length; i++) {
      const file = `${directory}/${names[i]}`;
      let first = true;
      const result = await controller.client.exportDxf({ ...slices[i], resolution }, async contents => {
        await tauriInvoke(first ? 'write_new_elevation_file' : 'append_text_file', { path: file, contents: first ? Array.from(new TextEncoder().encode(contents)) : contents });
        first = false;
      });
      files.push({ id: slices[i].id, file, ...result });
      progress(5 + Math.round((i + 1) * 85 / slices.length));
    }
    const canvas = document.createElement('canvas');
    drawElevationKeyPlan(canvas, plan, slices, north);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Không tạo được ảnh mặt bằng chỉ dẫn.');
    const data = Array.from(new Uint8Array(await blob.arrayBuffer()));
    await tauriInvoke('write_new_elevation_file', { path: imagePath, contents: data });
    return { directory: options.path, blocks: new Set(slices.map(slice => slice.block)).size, slices: files.length, files, keyPlan: { file: imagePath, bytes: data.length, width: canvas.width, height: canvas.height } };
    } finally { controls.forEach(([element, disabled]) => { element.disabled = disabled; }); }
  },
  select: query => {
    if (!currentModel) throw new Error('No model is open');
    const ps = window.psState(), mode = query.mode || 'replace';
    if (!['replace','add','sub'].includes(mode)) throw new TypeError('mode must be replace, add, or sub');
    if (query.box) {
      if (Array.isArray(query.box)) {
        if (query.box.length!==4 || !query.box.every(Number.isFinite)) throw new TypeError('screen box must be [x,y,width,height]');
        psMarquee(...query.box, mode, !!query.crossing); return { selected: ps.selected.size };
      }
      const { min, max } = query.box;
      if (!Array.isArray(min) || !Array.isArray(max) || min.length !== 3 || max.length !== 3) throw new TypeError('box must contain 3D min and max coordinates');
      if (![...min,...max].every(Number.isFinite) || min.some((n,i)=>n>max[i])) throw new TypeError('box coordinates must be finite and ordered');
      const hit = ps.entries.filter((entry,i) => { const b=ps.boxes[i]; return entry.alive !== false && b && b.min.x<=max[0]&&b.max.x>=min[0]&&b.min.y<=max[1]&&b.max.y>=min[1]&&b.min.z<=max[2]&&b.max.z>=min[2]; }).map(e=>e.key);
      psSelectKeys(hit, mode); return { selected: ps.selected.size };
    }
    const kind = query.tag !== undefined ? 'tag' : query.component !== undefined ? 'component' : null;
    if (!kind) throw new TypeError('select requires box, tag, or component');
    const name = String(query[kind]);
    const keys = ps.entries.filter(e => e.alive !== false && __tr3dName(e, kind) === name).map(e=>e.key);
    psSelectKeys(keys, mode); return { selected: ps.selected.size, [kind]: name };
  },
  isolate: () => {
    const ps = window.psState();
    if (__tr3dIsolated) return __tr3dRestore();
    if (!ps.selected.size) throw new Error('Select objects before isolating');
    const selected = new Set([...ps.selected].map(key => ps.byKey.get(key)).filter(e => e && e.alive !== false));
    const entriesByMesh = new Map();
    for (const entry of ps.entries) if (entry.alive !== false) {
      if (!entriesByMesh.has(entry.mesh)) entriesByMesh.set(entry.mesh, []);
      entriesByMesh.get(entry.mesh).push(entry);
    }
    const state = __tr3dIsolated = { model: currentModel, visibility: new Map(), instanced: new Map(), batches: new Map() };
    currentModel.traverse(mesh => {
      if (!mesh.isMesh && !mesh.isLineSegments) return;
      state.visibility.set(mesh, mesh.visible);
      const entries = entriesByMesh.get(mesh) || [];
      if (mesh.isInstancedMesh) {
        const chosen = entries.filter(e => selected.has(e));
        const snap = { matrices: new Float32Array(mesh.instanceMatrix.array), colors: mesh.instanceColor ? new Float32Array(mesh.instanceColor.array) : null, count: mesh.count, slots: entries.map(e => [e,e.slot,e.inst]) };
        state.instanced.set(mesh, snap);
        chosen.sort((a,b) => a.slot-b.slot);
        const matrix=new THREE.Matrix4();
        for (let i=0;i<chosen.length;i++) {
          const source=chosen[i].slot; matrix.fromArray(snap.matrices,source*16);
          mesh.setMatrixAt(i,matrix); chosen[i].slot=i; chosen[i].inst=i;
          if (snap.colors && mesh.instanceColor) mesh.instanceColor.array.set(snap.colors.subarray(source*3,source*3+3),i*3);
        }
        mesh.count=chosen.length; mesh.instanceMatrix.needsUpdate=true; if(mesh.instanceColor) mesh.instanceColor.needsUpdate=true;
        mesh.visible=chosen.length>0;
      } else if (ps.batchOf.has(mesh)) {
        const chosen=entries.filter(e=>selected.has(e)&&e.run).sort((a,b)=>a.run.first-b.run.first), info=ps.batchOf.get(mesh), old=mesh.geometry.index;
        const snap={index:old,runs:info.runs,offsets:info.runs.map(run=>[run,run.first])}; state.batches.set(mesh,snap);
        const indices=new Uint32Array(chosen.reduce((n,e)=>n+e.run.count,0)); let offset=0;
        for(const entry of chosen){ const run=entry.run; indices.set(old.array.subarray(run.first,run.first+run.count),offset); run.first=offset; offset+=run.count; }
        mesh.geometry.setIndex(new THREE.BufferAttribute(indices,1)); info.runs=chosen.map(e=>e.run); mesh.visible=chosen.length>0;
        _edgeCache.delete(mesh.geometry.uuid);
      } else mesh.visible=entries.some(e=>selected.has(e));
    });
    psSelectKeys([...ps.selected], 'replace');
    return { isolated: true, objects: selected.size, meshes: new Set([...selected].map(e=>e.mesh)).size };
  },
  showAll: __tr3dRestore,
  screenshot: async path => {
    if (!IS_TAURI) throw new Error('Saving a screenshot by path requires the desktop app');
    renderer.render(scene, camera);
    const data = renderer.domElement.toDataURL('image/png').split(',')[1];
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    await tauriInvoke('write_binary_file', { path, contents: Array.from(bytes) });
    return { file: path, bytes: bytes.length, width: renderer.domElement.width, height: renderer.domElement.height };
  },
});
"#;
    let mut injected = String::with_capacity(html.len() + bridge.len());
    injected.push_str(&html[..close]);
    injected.push_str(bridge);
    injected.push_str(&html[close..]);
    *response.body_mut() = std::borrow::Cow::Owned(injected.into_bytes());
    response.headers_mut().remove(http::header::CONTENT_LENGTH);
}

#[cfg(target_os = "windows")]
fn set_window_icons(app: &tauri::App) {
    use tauri::Manager;
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{HINSTANCE, LPARAM, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, LoadImageW, SendMessageW, ICON_BIG, ICON_SMALL, IMAGE_FLAGS, IMAGE_ICON,
        SM_CXICON, SM_CXSMICON, SM_CYICON, SM_CYSMICON, WM_SETICON,
    };

    unsafe {
        // ponytail: ID 32512 = IDI_APPLICATION. tauri-build 2.6.3 winres embeds
        // icon.ico there (set_icon_with_id "32512"), NOT id 1.
        let name = PCWSTR(32512usize as *const u16);
        let Ok(module_bytes) = GetModuleHandleW(PCWSTR::null()) else {
            return;
        };
        let hinst: HINSTANCE = module_bytes.into();
        let Some(w) = app.get_webview_window("main") else {
            return;
        };
        let Ok(hwnd) = w.hwnd() else {
            return;
        };
        let big = LoadImageW(
            Some(hinst),
            name,
            IMAGE_ICON,
            GetSystemMetrics(SM_CXICON),
            GetSystemMetrics(SM_CYICON),
            IMAGE_FLAGS(0),
        );
        let small = LoadImageW(
            Some(hinst),
            name,
            IMAGE_ICON,
            GetSystemMetrics(SM_CXSMICON),
            GetSystemMetrics(SM_CYSMICON),
            IMAGE_FLAGS(0),
        );
        if let Ok(icon) = big {
            SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_BIG as usize)),
                Some(LPARAM(icon.0 as isize)),
            );
        }
        if let Ok(icon) = small {
            SendMessageW(
                hwnd,
                WM_SETICON,
                Some(WPARAM(ICON_SMALL as usize)),
                Some(LPARAM(icon.0 as isize)),
            );
        }
    }
}

pub fn run() {
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    if args.first().and_then(|s| s.to_str()) == Some("--mat-dung") {
        if let Err(error) = run_headless_elevation(&args) {
            eprintln!("Mặt đứng thất bại: {error}");
            std::process::exit(1);
        }
        return;
    }
    if let Some(arg) = args.iter().find(|arg| {
        matches!(
            Path::new(arg)
                .extension()
                .and_then(|s| s.to_str())
                .map(str::to_ascii_lowercase)
                .as_deref(),
            Some("glb" | "skp")
        )
    }) {
        let input = match fs::canonicalize(arg) {
            Ok(path) if path.is_file() => path,
            result => {
                eprintln!(
                    "Không mở được mô hình {}: {result:?}",
                    Path::new(arg).display()
                );
                std::process::exit(1);
            }
        };
        let path = if input
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s.eq_ignore_ascii_case("skp"))
        {
            match convert_startup_skp(&input) {
                Ok(path) => path,
                Err(error) => {
                    eprintln!("Không mở được SketchUp: {error}");
                    std::process::exit(1);
                }
            }
        } else {
            input
        };
        std::env::set_var("SKPV_OPEN", path);
    }
    let mut context = tauri::generate_context!();
    for window in &mut context.config_mut().app.windows {
        if window.label == "main" {
            window.create = false;
        }
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![
            probe_glb,
            crushed_paths,
            crush_glb,
            convert_skp,
            convert_ifc,
            cancel_convert,
            probe_config,
            write_text_file,
            append_text_file,
            write_binary_file,
            check_elevation_outputs,
            write_new_elevation_file,
            read_text_file,
            inspect_dxf
        ])
        .setup(|app| {
            let config = app
                .config()
                .app
                .windows
                .iter()
                .find(|w| w.label == "main")
                .ok_or("main window configuration missing")?
                .clone();
            tauri::WebviewWindowBuilder::from_config(app, &config)?
                .on_web_resource_request(|request, response| {
                    if request.uri().path().ends_with("/index.html") || request.uri().path() == "/"
                    {
                        install_tr3d_api(response);
                    }
                })
                .build()?;
            #[cfg(target_os = "windows")]
            set_window_icons(app);
            Ok(())
        })
        .run(context)
        .expect("error while running tauri application");
}

fn convert_startup_skp(input: &Path) -> Result<PathBuf, String> {
    let converter = find_openskp()?;
    let stem = input
        .file_stem()
        .and_then(|s| s.to_str())
        .ok_or("invalid SketchUp filename")?;
    let output = input.with_file_name(format!("{stem}.tr3d-open-{}.glb", std::process::id()));
    validate_new_glb_output(&output)?;
    let result = Command::new(converter)
        .arg(input)
        .arg(&output)
        .arg("--textures")
        .arg("--batch-threshold")
        .arg("2")
        .output()
        .map_err(|e| format!("start skpgrind: {e}"))?;
    if !result.status.success() {
        return Err(format!(
            "skpgrind failed: {}",
            String::from_utf8_lossy(&result.stderr)
        ));
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dxf_inspection_counts_entities_and_reports_layers() {
        let path = std::env::temp_dir().join(format!("tr3d-inspect-{}.dxf", std::process::id()));
        fs::write(&path, "0\nSECTION\n2\nTABLES\n0\nLAYER\n2\nWalls\n0\nENDTAB\n0\nENDSEC\n999\nWarning: capped\n0\nSECTION\n2\nENTITIES\n0\nPOLYLINE\n0\nSEQEND\n0\nLINE\n0\nENDSEC\n0\nEOF\n").unwrap();
        let report = inspect_dxf(path.to_string_lossy().into_owned()).unwrap();
        fs::remove_file(path).unwrap();
        assert_eq!(report.polyline, 2);
        assert_eq!(report.layer, ["Walls"]);
        assert_eq!(report.warnings, ["Warning: capped"]);
    }

    #[test]
    fn legacy_logs_are_redirected_to_the_platform_log_folder() {
        let path = legacy_log_path(r"C:\BUILD\skpviewer-errors.log");
        assert_eq!(path.file_name().unwrap(), "skpviewer-errors.log");
        assert_eq!(path.parent().unwrap().file_name().unwrap(), "logs");
        assert_eq!(
            path.parent()
                .unwrap()
                .parent()
                .unwrap()
                .file_name()
                .unwrap(),
            "TorReader 3D"
        );
        assert!(!path
            .to_string_lossy()
            .to_ascii_lowercase()
            .starts_with(r"c:\build"));
    }

    #[test]
    fn elevation_arguments_require_a_model_output_and_positive_depth() {
        let args = [
            "--mat-dung",
            "model.glb",
            "--out",
            "exports",
            "--do-sau",
            "500",
        ]
        .map(std::ffi::OsString::from);
        let job = parse_elevation_args(&args).unwrap();
        assert_eq!(job.input, PathBuf::from("model.glb"));
        assert_eq!(job.output, PathBuf::from("exports"));
        assert_eq!(job.depth, Some(500.0));
        let invalid = [
            "--mat-dung",
            "model.glb",
            "--out",
            "exports",
            "--do-sau",
            "0",
        ]
        .map(std::ffi::OsString::from);
        assert!(parse_elevation_args(&invalid).is_err());
    }

    #[test]
    fn elevation_arguments_accept_plan_resolution_and_north_controls() {
        let args = [
            "--mat-dung",
            "model.glb",
            "--out",
            "exports",
            "--cao-do",
            "12000",
            "--mm-px",
            "25",
            "--cell",
            "100",
            "--goc-bac",
            "30",
        ]
        .map(std::ffi::OsString::from);
        let job = parse_elevation_args(&args).unwrap();
        assert_eq!(job.height, Some(12000.0));
        assert_eq!(job.resolution, Some(25.0));
        assert_eq!(job.cell, Some(100.0));
        assert_eq!(job.north, Some(30.0));
        let invalid = [
            "--mat-dung",
            "model.glb",
            "--out",
            "exports",
            "--mm-px",
            "NaN",
        ]
        .map(std::ffi::OsString::from);
        assert!(parse_elevation_args(&invalid).is_err());
    }

    #[test]
    fn elevation_outputs_never_replace_existing_files() {
        let path =
            std::env::temp_dir().join(format!("tr3d-new-elevation-{}.dxf", std::process::id()));
        let file = path.to_string_lossy().into_owned();
        check_elevation_outputs(vec![file.clone()]).unwrap();
        write_new_elevation_file(file.clone(), b"original".to_vec()).unwrap();
        assert!(check_elevation_outputs(vec![file.clone()]).is_err());
        assert!(write_new_elevation_file(file, b"replacement".to_vec()).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn glb_header_bounds_apply_node_translation() {
        let path = std::env::temp_dir().join(format!("tr3d-bounds-{}.glb", std::process::id()));
        let json = serde_json::json!({
            "accessors": [{"min": [0.0,1.0,2.0], "max": [3.0,4.0,5.0], "count": 8}],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "nodes": [{"mesh": 0, "translation": [10.0,20.0,30.0]}]
        })
        .to_string();
        let padding = (4 - json.len() % 4) % 4;
        let json_len = (json.len() + padding) as u32;
        let total = 20 + json_len;
        let mut bytes = Vec::with_capacity(total as usize);
        bytes.extend_from_slice(b"glTF");
        bytes.extend_from_slice(&2u32.to_le_bytes());
        bytes.extend_from_slice(&total.to_le_bytes());
        bytes.extend_from_slice(&json_len.to_le_bytes());
        bytes.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
        bytes.extend_from_slice(json.as_bytes());
        bytes.resize(total as usize, b' ');
        fs::write(&path, bytes).unwrap();
        let bounds = glb_bounds(&path).unwrap();
        fs::remove_file(path).unwrap();
        assert_eq!(bounds, [10.0, 21.0, 32.0, 13.0, 24.0, 35.0]);
    }

    #[test]
    fn glb_header_bounds_cover_instanced_mesh_translations() {
        let path = std::env::temp_dir().join(format!("tr3d-instances-{}.glb", std::process::id()));
        let json = serde_json::json!({
            "accessors": [
                {"min": [-1.0,-1.0,-1.0], "max": [1.0,1.0,1.0], "count": 8},
                {"min": [10.0,0.0,0.0], "max": [20.0,5.0,0.0], "count": 2}
            ],
            "meshes": [{"primitives": [{"attributes": {"POSITION": 0}}]}],
            "nodes": [{"mesh": 0, "extensions": {"EXT_mesh_gpu_instancing": {"attributes": {"TRANSLATION": 1}}}}],
            "scenes": [{"nodes": [0]}], "scene": 0
        }).to_string();
        let padding = (4 - json.len() % 4) % 4;
        let json_len = (json.len() + padding) as u32;
        let total = 20 + json_len;
        let mut bytes = Vec::with_capacity(total as usize);
        bytes.extend_from_slice(b"glTF");
        bytes.extend_from_slice(&2u32.to_le_bytes());
        bytes.extend_from_slice(&total.to_le_bytes());
        bytes.extend_from_slice(&json_len.to_le_bytes());
        bytes.extend_from_slice(&0x4E4F534Au32.to_le_bytes());
        bytes.extend_from_slice(json.as_bytes());
        bytes.resize(total as usize, b' ');
        fs::write(&path, bytes).unwrap();
        let bounds = glb_bounds(&path).unwrap();
        fs::remove_file(path).unwrap();
        assert!(bounds[0] <= 10.0 && bounds[3] >= 20.0);
        assert!(bounds[1] < 0.0 && bounds[4] > 5.0);
        assert!(bounds[2] < 0.0 && bounds[5] > 0.0);
    }

    #[test]
    fn sidecar_bounds_skip_large_unneeded_fields_and_prefer_core_box() {
        let path = std::env::temp_dir().join(format!("tr3d-sidecar-{}.json", std::process::id()));
        fs::write(&path, r#"{"placements":[{"nested":[1,2,3]}],"fullBox":[0,0,0,9,9,9],"coreBox":[1,2,3,4,5,6]}"#).unwrap();
        let bounds = sidecar_bounds(&path).unwrap();
        fs::remove_file(path).unwrap();
        assert_eq!(bounds, [1.0, 2.0, 3.0, 4.0, 5.0, 6.0]);
    }

    #[test]
    fn html_injection_adds_api_to_the_main_module_only() {
        let html = r#"<script type="module">tauriListen = window.__TAURI_INTERNALS__.listen;
    if (filePath.toLowerCase().endsWith('.skp')) {
      showToast('Use Convert\u2026 to turn a .skp into a .glb first');
      return;
    }
    loadFileFromPath(filePath);
</script><script type="module" src="./tr3d-reader.js"></script>"#;
        let mut response = http::Response::new(std::borrow::Cow::Borrowed(html.as_bytes()));
        response
            .headers_mut()
            .insert(http::header::CONTENT_LENGTH, "1".parse().unwrap());
        install_tr3d_api(&mut response);
        let out = String::from_utf8(response.body().to_vec()).unwrap();
        assert!(out.contains("import { installTr3dApi } from './tr3d-api.js'"));
        assert!(out.contains("tauriListen = window.__TAURI__?.event?.listen"));
        assert!(out.contains("window.tr3d.open(filePath)"));
        assert!(out.contains("src=\"./tr3d-reader.js\""));
        assert!(response
            .headers()
            .get(http::header::CONTENT_LENGTH)
            .is_none());
    }

    #[test]
    fn real_viewer_injection_is_available_for_browser_checks() {
        let html = include_str!("../../../viewer/index.html");
        let mut response = http::Response::new(std::borrow::Cow::Borrowed(html.as_bytes()));
        install_tr3d_api(&mut response);
        let out = std::str::from_utf8(response.body()).unwrap();
        assert!(out.contains("tauriInvoke = captureNativeLogs("));
        assert!(!out.contains("tauriListen = window.__TAURI_INTERNALS__.listen"));
        assert_eq!(out.matches("window.tr3d.open(filePath)").count(), 2);
        if let Some(path) = std::env::var_os("TR3D_TEST_HTML") {
            fs::write(path, response.body()).unwrap();
        }
    }

    #[test]
    fn custom_conversion_outputs_preserve_existing_files() {
        let file = std::env::temp_dir().join(format!("tr3d-output-{}.GLB", std::process::id()));
        assert!(validate_new_glb_output(&file.with_extension("skp")).is_err());
        assert!(validate_new_glb_output(&file).is_ok());
        fs::write(&file, "existing model").unwrap();
        assert!(validate_new_glb_output(&file).is_err());
        assert_eq!(fs::read_to_string(&file).unwrap(), "existing model");
        fs::remove_file(file).unwrap();
    }

    #[test]
    fn relative_exports_and_explicit_build_dxf_paths_are_preserved() {
        let file = format!("tr3d-relative-output-{}.tmp", std::process::id());
        write_text_file(file.clone(), "first".into()).unwrap();
        append_text_file(file.clone(), " second".into()).unwrap();
        assert_eq!(read_text_file(file.clone()).unwrap(), "first second");
        write_binary_file(file.clone(), vec![1, 2, 3]).unwrap();
        assert_eq!(fs::read(&file).unwrap(), [1, 2, 3]);
        fs::remove_file(file).unwrap();
        assert_eq!(
            legacy_log_path(r"C:\build\section.dxf"),
            PathBuf::from(r"C:\build\section.dxf")
        );
    }
}
