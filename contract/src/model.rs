//! The one model this court can judge: a 3x brightness upscaler with four
//! convolution layers, converted to whole numbers. See tools/make_fixtures.py.

/// SHA-256 of fixtures/model.bin.
pub const MODEL_HASH: [u8; 32] = [
    0xee, 0x93, 0x29, 0x01, 0x76, 0xac, 0x51, 0xf0, 0xe8, 0x24, 0x69, 0x91, 0xcf, 0x78, 0x0d, 0x2d,
    0x34, 0xc7, 0x17, 0x85, 0x24, 0x79, 0xe2, 0xc9, 0x14, 0xf0, 0xe7, 0xfe, 0x97, 0x37, 0x82, 0x92,
];
pub const MODEL_BYTES: usize = 119_652;

/// Input side, output side, and how far one output pixel looks into the input.
pub const IN: usize = 224;
pub const OUT: usize = 672;
pub const REACH: usize = 5;
/// Side of the square input patch that decides one output pixel.
pub const PATCH: usize = 2 * REACH + 1;

/// Room for the largest hidden layer patch: 7 x 7 positions x 64 channels.
const CELLS: usize = 3136;

/// (radius of the layer's output patch, kernel, channels in, channels out, shift)
const LAYERS: [(usize, usize, usize, usize, u32); 4] = [
    (3, 5, 1, 64, 11),
    (2, 3, 64, 64, 14),
    (1, 3, 64, 32, 14),
    (0, 3, 32, 9, 17),
];

/// Recomputes output pixel (x, y) from the 11 x 11 input patch around it.
/// Patch cells outside the image must be zero.
pub fn pixel(model: &[u8; MODEL_BYTES], x: usize, y: usize, patch: &[u8; PATCH * PATCH]) -> u32 {
    let (cx, cy) = (x / 3, y / 3);
    let mut a = [0i32; CELLS];
    let mut b = [0i32; CELLS];
    for (cell, &value) in a.iter_mut().zip(patch) {
        *cell = i32::from(value);
    }

    let mut base = 0;
    for &(radius, k, cin, cout, shift) in &LAYERS {
        let size = 2 * radius + 1;
        let stride = size + k - 1;
        let terms = cin * k * k;
        let weights = base + 4 * cout;
        let last = radius == 0;
        // The last layer holds the 3 x 3 sub-pixels as 9 channels. Only one is needed.
        let (from, to) = if last {
            let c = y % 3 * 3 + x % 3;
            (c, c + 1)
        } else {
            (0, cout)
        };
        for v in 0..size {
            for u in 0..size {
                let cell = (v * size + u) * cout;
                // Hidden values outside the image are padding, so they stay zero.
                if !(radius..IN + radius).contains(&(cx + u))
                    || !(radius..IN + radius).contains(&(cy + v))
                {
                    b[cell..cell + cout].fill(0);
                    continue;
                }
                for c in from..to {
                    let mut sum = i64::from(read_i32(model, base + 4 * c));
                    let mut w = weights + 2 * c * terms;
                    for j in 0..k {
                        let row = ((v + j) * stride + u) * cin;
                        let bytes = &model[w..w + 2 * k * cin];
                        for (value, weight) in
                            a[row..row + k * cin].iter().zip(bytes.chunks_exact(2))
                        {
                            let weight = i32::from(i16::from_le_bytes([weight[0], weight[1]]));
                            // At most 16,383 x 32,768, which fits 32 bits. The sum fits 64.
                            sum = sum.wrapping_add(i64::from(value.wrapping_mul(weight)));
                        }
                        w += 2 * k * cin;
                    }
                    b[cell + c] = ((sum + (1i64 << (shift - 1))) >> shift).clamp(0, 16_383) as i32;
                }
            }
        }
        if last {
            return b[from].min(255) as u32;
        }
        core::mem::swap(&mut a, &mut b);
        base = weights + 2 * terms * cout;
    }
    unreachable!()
}

fn read_i32(model: &[u8; MODEL_BYTES], at: usize) -> i32 {
    i32::from_le_bytes([model[at], model[at + 1], model[at + 2], model[at + 3]])
}
