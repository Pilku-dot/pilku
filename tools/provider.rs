// Full-image inference for the browser worker. See tools/build-provider.sh.
// The single-threaded module owns its buffers. JS copies in the model and one
// original before calling run, then copies out the enlarged brightness plane.
#![no_std]
use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

const SIDE: usize = 224;
const REACH: usize = 7;
const C: usize = 32;
const FIRST: usize = 4 + 2 * 9;
const MIDDLE: usize = 4 + 9 * C;
const DIRECT: usize = 4 + 2 * 25;
const LAST: usize = DIRECT + 2 * 9 * C;
const BYTES: usize = C * FIRST + (REACH - 2) * C * MIDDLE + 9 * LAST;
/// The photo with its edge pixels repeated all around, so every layer can shrink by one.
const WIDE: usize = SIDE + 2 * REACH;
const CELLS: usize = (WIDE - 2) * (WIDE - 2) * C;

#[no_mangle]
pub static mut INPUT: [u8; SIDE * SIDE] = [0; SIDE * SIDE];
#[no_mangle]
pub static mut OUTPUT: [u8; SIDE * SIDE * 9] = [0; SIDE * SIDE * 9];
#[no_mangle]
pub static mut MODEL: [u8; BYTES] = [0; BYTES];
static mut PHOTO: [i16; WIDE * WIDE] = [0; WIDE * WIDE];
static mut A: [i16; CELLS] = [0; CELLS];
static mut B: [i16; CELLS] = [0; CELLS];

fn read_i32(bytes: &[u8]) -> i32 {
    i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}

fn read_i16s<const N: usize>(bytes: &[u8]) -> [i16; N] {
    core::array::from_fn(|i| i16::from_le_bytes([bytes[2 * i], bytes[2 * i + 1]]))
}

fn scale(sum: i32, shift: u32) -> i16 {
    ((sum + (1 << (shift - 1))) >> shift).clamp(0, 255) as i16
}

/// Adds one row of a 3 x 3 window. The model's sums fit 32 bits.
#[inline(always)]
fn dot(total: v128, values: &[i16], weights: &[i16]) -> v128 {
    let mut total = total;
    for (x, w) in values.chunks_exact(8).zip(weights.chunks_exact(8)) {
        // SAFETY: both loads are 16 bytes, wholly inside these chunks.
        let (x, w) = unsafe { (v128_load(x.as_ptr().cast()), v128_load(w.as_ptr().cast())) };
        total = i32x4_add(total, i32x4_dot_i16x8(x, w));
    }
    total
}

/// The weighted sum of the 3 x 3 window whose top-left position is (x, y).
#[inline(always)]
fn window(values: &[i16], side: usize, x: usize, y: usize, weights: &[i16; 9 * C]) -> i32 {
    let mut total = i32x4_splat(0);
    for j in 0..3 {
        let row = ((y + j) * side + x) * C;
        total = dot(total, &values[row..row + 3 * C], &weights[3 * j * C..3 * (j + 1) * C]);
    }
    i32x4_extract_lane::<0>(total)
        + i32x4_extract_lane::<1>(total)
        + i32x4_extract_lane::<2>(total)
        + i32x4_extract_lane::<3>(total)
}

#[no_mangle]
pub fn run() {
    // SAFETY: distinct buffers, no imports, threads or callbacks during run.
    let (input, model, output, photo, mut a, mut b) = unsafe {
        (
            &*(&raw const INPUT),
            &*(&raw const MODEL),
            &mut *(&raw mut OUTPUT),
            &mut *(&raw mut PHOTO),
            &mut *(&raw mut A),
            &mut *(&raw mut B),
        )
    };
    let inside = |i: usize| i.saturating_sub(REACH).min(SIDE - 1);
    for y in 0..WIDE {
        for x in 0..WIDE {
            photo[y * WIDE + x] = i16::from(input[inside(y) * SIDE + inside(x)]);
        }
    }

    let mut side = WIDE - 2;
    for (c, record) in model[..C * FIRST].chunks_exact(FIRST).enumerate() {
        let (bias, weights) = (read_i32(record), read_i16s::<9>(&record[4..]));
        for y in 0..side {
            for x in 0..side {
                let mut sum = bias;
                for (i, &w) in weights.iter().enumerate() {
                    sum += i32::from(photo[(y + i / 3) * WIDE + x + i % 3]) * i32::from(w);
                }
                a[(y * side + x) * C + c] = scale(sum, 12);
            }
        }
    }

    let mut base = C * FIRST;
    for _ in 0..REACH - 2 {
        let out = side - 2;
        for (c, record) in model[base..base + C * MIDDLE].chunks_exact(MIDDLE).enumerate() {
            let bias = read_i32(record);
            let weights: [i16; 9 * C] = core::array::from_fn(|i| i16::from(record[4 + i] as i8));
            for y in 0..out {
                for x in 0..out {
                    b[(y * out + x) * C + c] = scale(bias + window(a, side, x, y, &weights), 7);
                }
            }
        }
        core::mem::swap(&mut a, &mut b);
        side = out;
        base += C * MIDDLE;
    }

    for (c, record) in model[base..].chunks_exact(LAST).enumerate() {
        let bias = read_i32(record);
        let direct = read_i16s::<25>(&record[4..]);
        let weights = read_i16s::<{ 9 * C }>(&record[DIRECT..]);
        for y in 0..SIDE {
            for x in 0..SIDE {
                let mut sum = bias + window(a, side, x, y, &weights);
                for (i, &w) in direct.iter().enumerate() {
                    let cell = (y + REACH - 2 + i / 5) * WIDE + x + REACH - 2 + i % 5;
                    sum += i32::from(photo[cell]) * i32::from(w);
                }
                output[(3 * y + c / 3) * SIDE * 3 + 3 * x + c % 3] = scale(sum, 12) as u8;
            }
        }
    }
}
