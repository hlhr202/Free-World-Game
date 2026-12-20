//! Deterministic, dependency-free cloud noise asset generator.
//!
//! Compile and run from the workspace root:
//! `rustc -O tools/generate_cloud_noise.rs -o /tmp/generate_cloud_noise && /tmp/generate_cloud_noise`

use std::{
    env,
    fs,
    path::{Path, PathBuf},
};

const SEED: u32 = 0x6d2b_79f5;
const SHAPE_LOGICAL_SIZE: u32 = 128;
const DETAIL_LOGICAL_SIZE: u32 = 64;
const BLUE_NOISE_SIZE: u32 = 128;

#[derive(Clone)]
struct RgbaImage {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

impl RgbaImage {
    fn new(width: u32, height: u32) -> Self {
        Self {
            width,
            height,
            pixels: vec![0; width as usize * height as usize * 4],
        }
    }

    fn set(&mut self, x: u32, y: u32, rgba: [u8; 4]) {
        let index = (y as usize * self.width as usize + x as usize) * 4;
        self.pixels[index..index + 4].copy_from_slice(&rgba);
    }
}

fn main() {
    let output = env::args_os()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("assets/textures/clouds"));
    fs::create_dir_all(&output).expect("cloud texture output directory must be creatable");

    write_png(
        &output.join("shape_noise_atlas_128_rgba8.png"),
        &build_volume_atlas(SHAPE_LOGICAL_SIZE, 16, 8, shape_voxel),
    );
    write_png(
        &output.join("detail_noise_atlas_64_rgba8.png"),
        &build_volume_atlas(DETAIL_LOGICAL_SIZE, 8, 8, detail_voxel),
    );
    write_png(
        &output.join("weather_base_512_rgba8.png"),
        &build_2d(512, weather_pixel),
    );
    write_png(
        &output.join("curl_noise_128_rg8.png"),
        &build_2d(128, curl_pixel),
    );
    write_png(
        &output.join("blue_noise_128_r8.png"),
        &build_blue_noise(BLUE_NOISE_SIZE),
    );
}

fn build_volume_atlas(
    logical_size: u32,
    columns: u32,
    rows: u32,
    sample: fn(f32, f32, f32) -> [u8; 4],
) -> RgbaImage {
    assert_eq!(columns * rows, logical_size);
    let tile_span = logical_size + 2;
    let mut image = RgbaImage::new(columns * tile_span, rows * tile_span);
    for z in 0..logical_size {
        let tile_x = z % columns;
        let tile_y = z / columns;
        for atlas_y in 0..tile_span {
            let y = (atlas_y + logical_size - 1) % logical_size;
            for atlas_x in 0..tile_span {
                let x = (atlas_x + logical_size - 1) % logical_size;
                image.set(
                    tile_x * tile_span + atlas_x,
                    tile_y * tile_span + atlas_y,
                    sample(
                        x as f32 / logical_size as f32,
                        y as f32 / logical_size as f32,
                        z as f32 / logical_size as f32,
                    ),
                );
            }
        }
    }
    image
}

fn build_2d(size: u32, sample: fn(f32, f32) -> [u8; 4]) -> RgbaImage {
    let mut image = RgbaImage::new(size, size);
    for y in 0..size {
        for x in 0..size {
            image.set(x, y, sample(x as f32 / size as f32, y as f32 / size as f32));
        }
    }
    image
}

fn shape_voxel(x: f32, y: f32, z: f32) -> [u8; 4] {
    let broad = fbm3(x, y, z, &[3, 6, 12], SEED ^ 0x10);
    let cells = worley3(x, y, z, 5, SEED ^ 0x20);
    let base = smoothstep(0.22, 0.78, broad * 0.72 + cells * 0.28);
    [
        encode(base),
        encode(fbm3(x, y, z, &[4, 8], SEED ^ 0x31)),
        encode(fbm3(x, y, z, &[8, 16], SEED ^ 0x32)),
        encode(worley3(x, y, z, 12, SEED ^ 0x33)),
    ]
}

fn detail_voxel(x: f32, y: f32, z: f32) -> [u8; 4] {
    [
        encode(fbm3(x, y, z, &[4, 8, 16], SEED ^ 0x40)),
        encode(worley3(x, y, z, 6, SEED ^ 0x41)),
        encode(worley3(x, y, z, 10, SEED ^ 0x42)),
        encode(fbm3(x, y, z, &[8, 16], SEED ^ 0x43)),
    ]
}

fn weather_pixel(x: f32, y: f32) -> [u8; 4] {
    let coverage = smoothstep(0.18, 0.82, fbm2(x, y, &[2, 4, 8], SEED ^ 0x50));
    let cloud_type = smoothstep(0.15, 0.85, fbm2(x, y, &[2, 5], SEED ^ 0x51));
    let variation = fbm2(x, y, &[4, 8], SEED ^ 0x52);
    [encode(coverage), encode(cloud_type), encode(variation), 255]
}

fn curl_pixel(x: f32, y: f32) -> [u8; 4] {
    let epsilon = 1.0 / 128.0;
    let dx = fbm2(wrap01(x + epsilon), y, &[3, 6, 12], SEED ^ 0x60)
        - fbm2(wrap01(x - epsilon), y, &[3, 6, 12], SEED ^ 0x60);
    let dy = fbm2(x, wrap01(y + epsilon), &[3, 6, 12], SEED ^ 0x60)
        - fbm2(x, wrap01(y - epsilon), &[3, 6, 12], SEED ^ 0x60);
    let length = (dx * dx + dy * dy).sqrt().max(1e-5);
    let curl_x = (dy / length * 0.5 + 0.5).clamp(0.0, 1.0);
    let curl_y = (-dx / length * 0.5 + 0.5).clamp(0.0, 1.0);
    [encode(curl_x), encode(curl_y), 128, 255]
}

/// Builds a deterministic ranked blue-noise texture. A toroidal zero-sum
/// high-pass kernel removes the low spatial frequencies from a fixed white
/// field, then a stable rank transform produces an exactly uniform R8
/// histogram. This keeps generation dependency-free and byte reproducible.
fn build_blue_noise(size: u32) -> RgbaImage {
    let pixel_count = (size * size) as usize;
    let white = (0..pixel_count)
        .map(|index| {
            hash_u32(index as u32 ^ SEED ^ 0x70) as f32 / u32::MAX as f32
        })
        .collect::<Vec<_>>();
    let at = |x: i32, y: i32| {
        let wrapped_x = x.rem_euclid(size as i32) as u32;
        let wrapped_y = y.rem_euclid(size as i32) as u32;
        white[(wrapped_y * size + wrapped_x) as usize]
    };
    let mut scores = Vec::with_capacity(pixel_count);
    for y in 0..size as i32 {
        for x in 0..size as i32 {
            let cardinal = at(x - 1, y) + at(x + 1, y) + at(x, y - 1) + at(x, y + 1);
            let diagonal = at(x - 1, y - 1)
                + at(x + 1, y - 1)
                + at(x - 1, y + 1)
                + at(x + 1, y + 1);
            let outer = at(x - 2, y) + at(x + 2, y) + at(x, y - 2) + at(x, y + 2);
            let score = at(x, y) * 8.0 - cardinal - diagonal * 0.5 - outer * 0.5;
            scores.push((score, (y as u32 * size + x as u32) as usize));
        }
    }
    scores.sort_by(|(left_score, left_index), (right_score, right_index)| {
        left_score
            .total_cmp(right_score)
            .then_with(|| left_index.cmp(right_index))
    });

    let mut ranks = vec![0_u8; pixel_count];
    for (rank, (_, index)) in scores.into_iter().enumerate() {
        ranks[index] = ((rank * 256) / pixel_count) as u8;
    }
    let mut image = RgbaImage::new(size, size);
    for y in 0..size {
        for x in 0..size {
            let rank = ranks[(y * size + x) as usize];
            image.set(x, y, [rank, rank, rank, 255]);
        }
    }
    image
}

fn fbm3(x: f32, y: f32, z: f32, periods: &[i32], seed: u32) -> f32 {
    let mut sum = 0.0;
    let mut weight = 1.0;
    let mut total = 0.0;
    for (octave, period) in periods.iter().copied().enumerate() {
        sum += periodic_value3(x, y, z, period, seed ^ octave as u32 * 0x9e37_79b9) * weight;
        total += weight;
        weight *= 0.5;
    }
    sum / total
}

fn fbm2(x: f32, y: f32, periods: &[i32], seed: u32) -> f32 {
    let mut sum = 0.0;
    let mut weight = 1.0;
    let mut total = 0.0;
    for (octave, period) in periods.iter().copied().enumerate() {
        sum += periodic_value2(x, y, period, seed ^ octave as u32 * 0x9e37_79b9) * weight;
        total += weight;
        weight *= 0.5;
    }
    sum / total
}

fn periodic_value3(x: f32, y: f32, z: f32, period: i32, seed: u32) -> f32 {
    let px = x * period as f32;
    let py = y * period as f32;
    let pz = z * period as f32;
    let x0 = px.floor() as i32;
    let y0 = py.floor() as i32;
    let z0 = pz.floor() as i32;
    let tx = fade(px.fract());
    let ty = fade(py.fract());
    let tz = fade(pz.fract());
    let mut corners = [[[0.0; 2]; 2]; 2];
    for dz in 0..2 {
        for dy in 0..2 {
            for dx in 0..2 {
                corners[dz][dy][dx] = hash_unit3(
                    wrap_i32(x0 + dx as i32, period),
                    wrap_i32(y0 + dy as i32, period),
                    wrap_i32(z0 + dz as i32, period),
                    seed,
                );
            }
        }
    }
    let z0_value = lerp(
        lerp(corners[0][0][0], corners[0][0][1], tx),
        lerp(corners[0][1][0], corners[0][1][1], tx),
        ty,
    );
    let z1_value = lerp(
        lerp(corners[1][0][0], corners[1][0][1], tx),
        lerp(corners[1][1][0], corners[1][1][1], tx),
        ty,
    );
    lerp(z0_value, z1_value, tz)
}

fn periodic_value2(x: f32, y: f32, period: i32, seed: u32) -> f32 {
    let px = x * period as f32;
    let py = y * period as f32;
    let x0 = px.floor() as i32;
    let y0 = py.floor() as i32;
    let tx = fade(px.fract());
    let ty = fade(py.fract());
    let a = hash_unit3(wrap_i32(x0, period), wrap_i32(y0, period), 0, seed);
    let b = hash_unit3(wrap_i32(x0 + 1, period), wrap_i32(y0, period), 0, seed);
    let c = hash_unit3(wrap_i32(x0, period), wrap_i32(y0 + 1, period), 0, seed);
    let d = hash_unit3(wrap_i32(x0 + 1, period), wrap_i32(y0 + 1, period), 0, seed);
    lerp(lerp(a, b, tx), lerp(c, d, tx), ty)
}

fn worley3(x: f32, y: f32, z: f32, period: i32, seed: u32) -> f32 {
    let px = x * period as f32;
    let py = y * period as f32;
    let pz = z * period as f32;
    let cell_x = px.floor() as i32;
    let cell_y = py.floor() as i32;
    let cell_z = pz.floor() as i32;
    let mut nearest = f32::MAX;
    for dz in -1..=1 {
        for dy in -1..=1 {
            for dx in -1..=1 {
                let wrapped_x = wrap_i32(cell_x + dx, period);
                let wrapped_y = wrap_i32(cell_y + dy, period);
                let wrapped_z = wrap_i32(cell_z + dz, period);
                let feature_x = cell_x as f32
                    + dx as f32
                    + hash_unit3(wrapped_x, wrapped_y, wrapped_z, seed ^ 0x01);
                let feature_y = cell_y as f32
                    + dy as f32
                    + hash_unit3(wrapped_x, wrapped_y, wrapped_z, seed ^ 0x02);
                let feature_z = cell_z as f32
                    + dz as f32
                    + hash_unit3(wrapped_x, wrapped_y, wrapped_z, seed ^ 0x03);
                let distance = ((px - feature_x).powi(2)
                    + (py - feature_y).powi(2)
                    + (pz - feature_z).powi(2))
                .sqrt();
                nearest = nearest.min(distance);
            }
        }
    }
    (1.0 - nearest / 1.25).clamp(0.0, 1.0)
}

fn hash_unit3(x: i32, y: i32, z: i32, seed: u32) -> f32 {
    let value = hash_u32(
        seed ^ (x as u32).wrapping_mul(0x8da6_b343)
            ^ (y as u32).wrapping_mul(0xd816_3841)
            ^ (z as u32).wrapping_mul(0xcb1a_b31f),
    );
    value as f32 / u32::MAX as f32
}

fn hash_u32(mut value: u32) -> u32 {
    value ^= value >> 16;
    value = value.wrapping_mul(0x7feb_352d);
    value ^= value >> 15;
    value = value.wrapping_mul(0x846c_a68b);
    value ^ (value >> 16)
}

fn wrap_i32(value: i32, period: i32) -> i32 {
    value.rem_euclid(period)
}

fn wrap01(value: f32) -> f32 {
    value.rem_euclid(1.0)
}

fn fade(value: f32) -> f32 {
    value * value * (3.0 - 2.0 * value)
}

fn smoothstep(edge0: f32, edge1: f32, value: f32) -> f32 {
    let normalized = ((value - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    fade(normalized)
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

fn encode(value: f32) -> u8 {
    (value.clamp(0.0, 1.0) * 255.0).round() as u8
}

fn write_png(path: &Path, image: &RgbaImage) {
    let mut png = Vec::new();
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");

    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&image.width.to_be_bytes());
    ihdr.extend_from_slice(&image.height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    append_chunk(&mut png, b"IHDR", &ihdr);

    let row_bytes = image.width as usize * 4;
    let mut raw = Vec::with_capacity((row_bytes + 1) * image.height as usize);
    for row in image.pixels.chunks_exact(row_bytes) {
        raw.push(0);
        raw.extend_from_slice(row);
    }
    append_chunk(&mut png, b"IDAT", &zlib_store(&raw));
    append_chunk(&mut png, b"IEND", &[]);
    fs::write(path, png).expect("generated cloud PNG must be writable");
}

fn zlib_store(data: &[u8]) -> Vec<u8> {
    let mut output = vec![0x78, 0x01];
    let mut offset = 0;
    while offset < data.len() {
        let length = (data.len() - offset).min(u16::MAX as usize);
        let final_block = offset + length == data.len();
        output.push(if final_block { 1 } else { 0 });
        let length_u16 = length as u16;
        output.extend_from_slice(&length_u16.to_le_bytes());
        output.extend_from_slice(&(!length_u16).to_le_bytes());
        output.extend_from_slice(&data[offset..offset + length]);
        offset += length;
    }
    output.extend_from_slice(&adler32(data).to_be_bytes());
    output
}

fn append_chunk(output: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    output.extend_from_slice(&(data.len() as u32).to_be_bytes());
    output.extend_from_slice(kind);
    output.extend_from_slice(data);
    let mut crc_data = Vec::with_capacity(4 + data.len());
    crc_data.extend_from_slice(kind);
    crc_data.extend_from_slice(data);
    output.extend_from_slice(&crc32(&crc_data).to_be_bytes());
}

fn adler32(data: &[u8]) -> u32 {
    const MODULUS: u32 = 65_521;
    let mut a = 1u32;
    let mut b = 0u32;
    for byte in data {
        a = (a + *byte as u32) % MODULUS;
        b = (b + a) % MODULUS;
    }
    (b << 16) | a
}

fn crc32(data: &[u8]) -> u32 {
    let mut crc = 0xffff_ffffu32;
    for byte in data {
        crc ^= *byte as u32;
        for _ in 0..8 {
            crc = (crc >> 1) ^ (0xedb8_8320 & (0u32.wrapping_sub(crc & 1)));
        }
    }
    !crc
}
