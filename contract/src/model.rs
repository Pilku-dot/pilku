//! The one model this court can judge: a 3x brightness enlarger trained for this
//! project, with whole numbers only. See tools/train_model.py.
//!
//! Seven 3 x 3 layers, plus a direct 5 x 5 path from the photo to the result.
//! Hidden values are 0 to 255 and hidden weights are 8 bits.

/// SHA-256 of fixtures/model.bin.
pub const MODEL_HASH: [u8; 32] = [
    0x22, 0xb2, 0x2d, 0x33, 0x5b, 0x9f, 0x57, 0x73, 0x43, 0x07, 0x9e, 0x21, 0x18, 0xa8, 0xd9, 0x7f,
    0x03, 0x68, 0x0f, 0xb1, 0xbb, 0x7d, 0x53, 0x9d, 0xba, 0x5c, 0x56, 0x4e, 0xf7, 0xbe, 0xc2, 0x46,
];

/// Input side, output side, and how far one output pixel looks into the input.
pub const IN: usize = 224;
pub const OUT: usize = 672;
pub const REACH: usize = 7;
/// Side of the square input patch that decides one output pixel.
pub const PATCH: usize = 2 * REACH + 1;

/// Hidden values per position, and layers that read and write them.
const C: usize = 32;
const HIDDEN: usize = REACH - 2;

/// Each output of a layer has its own record: a 4-byte bias, then its weights.
const FIRST: usize = 4 + 2 * 9;
const MIDDLE: usize = 4 + 9 * C;
const DIRECT: usize = 4 + 2 * 25;
const LAST: usize = DIRECT + 2 * 9 * C;
pub const MODEL_BYTES: usize = C * FIRST + HIDDEN * C * MIDDLE + 9 * LAST;

/// Each layer divides its sums by a power of two. Hidden layers use the smaller one.
const SHIFT: u32 = 12;
const HIDDEN_SHIFT: u32 = 7;

/// The first layer leaves 13 x 13 positions. Later layers need less room.
const CELLS: usize = (PATCH - 2) * (PATCH - 2) * C;

/// Recomputes one of the 3 x 3 output pixels made from the center of the patch.
/// `sub` counts them left to right, then top to bottom.
pub fn pixel(model: &[u8; MODEL_BYTES], patch: &[u8; PATCH * PATCH], sub: usize) -> u32 {
    let mut values = [0u8; CELLS];
    let mut side = PATCH - 2;
    for c in 0..C {
        let record = &model[c * FIRST..];
        for v in 0..side {
            for u in 0..side {
                let mut sum = read_i32(record);
                for i in 0..9 {
                    let cell = (v + i / 3) * PATCH + u + i % 3;
                    sum += i32::from(patch[cell]) * read_i16(record, 4 + 2 * i);
                }
                values[(v * side + u) * C + c] = scale(sum, SHIFT);
            }
        }
    }

    let mut base = C * FIRST;
    let mut pairs = [0i64; CELLS];
    for _ in 0..HIDDEN {
        // Two neighbors share one 64-bit number, so one multiplication serves both.
        let cells = side * side * C;
        for i in 0..cells {
            let next = if i + C < cells { values[i + C] } else { 0 };
            pairs[i] = i64::from(values[i]) | i64::from(next) << 32;
        }
        let out = side - 2;
        for c in 0..C {
            let record = &model[base + c * MIDDLE..base + (c + 1) * MIDDLE];
            let bias = i64::from(read_i32(record));
            for v in 0..out {
                for u in (0..out).step_by(2) {
                    let mut sum = bias.wrapping_add(bias << 32);
                    for j in 0..3 {
                        let row = ((v + j) * side + u) * C;
                        let weights = &record[4 + 3 * j * C..][..3 * C];
                        sum = dot(sum, &pairs[row..row + 3 * C], weights);
                    }
                    // Each half is a separate signed sum. A negative low half borrows
                    // one from the high half, so take it out before reading that one.
                    let low = sum as i32;
                    let high = (sum.wrapping_sub(i64::from(low)) >> 32) as i32;
                    let cell = (v * out + u) * C + c;
                    values[cell] = scale(low, HIDDEN_SHIFT);
                    if u + 1 < out {
                        values[cell + C] = scale(high, HIDDEN_SHIFT);
                    }
                }
            }
        }
        side = out;
        base += C * MIDDLE;
    }

    let record = &model[base + sub * LAST..base + (sub + 1) * LAST];
    let mut sum = read_i32(record);
    for i in 0..25 {
        let cell = (REACH - 2 + i / 5) * PATCH + REACH - 2 + i % 5;
        sum += i32::from(patch[cell]) * read_i16(record, 4 + 2 * i);
    }
    for (i, &value) in values[..9 * C].iter().enumerate() {
        sum += i32::from(value) * read_i16(record, DIRECT + 2 * i);
    }
    u32::from(scale(sum, SHIFT))
}

/// Adds up both halves at once. With 288 weights of 8 bits and values up to 255,
/// neither sum can leave its 32 bits. Written out because every loop step costs a fee.
#[inline(always)]
fn dot(mut sum: i64, pairs: &[i64], weights: &[u8]) -> i64 {
    for (p, w) in pairs.chunks_exact(8).zip(weights.chunks_exact(8)) {
        let p: &[i64; 8] = p.try_into().unwrap();
        let w: &[u8; 8] = w.try_into().unwrap();
        macro_rules! add {
            ($($i:literal)*) => {
                $(sum = sum.wrapping_add(p[$i].wrapping_mul(i64::from(w[$i] as i8)));)*
            };
        }
        add!(0 1 2 3 4 5 6 7);
    }
    sum
}

/// Divides by a power of two, rounds, and keeps the result between 0 and 255.
fn scale(sum: i32, shift: u32) -> u8 {
    ((sum + (1 << (shift - 1))) >> shift).clamp(0, 255) as u8
}

fn read_i32(bytes: &[u8]) -> i32 {
    i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

fn read_i16(bytes: &[u8], at: usize) -> i32 {
    i32::from(i16::from_le_bytes([bytes[at], bytes[at + 1]]))
}
