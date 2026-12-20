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
const AREA: usize = SIDE * SIDE;
const CELLS: usize = AREA * 64;
#[no_mangle]
pub static mut INPUT: [u8; AREA] = [0; AREA];
#[no_mangle]
pub static mut OUTPUT: [u8; AREA * 9] = [0; AREA * 9];
#[no_mangle]
pub static mut MODEL: [u8; 119652] = [0; 119652];
static mut A: [i16; CELLS] = [0; CELLS];
static mut B: [i16; CELLS] = [0; CELLS];

// All hidden layers have 288 or 576 terms. Every group of 32 has at most
// 8 products per i32 lane. Even 8 * 16383 * 32768 fits. Widen before adding groups.
#[inline(always)]
fn dot(inputs: &[i16], weights: &[u8]) -> i64 {
    let mut total = i64x2_splat(0);
    for (x, w) in inputs.chunks_exact(32).zip(weights.chunks_exact(64)) {
        let mut part = i32x4_splat(0);
        for offset in [0, 8, 16, 24] {
            // SAFETY: both loads are 16 bytes, wholly inside these chunks.
            unsafe {
                let a = v128_load(x.as_ptr().add(offset).cast());
                let b = v128_load(w.as_ptr().add(2 * offset).cast());
                part = i32x4_add(part, i32x4_dot_i16x8(a, b));
            }
        }
        total = i64x2_add(total, i64x2_extend_low_i32x4(part));
        total = i64x2_add(total, i64x2_extend_high_i32x4(part));
    }
    i64x2_extract_lane::<0>(total) + i64x2_extract_lane::<1>(total)
}

#[no_mangle]
pub fn run() {
    // SAFETY: distinct buffers, no imports, threads or callbacks during run.
    let (input, model, output, mut a, mut b) = unsafe {
        (
            &*(&raw const INPUT),
            &*(&raw const MODEL),
            &mut *(&raw mut OUTPUT),
            &mut *(&raw mut A),
            &mut *(&raw mut B),
        )
    };
    for (dst, &v) in a.iter_mut().zip(input) {
        *dst = v as i16;
    }
    let mut base = 0;
    let mut patch = [0i16; 576];
    for (k, cin, cout, shift) in [
        (5, 1, 64, 11),
        (3, 64, 64, 14),
        (3, 64, 32, 14),
        (3, 32, 9, 17),
    ] {
        let n = k * k * cin;
        let weights = base + cout * 4;
        for y in 0..SIDE {
            for x in 0..SIDE {
                for j in 0..k {
                    let py = (y + j).wrapping_sub(k / 2);
                    let row = &mut patch[j * k * cin..(j + 1) * k * cin];
                    if py >= SIDE {
                        row.fill(0);
                        continue;
                    }
                    let left = x.saturating_sub(k / 2);
                    let right = (x + k / 2 + 1).min(SIDE);
                    let dst = (k / 2usize).saturating_sub(x) * cin;
                    if right - left != k {
                        row.fill(0);
                    }
                    row[dst..dst + (right - left) * cin]
                        .copy_from_slice(&a[(py * SIDE + left) * cin..(py * SIDE + right) * cin]);
                }
                for c in 0..cout {
                    let bias = base + 4 * c;
                    let at = weights + 2 * c * n;
                    let values = &model[at..at + 2 * n];
                    let mut s =
                        i32::from_le_bytes(model[bias..bias + 4].try_into().unwrap()) as i64;
                    if cin == 1 {
                        for i in 0..25 {
                            let w = i16::from_le_bytes([values[i * 2], values[i * 2 + 1]]);
                            s += i64::from(patch[i]) * i64::from(w);
                        }
                    } else {
                        s += dot(&patch[..n], values);
                    }
                    let value = ((s + (1 << (shift - 1))) >> shift).clamp(0, 16383);
                    if cout == 9 {
                        output[(3 * y + c / 3) * SIDE * 3 + 3 * x + c % 3] = value.min(255) as u8;
                    } else {
                        b[(y * SIDE + x) * cout + c] = value as i16;
                    }
                }
            }
        }
        core::mem::swap(&mut a, &mut b);
        base = weights + 2 * cout * n;
    }
}
