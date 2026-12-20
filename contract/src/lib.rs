//! Pixel Court: pay for an AI image job, and get the money back if one pixel is wrong.
//!
//! 1. The buyer opens a job and locks the fee.
//! 2. The provider delivers: commits to the output image and locks a bond.
//! 3. During the review window anyone can point at one pixel. The contract
//!    recomputes it with the agreed model. If it is wrong, the buyer receives
//!    the fee and the bond.
//! 4. A buyer missing a row may ask for it. Silence also refunds the buyer.
//! 5. After review and all answers, the provider receives both.
#![no_std]

mod model;
#[cfg(test)]
mod test;

use model::{IN, MODEL_BYTES, MODEL_HASH, OUT, PATCH, REACH};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes,
    BytesN, Env,
};

/// Storage is rented by the ledger. One day, at one ledger every 5 seconds.
const DAY: u32 = 17_280;
/// Delivery and review take up to 14 days. Three requests can add two days
/// each (answer and further review). Keep one extra day at this ledger rate.
const RENEW_BELOW: u32 = 21 * DAY;
const RENEW_TO: u32 = 30 * DAY;
/// Whoever installs the model prepays its storage, so that ordinary jobs stay cheap.
const INSTALL_FOR: u32 = 120 * DAY;
const MAX_PHOTOS: u32 = 100;
const MAX_DEMANDS: u32 = 3;
const MAX_ANSWER: u64 = 24 * 60 * 60;
const MAX_WINDOW: u64 = 7 * 24 * 60 * 60;

/// A row as it arrives: its pixels, then the sibling hashes from leaf to root.
const IN_LEVELS: u32 = 8;
const OUT_LEVELS: u32 = 10;
const IN_RECORD: u32 = IN as u32 + 32 * IN_LEVELS;
const OUT_RECORD: u32 = OUT as u32 + 32 * OUT_LEVELS;

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// This is not the agreed model, or it has not been installed yet.
    WrongModel = 1,
    /// There is no job with this number.
    NoSuchJob = 2,
    /// The price, deposit or deadlines are not allowed.
    BadTerms = 3,
    /// The job is not at a stage where this is possible.
    WrongState = 4,
    /// The deadline for this has passed.
    TooLate = 5,
    /// It is too early for this. The other side still has time.
    TooEarly = 6,
    /// That pixel is outside the image.
    OutsideImage = 7,
    /// The evidence does not belong to this job.
    BadProof = 8,
    /// The pixel matches the agreed model, so the job stays as it is.
    PixelIsCorrect = 9,
    /// A row is still missing. The provider cannot be paid yet.
    Pending = 10,
    /// The buyer has already requested three rows.
    Limit = 11,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum State {
    Open = 0,
    Delivered = 1,
    Paid = 2,
    Refunded = 3,
    Cancelled = 4,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Job {
    pub buyer: Address,
    pub provider: Address,
    pub fee: i128,
    pub bond: i128,
    /// Ordered 32-byte roots. The same index binds each original to its enlargement.
    pub input: Bytes,
    /// Empty until delivery, then exactly as long as input.
    pub output: Bytes,
    pub state: State,
    pub deliver_by: u64,
    pub review_secs: u64,
    /// Time to answer each request and minimum review time after an answer.
    pub answer_secs: u64,
    /// Zero until the provider delivers.
    pub review_until: u64,
    pub demands: u32,
    pub photo: u32,
    pub requested: u32,
    /// Zero when no request is pending.
    pub answer_by: u64,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Verdict {
    pub expected: u32,
    pub delivered: u32,
}

#[contracttype]
enum Key {
    Token,
    Count,
    Job(u32),
    Model(u32),
}

#[contractevent]
pub struct Opened {
    #[topic]
    pub id: u32,
    pub buyer: Address,
    pub provider: Address,
}

#[contractevent]
pub struct Delivered {
    #[topic]
    pub id: u32,
    pub photos: u32,
}

#[contractevent]
pub struct Requested {
    #[topic]
    pub id: u32,
    pub photo: u32,
    pub y: u32,
    pub answer_by: u64,
}

#[contractevent]
pub struct Shown {
    #[topic]
    pub id: u32,
    pub photo: u32,
    pub y: u32,
    /// Includes the proof so the buyer can submit a dispute using this event alone.
    pub row: Bytes,
}

#[contractevent]
pub struct WrongPixel {
    #[topic]
    pub id: u32,
    pub x: u32,
    pub photo: u32,
    pub y: u32,
    pub expected: u32,
    pub delivered: u32,
}

#[contractevent]
pub struct Closed {
    #[topic]
    pub id: u32,
    pub state: State,
}

#[contract]
pub struct PixelCourt;

#[contractimpl]
impl PixelCourt {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&Key::Token, &token);
        env.storage().instance().set(&Key::Count, &0u32);
    }

    /// Stores the model. Anyone may call this: the only bytes it accepts are the ones
    /// whose hash is fixed in this code. It is separate from the constructor because a
    /// deployment repeats its arguments in the signature, which would exceed the
    /// transaction size limit.
    pub fn install(env: Env, model: Bytes) -> Result<(), Error> {
        if model.len() != MODEL_BYTES as u32
            || env.crypto().sha256(&model).to_bytes() != BytesN::from_array(&env, &MODEL_HASH)
        {
            return Err(Error::WrongModel);
        }
        // Two halves, because one storage entry can hold at most 64 KiB.
        let half = MODEL_BYTES as u32 / 2;
        let store = env.storage().persistent();
        store.set(&Key::Model(0), &model.slice(..half));
        store.set(&Key::Model(1), &model.slice(half..));
        renew(&env, INSTALL_FOR, INSTALL_FOR);
        Ok(())
    }

    /// The buyer names the input image, the price and the deadlines, and locks the fee.
    #[allow(clippy::too_many_arguments)]
    pub fn open(
        env: Env,
        buyer: Address,
        provider: Address,
        fee: i128,
        bond: i128,
        input: Bytes,
        deliver_secs: u64,
        review_secs: u64,
        answer_secs: u64,
    ) -> Result<u32, Error> {
        buyer.require_auth();
        let window = 1..=MAX_WINDOW;
        if input.is_empty()
            || input.len() > MAX_PHOTOS * 32
            || !input.len().is_multiple_of(32)
            || fee <= 0
            || bond <= 0
            || fee.checked_add(bond).is_none()
            || !window.contains(&deliver_secs)
            || !window.contains(&review_secs)
            || !(1..=MAX_ANSWER).contains(&answer_secs)
        {
            return Err(Error::BadTerms);
        }
        if !env.storage().persistent().has(&Key::Model(0)) {
            return Err(Error::WrongModel);
        }
        let instance = env.storage().instance();
        let id: u32 = instance.get(&Key::Count).unwrap();
        instance.set(&Key::Count, &(id + 1));
        let job = Job {
            buyer: buyer.clone(),
            provider: provider.clone(),
            fee,
            bond,
            input,
            output: Bytes::new(&env),
            state: State::Open,
            deliver_by: env.ledger().timestamp() + deliver_secs,
            review_secs,
            answer_secs,
            review_until: 0,
            demands: 0,
            requested: 0,
            photo: 0,
            answer_by: 0,
        };
        save(&env, id, &job);
        renew(&env, RENEW_BELOW, RENEW_TO);
        money(&env).transfer(&buyer, env.current_contract_address(), &fee);
        Opened {
            id,
            buyer,
            provider,
        }
        .publish(&env);
        Ok(id)
    }

    /// By delivering, the provider accepts the immutable terms and locks the bond.
    pub fn deliver(env: Env, id: u32, output: Bytes) -> Result<(), Error> {
        let mut job = load(&env, id)?;
        job.provider.require_auth();
        expect(&job, State::Open)?;
        let now = env.ledger().timestamp();
        if now >= job.deliver_by {
            return Err(Error::TooLate);
        }
        if output.len() != job.input.len() {
            return Err(Error::BadTerms);
        }
        job.output = output;
        job.state = State::Delivered;
        job.review_until = now + job.review_secs;
        save(&env, id, &job);
        money(&env).transfer(&job.provider, env.current_contract_address(), &job.bond);
        Delivered {
            id,
            photos: job.output.len() / 32,
        }
        .publish(&env);
        Ok(())
    }

    /// The buyer pays for the request. A pending request blocks payment.
    pub fn demand(env: Env, id: u32, photo: u32, y: u32) -> Result<(), Error> {
        let mut job = load(&env, id)?;
        job.buyer.require_auth();
        expect(&job, State::Delivered)?;
        let now = env.ledger().timestamp();
        if job.answer_by != 0 {
            return Err(Error::Pending);
        }
        if now >= job.review_until {
            return Err(Error::TooLate);
        }
        if photo >= job.output.len() / 32 || y >= OUT as u32 {
            return Err(Error::OutsideImage);
        }
        if job.demands >= MAX_DEMANDS {
            return Err(Error::Limit);
        }
        job.demands += 1;
        job.photo = photo;
        job.requested = y;
        job.answer_by = now + job.answer_secs;
        save(&env, id, &job);
        Requested {
            id,
            photo,
            y,
            answer_by: job.answer_by,
        }
        .publish(&env);
        Ok(())
    }

    /// The provider submits and pays for a public answer. Preserve any longer review.
    pub fn show(env: Env, id: u32, row: Bytes) -> Result<(), Error> {
        let mut job = load(&env, id)?;
        job.provider.require_auth();
        expect(&job, State::Delivered)?;
        let now = env.ledger().timestamp();
        if job.answer_by == 0 {
            return Err(Error::WrongState);
        }
        if now >= job.answer_by {
            return Err(Error::TooLate);
        }
        let y = job.requested;
        open_row(
            &env,
            &root(&job.output, job.photo)?,
            y,
            &row,
            OUT_RECORD,
            OUT_LEVELS,
        )?;
        job.answer_by = 0;
        job.review_until = job.review_until.max(now + job.answer_secs);
        save(&env, id, &job);
        Shown {
            id,
            photo: job.photo,
            y,
            row,
        }
        .publish(&env);
        Ok(())
    }

    /// Anyone can return the locked funds to the buyer after a missed request.
    pub fn default(env: Env, id: u32) -> Result<(), Error> {
        let mut job = load(&env, id)?;
        expect(&job, State::Delivered)?;
        if job.answer_by == 0 {
            return Err(Error::WrongState);
        }
        if env.ledger().timestamp() < job.answer_by {
            return Err(Error::TooEarly);
        }
        refund(&env, id, &mut job);
        Ok(())
    }

    /// Recomputes one output pixel. Anyone may call this, but the money only ever
    /// goes to the buyer, so there is nothing to gain by copying someone's dispute.
    ///
    /// `rows` holds the input rows that decide the pixel (up to 11), top to bottom.
    /// `delivered_row` is the output row that contains it. Each row carries its proof.
    pub fn dispute(
        env: Env,
        id: u32,
        photo: u32,
        x: u32,
        y: u32,
        rows: Bytes,
        delivered_row: Bytes,
    ) -> Result<Verdict, Error> {
        let mut job = load(&env, id)?;
        expect(&job, State::Delivered)?;
        if env.ledger().timestamp() >= job.review_until {
            return Err(Error::TooLate);
        }
        if x >= OUT as u32 || y >= OUT as u32 {
            return Err(Error::OutsideImage);
        }

        let row = open_row(
            &env,
            &root(&job.output, photo)?,
            y,
            &delivered_row,
            OUT_RECORD,
            OUT_LEVELS,
        )?;
        let delivered = u32::from(row.get_unchecked(x));
        let patch = open_patch(&env, &root(&job.input, photo)?, x, y, &rows)?;
        let expected = model::pixel(&load_model(&env), x as usize, y as usize, &patch);
        if expected == delivered {
            return Err(Error::PixelIsCorrect);
        }

        WrongPixel {
            id,
            photo,
            x,
            y,
            expected,
            delivered,
        }
        .publish(&env);
        refund(&env, id, &mut job);
        Ok(Verdict {
            expected,
            delivered,
        })
    }

    /// After a review window with no proven mistake, the provider is paid. Anyone may call.
    pub fn settle(env: Env, id: u32) -> Result<(), Error> {
        let mut job = load(&env, id)?;
        expect(&job, State::Delivered)?;
        if job.answer_by != 0 {
            return Err(Error::Pending);
        }
        if env.ledger().timestamp() < job.review_until {
            return Err(Error::TooEarly);
        }
        job.state = State::Paid;
        save(&env, id, &job);
        money(&env).transfer(
            &env.current_contract_address(),
            &job.provider,
            &(job.fee + job.bond),
        );
        Closed {
            id,
            state: job.state,
        }
        .publish(&env);
        Ok(())
    }

    /// If the provider never delivers, the buyer gets the fee back. Anyone may call.
    pub fn cancel(env: Env, id: u32) -> Result<(), Error> {
        let mut job = load(&env, id)?;
        expect(&job, State::Open)?;
        if env.ledger().timestamp() < job.deliver_by {
            return Err(Error::TooEarly);
        }
        job.state = State::Cancelled;
        save(&env, id, &job);
        money(&env).transfer(&env.current_contract_address(), &job.buyer, &job.fee);
        Closed {
            id,
            state: job.state,
        }
        .publish(&env);
        Ok(())
    }

    pub fn job(env: Env, id: u32) -> Result<Job, Error> {
        load(&env, id)
    }

    pub fn model_hash(env: Env) -> BytesN<32> {
        BytesN::from_array(&env, &MODEL_HASH)
    }
}

fn root(roots: &Bytes, photo: u32) -> Result<BytesN<32>, Error> {
    if photo >= roots.len() / 32 {
        return Err(Error::OutsideImage);
    }
    let at = photo * 32;
    roots
        .slice(at..at + 32)
        .try_into()
        .map_err(|_| Error::BadProof)
}

fn refund(env: &Env, id: u32, job: &mut Job) {
    job.state = State::Refunded;
    job.answer_by = 0;
    save(env, id, job);
    money(env).transfer(
        &env.current_contract_address(),
        &job.buyer,
        &(job.fee + job.bond),
    );
    Closed {
        id,
        state: job.state,
    }
    .publish(env);
}

fn money(env: &Env) -> token::TokenClient<'_> {
    let token: Address = env.storage().instance().get(&Key::Token).unwrap();
    token::TokenClient::new(env, &token)
}

fn load(env: &Env, id: u32) -> Result<Job, Error> {
    env.storage()
        .persistent()
        .get(&Key::Job(id))
        .ok_or(Error::NoSuchJob)
}

fn save(env: &Env, id: u32, job: &Job) {
    let key = Key::Job(id);
    env.storage().persistent().set(&key, job);
    env.storage()
        .persistent()
        .extend_ttl(&key, RENEW_BELOW, RENEW_TO);
}

/// The contract and its model must outlive every open job.
fn renew(env: &Env, below: u32, to: u32) {
    env.storage().instance().extend_ttl(below, to);
    for part in 0..2 {
        env.storage()
            .persistent()
            .extend_ttl(&Key::Model(part), below, to);
    }
}

fn expect(job: &Job, state: State) -> Result<(), Error> {
    if job.state == state {
        Ok(())
    } else {
        Err(Error::WrongState)
    }
}

fn load_model(env: &Env) -> [u8; MODEL_BYTES] {
    let mut bytes = [0u8; MODEL_BYTES];
    let store = env.storage().persistent();
    for (part, half) in bytes.chunks_exact_mut(MODEL_BYTES / 2).enumerate() {
        let stored: Bytes = store.get(&Key::Model(part as u32)).unwrap();
        stored.copy_into_slice(half);
    }
    bytes
}

/// Checks every input row the pixel depends on and cuts out its 11 x 11 patch.
fn open_patch(
    env: &Env,
    root: &BytesN<32>,
    x: u32,
    y: u32,
    rows: &Bytes,
) -> Result<[u8; PATCH * PATCH], Error> {
    let (reach, size) = (REACH as u32, IN as u32);
    let (cx, cy) = (x / 3, y / 3);
    let (left, right) = (cx.saturating_sub(reach), (cx + reach + 1).min(size));
    let (top, bottom) = (cy.saturating_sub(reach), (cy + reach + 1).min(size));
    if rows.len() != (bottom - top) * IN_RECORD {
        return Err(Error::BadProof);
    }
    let mut patch = [0u8; PATCH * PATCH];
    for index in top..bottom {
        let at = (index - top) * IN_RECORD;
        let row = open_row(
            env,
            root,
            index,
            &rows.slice(at..at + IN_RECORD),
            IN_RECORD,
            IN_LEVELS,
        )?;
        for column in left..right {
            let cell = (index + reach - cy) * PATCH as u32 + column + reach - cx;
            patch[cell as usize] = row.get_unchecked(column);
        }
    }
    Ok(patch)
}

/// Returns the row's pixels if it really is row `index` of the image with this root.
/// Leaf: SHA-256(0x00, index as 4 bytes, pixels). Parent: SHA-256(0x01, left, right).
fn open_row(
    env: &Env,
    root: &BytesN<32>,
    index: u32,
    record: &Bytes,
    record_len: u32,
    levels: u32,
) -> Result<Bytes, Error> {
    if record.len() != record_len {
        return Err(Error::BadProof);
    }
    let width = record_len - 32 * levels;
    let pixels = record.slice(..width);
    let mut leaf = Bytes::from_array(env, &[0]);
    leaf.extend_from_array(&index.to_be_bytes());
    leaf.append(&pixels);
    let mut hash: Bytes = env.crypto().sha256(&leaf).to_bytes().into();
    for level in 0..levels {
        let at = width + 32 * level;
        let sibling = record.slice(at..at + 32);
        let mut parent = Bytes::from_array(env, &[1]);
        if (index >> level) & 1 == 0 {
            parent.append(&hash);
            parent.append(&sibling);
        } else {
            parent.append(&sibling);
            parent.append(&hash);
        }
        hash = env.crypto().sha256(&parent).to_bytes().into();
    }
    if hash == Bytes::from(root.clone()) {
        Ok(pixels)
    } else {
        Err(Error::BadProof)
    }
}
