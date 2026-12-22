//! The whole AI, in whole numbers. A 128 x 128 color ad goes in, one alcohol score comes out.
//! See tools/training.

/// One stored item holds at most 64 KB, so model/model.bin arrives in parts.
pub const PART: usize = 60_000;
/// SHA-256 of each part.
pub const PART_HASHES: [[u8; 32]; 3] = [
    [
        0x9e, 0x7d, 0x4d, 0xe9, 0x3f, 0x70, 0xb6, 0x66, 0x42, 0x29, 0x0b, 0x5f, 0x64, 0x2a, 0x31,
        0x50, 0x04, 0x32, 0x2b, 0xf8, 0x70, 0xd2, 0xf6, 0xe9, 0x46, 0xbc, 0xb0, 0x63, 0x21, 0x3b,
        0xb8, 0xb0,
    ],
    [
        0x8e, 0x77, 0xb5, 0x24, 0x21, 0xf0, 0x87, 0xd5, 0x12, 0x30, 0x94, 0x53, 0xd9, 0x39, 0x20,
        0x18, 0x6d, 0xde, 0x33, 0xd9, 0xb0, 0xe5, 0x97, 0xad, 0x4a, 0x7c, 0x0c, 0x7d, 0x77, 0x39,
        0xe6, 0x31,
    ],
    [
        0x99, 0x26, 0x3d, 0x37, 0x09, 0x46, 0x6d, 0xdd, 0x8a, 0x5c, 0x7c, 0x55, 0x56, 0x12, 0x5b,
        0xca, 0xf4, 0x29, 0x1a, 0xcd, 0xa0, 0xd1, 0x6a, 0x22, 0xf9, 0x28, 0xc3, 0x2e, 0x74, 0x95,
        0xb6, 0xca,
    ],
];
/// Below LOW the ad goes up by itself. From HIGH on it is refused. Between them the owner
/// decides. Chosen on 1,044 ads kept out of training: 5% of those with alcohol scored below
/// LOW, and 5% of the others scored HIGH or more.
pub const LOW: i32 = -56_669;
pub const HIGH: i32 = 12_390;

pub const AD: usize = 128;
pub const AD_BYTES: usize = AD * AD * 3;
const SIDE: usize = 64;
/// After the first layer: (channels in, channels out, stride). Each step looks at the
/// 3 x 3 neighbors of every channel alone, then mixes the channels of each position.
/// Steps that keep their shape add their result to what came in.
pub const STEPS: [(usize, usize, usize); 9] = [
    (16, 32, 1),
    (32, 64, 2),
    (64, 64, 1),
    (64, 128, 2),
    (128, 128, 1),
    (128, 128, 1),
    (128, 128, 1),
    (128, 192, 2),
    (192, 192, 1),
];
const FIRST: usize = 16;
const LAST: usize = 192;
const fn size() -> usize {
    let (mut n, mut i) = (FIRST * (8 + 27) + 4 + LAST, 0);
    while i < STEPS.len() {
        n += STEPS[i].0 * (8 + 9) + STEPS[i].1 * (8 + STEPS[i].0);
        i += 1;
    }
    n
}
pub const MODEL_BYTES: usize = size();
const SHIFT: u32 = 24;
const ROOM: usize = 32 * 32 * 32;

pub fn score(model: &[u8; MODEL_BYTES], ad: &[u8; AD_BYTES]) -> i32 {
    // Four pixels become one, so the contract sees the same ad the page shows.
    let mut small = [0i32; (SIDE + 1) * (SIDE + 1) * 3];
    let wide = SIDE + 1;
    for y in 0..SIDE {
        for x in 0..SIDE {
            for c in 0..3 {
                let at = (2 * y * AD + 2 * x) * 3 + c;
                let sum = i32::from(ad[at])
                    + i32::from(ad[at + 3])
                    + i32::from(ad[at + AD * 3])
                    + i32::from(ad[at + AD * 3 + 3]);
                small[(y * wide + x) * 3 + c] = (sum + 2) >> 2;
            }
        }
    }
    let mut values = [0u8; ROOM];
    let mut at = 0;
    let mut side = SIDE / 2;
    for c in 0..FIRST {
        let r = &model[at..at + 35];
        let (bias, mult) = (int(r), int(&r[4..]));
        for y in 0..side {
            for x in 0..side {
                let mut sum = bias;
                for j in 0..3 {
                    let row: &[i32; 9] = small[((2 * y + j) * wide + 2 * x) * 3..][..9]
                        .try_into()
                        .unwrap();
                    let w: &[u8; 9] = r[8 + 9 * j..][..9].try_into().unwrap();
                    macro_rules! add { ($($i:literal)*) => { $(sum = sum.wrapping_add(row[$i].wrapping_mul(i32::from(w[$i] as i8)));)* }; }
                    add!(0 1 2 3 4 5 6 7 8);
                }
                values[(y * side + x) * FIRST + c] = scale(sum, mult, 0);
            }
        }
        at += 35;
    }

    let mut old = [0u8; ROOM];
    let mut pairs = [0i64; ROOM / 2];
    let mut plane = [0i64; (SIDE / 2 + 2) * (SIDE / 2 + 2)];
    for (n, m, stride) in STEPS {
        let keep = n == m && stride == 1;
        if keep {
            old[..side * side * n].copy_from_slice(&values[..side * side * n]);
        }
        // 1. The neighbors of each channel alone.
        let out = side / stride;
        let wide = side + 2;
        for c in 0..n {
            let r: &[u8; 17] = model[at..at + 17].try_into().unwrap();
            let (bias, mult) = (i64::from(int(r)), int(&r[4..]));
            let start = bias.wrapping_add(bias << 32);
            let w: [i64; 9] = core::array::from_fn(|i| i64::from(r[8 + i] as i8));
            // One channel with an empty border. Each number holds two positions, `stride` apart.
            for (y, row) in values[..side * side * n].chunks_exact(side * n).enumerate() {
                let line = &mut plane[(y + 1) * wide..][..wide];
                line[side + 1] = 0;
                let (mut one, mut two) = (0, 0);
                for (x, cell) in row.chunks_exact(n).enumerate().rev() {
                    let v = i64::from(cell[c]);
                    line[x + 1] = v | (if stride == 1 { one } else { two }) << 32;
                    (two, one) = (one, v);
                }
                line[0] = (if stride == 1 { one } else { two }) << 32;
            }
            plane[(side + 1) * wide..][..wide].fill(0);
            // Strided steps start on the pixel itself, others one before it.
            let from = if stride == 2 { wide + 1 } else { 0 };
            for y in 0..out {
                for x in 0..out / 2 {
                    let mut sum = start;
                    let corner = from + (y * wide + 2 * x) * stride;
                    for j in 0..3 {
                        let p: &[i64; 3] = plane[corner + j * wide..][..3].try_into().unwrap();
                        sum = sum
                            .wrapping_add(p[0].wrapping_mul(w[3 * j]))
                            .wrapping_add(p[1].wrapping_mul(w[3 * j + 1]))
                            .wrapping_add(p[2].wrapping_mul(w[3 * j + 2]));
                    }
                    let low = sum as i32;
                    let high = (sum.wrapping_sub(i64::from(low)) >> 32) as i32;
                    // Mixing the channels works on two positions at once too.
                    pairs[(y * (out / 2) + x) * n + c] =
                        i64::from(scale(low, mult, 0)) | i64::from(scale(high, mult, 0)) << 32;
                }
            }
            at += 17;
        }
        // 2. The channels of each position.
        let size = 8 + n;
        for c in 0..m {
            let r = &model[at..at + size];
            let (bias, mult) = (i64::from(int(r)), int(&r[4..]));
            let start = bias.wrapping_add(bias << 32);
            for (i, p) in pairs[..out * out / 2 * n].chunks_exact(n).enumerate() {
                let sum = dot(start, p, &r[8..]);
                let low = sum as i32;
                let high = (sum.wrapping_sub(i64::from(low)) >> 32) as i32;
                let (a, b) = (2 * i * m + c, (2 * i + 1) * m + c);
                let (x, y) = if keep {
                    (i64::from(old[a]), i64::from(old[b]))
                } else {
                    (0, 0)
                };
                values[a] = scale(low, mult, x);
                values[b] = scale(high, mult, y);
            }
            at += size;
        }
        side = out;
    }

    let mut sum = i64::from(int(&model[at..]));
    for (c, &w) in model[at + 4..].iter().enumerate() {
        let mut seen = 0;
        for i in 0..side * side {
            seen += i64::from(values[i * LAST + c]);
        }
        sum += seen * i64::from(w as i8);
    }
    sum as i32
}

#[inline(always)]
fn dot(mut sum: i64, pairs: &[i64], weights: &[u8]) -> i64 {
    for (p, w) in pairs.chunks_exact(16).zip(weights.chunks_exact(16)) {
        let p: &[i64; 16] = p.try_into().unwrap();
        let w: &[u8; 16] = w.try_into().unwrap();
        macro_rules! add { ($($i:literal)*) => { $(sum = sum.wrapping_add(p[$i].wrapping_mul(i64::from(w[$i] as i8)));)* }; }
        add!(0 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15);
    }
    sum
}
#[inline(always)]
fn scale(sum: i32, mult: i32, add: i64) -> u8 {
    (add + ((i64::from(sum) * i64::from(mult) + (1 << (SHIFT - 1))) >> SHIFT)).clamp(0, 255) as u8
}
fn int(b: &[u8]) -> i32 {
    i32::from_le_bytes([b[0], b[1], b[2], b[3]])
}
