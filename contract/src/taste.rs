//! What an owner taught. An AI describes a picture in 192 numbers. For each taste the
//! contract adds up the descriptions of the pictures that fit and of those that don't, and
//! compares a new picture with both averages. The order of the lessons doesn't matter.

use crate::{model::LAST, Answer};
use soroban_sdk::{contracttype, BytesN, Env, String};

/// With fewer lessons of either kind, the owner decides.
pub const ENOUGH: u32 = 5;
/// Keeps the sums small. Later lessons change nothing.
const MOST: u32 = 10_000;
/// The average of what fits is at 500 and the average of the rest at -500. Between -250 and
/// 250 the contract isn't sure.
const SURE: i32 = 250;

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Lesson {
    /// What `see` returned for the picture.
    pub seen: BytesN<{ LAST }>,
    pub fits: bool,
}

/// Pictures of one kind: how many, and the sum of their descriptions as 192 u32 numbers.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Side {
    pub count: u32,
    pub sum: BytesN<{ LAST * 4 }>,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Taste {
    pub name: String,
    /// The rule whose AI describes the pictures.
    pub rule: u32,
    pub fits: Side,
    pub other: Side,
}

impl Side {
    fn add(&mut self, env: &Env, seen: &BytesN<{ LAST }>) {
        if self.count == MOST {
            return;
        }
        let mut sum = self.sum.to_array();
        for (total, new) in sum.chunks_exact_mut(4).zip(seen.to_array()) {
            total.copy_from_slice(&(number(total) + u32::from(new)).to_le_bytes());
        }
        self.count += 1;
        self.sum = BytesN::from_array(env, &sum);
    }
}

impl Taste {
    pub fn new(env: &Env, name: String, rule: u32) -> Self {
        let none = Side {
            count: 0,
            sum: BytesN::from_array(env, &[0; LAST * 4]),
        };
        Taste {
            name,
            rule,
            fits: none.clone(),
            other: none,
        }
    }

    pub fn learn(&mut self, env: &Env, lesson: &Lesson) {
        let side = match lesson.fits {
            true => &mut self.fits,
            false => &mut self.other,
        };
        side.add(env, &lesson.seen);
    }

    /// Where a picture is between the two averages.
    pub fn judge(&self, seen: &[u8; LAST]) -> (Answer, i32) {
        if self.fits.count < ENOUGH || self.other.count < ENOUGH {
            return (Answer::NotSure, 0);
        }
        let (a, b) = (i64::from(self.fits.count), i64::from(self.other.count));
        let (fits, other) = (self.fits.sum.to_array(), self.other.sum.to_array());
        // Everything is multiplied by both counts, so nothing is lost in a division.
        let (mut place, mut length) = (0i128, 0i128);
        let sums = fits.chunks_exact(4).zip(other.chunks_exact(4));
        for ((f, o), &x) in sums.zip(seen) {
            let (f, o) = (i64::from(number(f)) * b, i64::from(number(o)) * a);
            let from_middle = 2 * a * b * i64::from(x) - f - o;
            place += i128::from(from_middle) * i128::from(f - o);
            length += i128::from(f - o) * i128::from(f - o);
        }
        let score = (place * 1000 / (2 * length).max(1)).clamp(-9_999, 9_999) as i32;
        let answer = match score {
            s if s >= SURE => Answer::Yes,
            s if s <= -SURE => Answer::No,
            _ => Answer::NotSure,
        };
        (answer, score)
    }
}

fn number(bytes: &[u8]) -> u32 {
    u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]])
}
