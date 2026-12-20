extern crate std;

use super::*;
use sha2::{Digest, Sha256};
use soroban_sdk::testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke};
use soroban_sdk::{token, IntoVal};
use std::{vec, vec::Vec};

const FEE: i128 = 100;
const BOND: i128 = 250;

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(std::format!(
        "{}/../fixtures/{name}.bin",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    Sha256::digest(parts.concat()).into()
}

/// An image with its tree of hashes, written separately from the contract's own code.
struct Image {
    pixels: Vec<u8>,
    side: usize,
    tree: Vec<Vec<[u8; 32]>>,
}

impl Image {
    fn new(pixels: Vec<u8>, side: usize) -> Self {
        assert_eq!(pixels.len(), side * side);
        let mut leaves: Vec<_> = pixels
            .chunks_exact(side)
            .enumerate()
            .map(|(i, row)| sha(&[&[0], &(i as u32).to_be_bytes(), row]))
            .collect();
        leaves.resize(side.next_power_of_two(), sha(&[&[2]]));
        let mut tree = vec![leaves];
        while tree.last().unwrap().len() > 1 {
            let next = tree
                .last()
                .unwrap()
                .chunks_exact(2)
                .map(|p| sha(&[&[1], &p[0], &p[1]]));
            tree.push(next.collect());
        }
        Self { pixels, side, tree }
    }
    fn root(&self, env: &Env) -> Bytes {
        Bytes::from_array(env, &self.tree.last().unwrap()[0])
    }
    fn record(&self, y: usize) -> Vec<u8> {
        let mut out = self.pixels[y * self.side..(y + 1) * self.side].to_vec();
        for (level, hashes) in self.tree[..self.tree.len() - 1].iter().enumerate() {
            out.extend(hashes[(y >> level) ^ 1]);
        }
        out
    }
    fn at(&self, x: u32, y: u32) -> u32 {
        u32::from(self.pixels[y as usize * self.side + x as usize])
    }
}

struct Court {
    env: Env,
    client: PixelCourtClient<'static>,
    token: token::TokenClient<'static>,
    buyer: Address,
    provider: Address,
    input: Image,
    honest: Image,
    fake: Image,
}

impl Court {
    fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.cost_estimate().budget().reset_unlimited();
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let mint = token::StellarAssetClient::new(&env, &asset.address());
        let (buyer, provider) = (Address::generate(&env), Address::generate(&env));
        mint.mint(&buyer, &1_000);
        mint.mint(&provider, &1_000);
        let model = Bytes::from_slice(&env, &fixture("model"));
        let id = env.register(PixelCourt, (asset.address(),));
        let client = PixelCourtClient::new(&env, &id);
        client.install(&model);
        Self {
            client,
            token: token::TokenClient::new(&env, &asset.address()),
            buyer,
            provider,
            input: Image::new(fixture("input"), IN),
            honest: Image::new(fixture("honest"), OUT),
            fake: Image::new(fixture("fake"), OUT),
            env,
        }
    }
    fn open(&self) -> u32 {
        let root = self.input.root(&self.env);
        self.client.open(
            &self.buyer,
            &self.provider,
            &FEE,
            &BOND,
            &root,
            &60,
            &60,
            &60,
        )
    }
    fn delivered(&self, image: &Image) -> u32 {
        let id = self.open();
        self.client.deliver(&id, &image.root(&self.env));
        id
    }
    fn rows(&self, y: u32) -> Bytes {
        let cy = y as usize / 3;
        let rows = cy.saturating_sub(REACH)..(cy + REACH + 1).min(IN);
        Bytes::from_slice(
            &self.env,
            &rows.flat_map(|r| self.input.record(r)).collect::<Vec<_>>(),
        )
    }
    fn row(&self, image: &Image, y: u32) -> Bytes {
        Bytes::from_slice(&self.env, &image.record(y as usize))
    }
    fn dispute(&self, id: u32, image: &Image, x: u32, y: u32) -> Result<Verdict, Error> {
        match self
            .client
            .try_dispute(&id, &0, &x, &y, &self.rows(y), &self.row(image, y))
        {
            Ok(verdict) => Ok(verdict.unwrap()),
            Err(error) => Err(error.unwrap()),
        }
    }
    fn wait(&self, secs: u64) {
        self.env.ledger().with_mut(|l| l.timestamp += secs);
    }
    /// (buyer, provider, contract)
    fn balances(&self) -> (i128, i128, i128) {
        let of = |a: &Address| self.token.balance(a);
        (
            of(&self.buyer),
            of(&self.provider),
            of(&self.client.address),
        )
    }
}

#[test]
fn a_wrong_pixel_refunds_the_buyer_and_pays_the_bond() {
    let c = Court::new();
    let id = c.delivered(&c.fake);
    assert_eq!(c.balances(), (900, 750, 350));
    let verdict = c.dispute(id, &c.fake, 353, 243).unwrap();
    assert_eq!(
        verdict,
        Verdict {
            expected: 255,
            delivered: 166
        }
    );
    assert_eq!(c.balances(), (1_250, 750, 0));
    assert_eq!(c.client.job(&id).state, State::Refunded);
}

#[test]
fn honest_work_survives_disputes_and_gets_paid() {
    let c = Court::new();
    let id = c.delivered(&c.honest);
    for (x, y) in [
        (353, 243),
        (0, 0),
        (671, 671),
        (0, 671),
        (671, 0),
        (20, 1),
        (333, 301),
    ] {
        assert_eq!(c.dispute(id, &c.honest, x, y), Err(Error::PixelIsCorrect));
    }
    assert_eq!(c.client.try_settle(&id), Err(Ok(Error::TooEarly)));
    c.wait(60);
    c.client.settle(&id);
    assert_eq!(c.balances(), (900, 1_100, 0));
    assert_eq!(c.client.job(&id).state, State::Paid);
}

#[test]
fn the_contract_agrees_with_the_full_model_everywhere_it_is_asked() {
    let c = Court::new();
    let model: [u8; MODEL_BYTES] = fixture("model").try_into().unwrap();
    // Corners, edges and a scatter of other places, against an independent Python run.
    let mut spots = vec![(0, 0), (671, 0), (0, 671), (671, 671), (14, 15), (656, 657)];
    spots.extend((0..60u32).map(|i| (i * 211 % 672, i * 397 % 672)));
    for (x, y) in spots {
        let root = c.input.root(&c.env);
        let patch = c.env.as_contract(&c.client.address, || {
            open_patch(&c.env, &root.try_into().unwrap(), x, y, &c.rows(y)).unwrap()
        });
        assert_eq!(
            model::pixel(&model, x as usize, y as usize, &patch),
            c.honest.at(x, y)
        );
    }
}

#[test]
fn false_evidence_is_refused_and_the_job_stays_open() {
    let c = Court::new();
    let id = c.delivered(&c.honest);
    let try_with = |x: u32, y: u32, rows: Bytes, row: Bytes| {
        c.client
            .try_dispute(&id, &0, &x, &y, &rows, &row)
            .unwrap_err()
            .unwrap()
    };
    let good = || (c.rows(243), c.row(&c.honest, 243));

    // A row from another image, another row of the right image, and a changed input pixel.
    assert_eq!(
        try_with(353, 243, good().0, c.row(&c.fake, 243)),
        Error::BadProof
    );
    assert_eq!(
        try_with(353, 243, good().0, c.row(&c.honest, 244)),
        Error::BadProof
    );
    let mut rows = good().0;
    rows.set(118, rows.get(118).unwrap() ^ 1);
    assert_eq!(try_with(353, 243, rows, good().1), Error::BadProof);
    // Input rows shifted by one, missing, and empty.
    assert_eq!(try_with(353, 243, c.rows(246), good().1), Error::BadProof);
    assert_eq!(
        try_with(353, 243, good().0.slice(IN_RECORD..), good().1),
        Error::BadProof
    );
    assert_eq!(
        try_with(353, 243, Bytes::new(&c.env), Bytes::new(&c.env)),
        Error::BadProof
    );
    // Coordinates outside the image, including ones that would wrap around.
    assert_eq!(try_with(672, 243, good().0, good().1), Error::OutsideImage);
    assert_eq!(
        try_with(353, u32::MAX, good().0, good().1),
        Error::OutsideImage
    );

    assert_eq!(c.client.job(&id).state, State::Delivered);
    assert_eq!(c.balances(), (900, 750, 350));
}

#[test]
fn a_job_pays_out_only_once() {
    let c = Court::new();
    let other = c.delivered(&c.honest); // Its money must never be touched below.
    let id = c.delivered(&c.fake);
    c.dispute(id, &c.fake, 353, 243).unwrap();
    assert_eq!(c.dispute(id, &c.fake, 353, 243), Err(Error::WrongState));
    c.wait(60);
    assert_eq!(c.client.try_settle(&id), Err(Ok(Error::WrongState)));
    assert_eq!(c.client.try_cancel(&id), Err(Ok(Error::WrongState)));
    assert_eq!(c.token.balance(&c.client.address), FEE + BOND);
    c.client.settle(&other);
    assert_eq!(c.client.try_settle(&other), Err(Ok(Error::WrongState)));
    assert_eq!(c.token.balance(&c.client.address), 0);
}

#[test]
fn evidence_from_one_job_cannot_close_another() {
    let c = Court::new();
    let honest = c.delivered(&c.honest);
    c.delivered(&c.fake);
    assert_eq!(c.dispute(honest, &c.fake, 353, 243), Err(Error::BadProof));
}

#[test]
fn deadlines_never_overlap() {
    let c = Court::new();
    let id = c.delivered(&c.fake);
    c.wait(59);
    assert_eq!(c.client.try_settle(&id), Err(Ok(Error::TooEarly)));
    c.wait(1);
    assert_eq!(c.dispute(id, &c.fake, 353, 243), Err(Error::TooLate));
    c.client.settle(&id);
}

#[test]
fn a_silent_provider_costs_the_buyer_nothing() {
    let c = Court::new();
    let id = c.open();
    assert_eq!(c.client.try_cancel(&id), Err(Ok(Error::TooEarly)));
    assert_eq!(c.client.try_settle(&id), Err(Ok(Error::WrongState)));
    assert_eq!(c.dispute(id, &c.fake, 353, 243), Err(Error::WrongState));
    c.wait(60);
    let late = c.client.try_deliver(&id, &c.honest.root(&c.env));
    assert_eq!(late, Err(Ok(Error::TooLate)));
    c.client.cancel(&id);
    assert_eq!(c.balances(), (1_000, 1_000, 0));
}

#[test]
fn a_delivery_cannot_be_replaced() {
    let c = Court::new();
    let id = c.delivered(&c.fake);
    let again = c.client.try_deliver(&id, &c.honest.root(&c.env));
    assert_eq!(again, Err(Ok(Error::WrongState)));
}

#[test]
fn bad_terms_are_refused() {
    let c = Court::new();
    let root = c.input.root(&c.env);
    let open = |fee: i128, bond: i128, deliver: u64, review: u64| {
        c.client
            .try_open(
                &c.buyer,
                &c.provider,
                &fee,
                &bond,
                &root,
                &deliver,
                &review,
                &60,
            )
            .unwrap_err()
            .unwrap()
    };
    assert_eq!(open(0, BOND, 60, 60), Error::BadTerms);
    assert_eq!(open(-1, BOND, 60, 60), Error::BadTerms);
    assert_eq!(open(FEE, 0, 60, 60), Error::BadTerms);
    assert_eq!(open(FEE, BOND, 0, 60), Error::BadTerms);
    assert_eq!(open(FEE, BOND, 60, u64::MAX), Error::BadTerms);
    assert_eq!(c.client.try_job(&0), Err(Ok(Error::NoSuchJob)));
}

#[test]
fn only_the_named_provider_can_deliver() {
    let c = Court::new();
    let id = c.open();
    let root = c.honest.root(&c.env);
    let stranger = Address::generate(&c.env);
    c.env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &c.client.address,
            fn_name: "deliver",
            args: (id, root.clone()).into_val(&c.env),
            sub_invokes: &[],
        },
    }]);
    assert!(c.client.try_deliver(&id, &root).is_err());
    assert_eq!(c.client.job(&id).state, State::Open);
}

#[test]
fn only_the_agreed_model_can_be_installed() {
    let env = Env::default();
    env.mock_all_auths();
    let id = env.register(PixelCourt, (Address::generate(&env),));
    let client = PixelCourtClient::new(&env, &id);
    let mut model = fixture("model");
    model[5_000] ^= 1;
    let result = client.try_install(&Bytes::from_slice(&env, &model));
    assert_eq!(result, Err(Ok(Error::WrongModel)));

    // And no job can be opened until it is there.
    let who = Address::generate(&env);
    let root = Bytes::from_array(&env, &[0; 32]);
    let result = client.try_open(&who, &who, &FEE, &BOND, &root, &60, &60, &60);
    assert_eq!(result, Err(Ok(Error::WrongModel)));
}

#[test]
fn answer_time_is_part_of_the_order() {
    let c = Court::new();
    let root = c.input.root(&c.env);
    let open = |secs| {
        c.client
            .try_open(&c.buyer, &c.provider, &FEE, &BOND, &root, &60, &60, &secs)
    };
    for secs in [0, MAX_ANSWER + 1, u64::MAX] {
        assert_eq!(open(secs), Err(Ok(Error::BadTerms)));
    }
    // An early answer cannot cut the original review period short.
    let early = open(10).unwrap().unwrap();
    c.client.deliver(&early, &c.honest.root(&c.env));
    let original_end = c.client.job(&early).review_until;
    c.client.demand(&early, &0, &243);
    c.client.show(&early, &c.row(&c.honest, 243));
    assert_eq!(c.client.job(&early).review_until, original_end);
    c.wait(60);
    c.client.settle(&early);

    for secs in [1, 31, 3600, MAX_ANSWER] {
        let id = open(secs).unwrap().unwrap();
        c.client.deliver(&id, &c.honest.root(&c.env));
        c.wait(59);
        c.client.demand(&id, &0, &243);
        let deadline = c.env.ledger().timestamp() + secs;
        assert_eq!(c.client.job(&id).answer_by, deadline);
        c.wait(secs - 1);
        c.client.show(&id, &c.row(&c.honest, 243));
        assert_eq!(c.client.job(&id).review_until, deadline - 1 + secs);
        c.client.demand(&id, &0, &244);
        c.wait(secs);
        assert_eq!(
            c.client.try_show(&id, &c.row(&c.honest, 244)),
            Err(Ok(Error::TooLate))
        );
        c.client.default(&id);
    }
}

#[test]
fn unanswered_request_blocks_payment_and_refunds_once() {
    let c = Court::new();
    let id = c.delivered(&c.honest);
    c.wait(59);
    c.client.demand(&id, &0, &243);
    assert_eq!(c.client.try_demand(&id, &0, &33), Err(Ok(Error::Pending)));
    c.wait(59);
    assert_eq!(c.client.try_settle(&id), Err(Ok(Error::Pending)));
    assert_eq!(c.client.try_default(&id), Err(Ok(Error::TooEarly)));
    c.wait(1);
    assert_eq!(
        c.client.try_show(&id, &c.row(&c.honest, 243)),
        Err(Ok(Error::TooLate))
    );
    c.client.default(&id);
    assert_eq!(c.balances(), (1250, 750, 0));
    assert_eq!(c.client.try_default(&id), Err(Ok(Error::WrongState)));
    assert_eq!(c.client.try_settle(&id), Err(Ok(Error::WrongState)));
}

#[test]
fn false_rows_do_not_clear_the_request_and_late_answer_can_be_disputed() {
    let c = Court::new();
    let id = c.delivered(&c.fake);
    assert_eq!(
        c.client.try_demand(&id, &0, &672),
        Err(Ok(Error::OutsideImage))
    );
    c.wait(59);
    c.client.demand(&id, &0, &243);
    for bad in [
        c.row(&c.fake, 244),
        c.row(&c.honest, 243),
        Bytes::new(&c.env),
    ] {
        assert_eq!(c.client.try_show(&id, &bad), Err(Ok(Error::BadProof)));
    }
    c.wait(59);
    c.client.show(&id, &c.row(&c.fake, 243));
    assert_eq!(c.client.try_default(&id), Err(Ok(Error::WrongState)));
    c.wait(59);
    assert_eq!(c.client.try_settle(&id), Err(Ok(Error::TooEarly)));
    assert_eq!(c.dispute(id, &c.fake, 353, 243).unwrap().expected, 255);
    assert_eq!(c.balances(), (1250, 750, 0));
}

#[test]
fn honest_answers_limit_delay() {
    let c = Court::new();
    let id = c.delivered(&c.honest);
    for y in [0, 1, 671] {
        c.client.demand(&id, &0, &y);
        c.client.show(&id, &c.row(&c.honest, y));
        assert_eq!(c.client.job(&id).answer_by, 0);
    }
    assert_eq!(c.client.try_demand(&id, &0, &2), Err(Ok(Error::Limit)));
    c.wait(60);
    assert_eq!(c.client.try_demand(&id, &0, &3), Err(Ok(Error::TooLate)));
    c.client.settle(&id);
    assert_eq!(c.balances(), (900, 1100, 0));
}

#[test]
fn only_buyer_requests_and_only_provider_answers() {
    let c = Court::new();
    let id = c.delivered(&c.honest);
    let record = c.row(&c.honest, 243);
    c.env.mock_auths(&[MockAuth {
        address: &c.provider,
        invoke: &MockAuthInvoke {
            contract: &c.client.address,
            fn_name: "demand",
            args: (id, 0u32, 243u32).into_val(&c.env),
            sub_invokes: &[],
        },
    }]);
    assert!(c.client.try_demand(&id, &0, &243).is_err());
    c.env.mock_all_auths();
    c.client.demand(&id, &0, &243);
    c.env.mock_auths(&[MockAuth {
        address: &c.buyer,
        invoke: &MockAuthInvoke {
            contract: &c.client.address,
            fn_name: "show",
            args: (id, record.clone()).into_val(&c.env),
            sub_invokes: &[],
        },
    }]);
    assert!(c.client.try_show(&id, &record).is_err());
    assert_ne!(c.client.job(&id).answer_by, 0);
}

#[test]
fn only_matching_photo_indices_can_prove_a_batch_error() {
    let c = Court::new();
    let other = Image::new(vec![0; IN * IN], IN);
    let mut inputs = other.root(&c.env);
    inputs.append(&c.input.root(&c.env));
    let id = c
        .client
        .open(&c.buyer, &c.provider, &FEE, &BOND, &inputs, &60, &60, &60);
    let mut outputs = c.honest.root(&c.env);
    assert_eq!(
        c.client.try_deliver(&id, &outputs),
        Err(Ok(Error::BadTerms))
    );
    outputs.append(&c.fake.root(&c.env));
    c.client.deliver(&id, &outputs);
    let row = c.row(&c.fake, 243);
    let dispute = |photo| {
        c.client
            .try_dispute(&id, &photo, &353, &243, &c.rows(243), &row)
    };
    assert_eq!(dispute(0), Err(Ok(Error::BadProof)));
    assert_eq!(dispute(u32::MAX), Err(Ok(Error::OutsideImage)));
    assert_eq!(
        c.client.try_demand(&id, &2, &243),
        Err(Ok(Error::OutsideImage))
    );
    c.client.demand(&id, &1, &243);
    assert_eq!(
        c.client.try_show(&id, &c.row(&c.honest, 243)),
        Err(Ok(Error::BadProof))
    );
    c.client.show(&id, &row);
    assert_eq!(dispute(1).unwrap().unwrap().expected, 255);
    assert_eq!(c.balances(), (1250, 750, 0));
}

#[test]
fn malformed_batch_lengths_are_refused() {
    let c = Court::new();
    for size in [0, 31, 33, 3232] {
        let inputs = Bytes::from_slice(&c.env, &vec![0; size]);
        assert_eq!(
            c.client
                .try_open(&c.buyer, &c.provider, &FEE, &BOND, &inputs, &60, &60, &60),
            Err(Ok(Error::BadTerms))
        );
    }
}

#[test]
fn a_stranger_cannot_spend_the_buyers_fee() {
    let c = Court::new();
    let root = c.input.root(&c.env);
    let stranger = Address::generate(&c.env);
    // Supply valid invocation arguments, but signed only by another account.
    c.env.mock_auths(&[MockAuth {
        address: &stranger,
        invoke: &MockAuthInvoke {
            contract: &c.client.address,
            fn_name: "open",
            args: (
                &c.buyer,
                &c.provider,
                FEE,
                BOND,
                root.clone(),
                60u64,
                60u64,
                60u64,
            )
                .into_val(&c.env),
            sub_invokes: &[],
        },
    }]);
    assert!(c
        .client
        .try_open(&c.buyer, &c.provider, &FEE, &BOND, &root, &60, &60, &60)
        .is_err());
    assert_eq!(c.balances(), (1000, 1000, 0));
}

#[test]
fn maximum_windows_are_payable_even_after_a_last_second_request() {
    use soroban_sdk::testutils::storage::{Instance, Persistent};
    let c = Court::new();
    let id = c.client.open(
        &c.buyer,
        &c.provider,
        &FEE,
        &BOND,
        &c.input.root(&c.env),
        &MAX_WINDOW,
        &MAX_WINDOW,
        &MAX_ANSWER,
    );
    let advance = |seconds: u64| {
        c.env.ledger().with_mut(|l| {
            l.timestamp += seconds;
            l.sequence_number += seconds.div_ceil(5) as u32;
        })
    };
    let longest = 2 * MAX_WINDOW + u64::from(MAX_DEMANDS) * 2 * MAX_ANSWER;
    assert!(longest.div_ceil(5) < u64::from(RENEW_BELOW));
    advance(MAX_WINDOW - 1);
    c.client.deliver(&id, &c.honest.root(&c.env));
    advance(MAX_WINDOW - 1);
    for _ in 0..MAX_DEMANDS {
        c.client.demand(&id, &0, &243);
        advance(MAX_ANSWER - 1);
        c.client.show(&id, &c.row(&c.honest, 243));
        advance(MAX_ANSWER - 1);
    }
    c.env.as_contract(&c.client.address, || {
        let store = c.env.storage();
        assert!(store.instance().get_ttl() > 0);
        for key in [Key::Job(id), Key::Model(0), Key::Model(1)] {
            assert!(store.persistent().get_ttl(&key) > 0);
        }
    });
    assert_eq!(
        c.dispute(id, &c.honest, 353, 243),
        Err(Error::PixelIsCorrect)
    );
    advance(1);
    c.client.settle(&id);
    assert_eq!(c.balances(), (900, 1100, 0));
}

#[test]
fn changed_bytes_in_rows_or_proof_paths_are_rejected() {
    let c = Court::new();
    let id = c.delivered(&c.honest);
    let input = c.rows(243);
    let output = c.row(&c.honest, 243);
    for use_input in [true, false] {
        let src = if use_input { &input } else { &output };
        for index in (0..src.len()).step_by(97).chain([src.len() - 1]) {
            let mut bad = src.clone();
            bad.set(index, src.get(index).unwrap() ^ 1);
            let (rows, row) = if use_input {
                (&bad, &output)
            } else {
                (&input, &bad)
            };
            assert_eq!(
                c.client.try_dispute(&id, &0, &353, &243, rows, row),
                Err(Ok(Error::BadProof))
            );
        }
    }
    assert_eq!(c.balances(), (900, 750, 350));
}

#[test]
fn shuffled_jobs_always_conserve_escrow() {
    let c = Court::new();
    let mut seed = 773_221u32;
    let mut next = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        seed >> 8
    };
    let mut ids = vec![];
    let audit = |ids: &[u32]| {
        let expected: i128 = ids
            .iter()
            .map(|id| {
                let job = c.client.job(id);
                match job.state {
                    State::Open => job.fee,
                    State::Delivered => job.fee + job.bond,
                    _ => 0,
                }
            })
            .sum();
        let (a, b, held) = c.balances();
        assert_eq!(held, expected);
        assert_eq!(a + b + held, 2000);
    };
    for n in 0..8 {
        let (b, p) = if n % 2 == 0 {
            (&c.buyer, &c.provider)
        } else {
            (&c.provider, &c.buyer)
        };
        let answer = 1 + u64::from(next()) % MAX_ANSWER;
        let id = c.client.open(
            b,
            p,
            &(n + 2),
            &(n + 7),
            &c.input.root(&c.env),
            &90,
            &100,
            &answer,
        );
        assert_eq!(c.client.job(&id).answer_secs, answer);
        ids.push(id);
        audit(&ids);
    }
    for step in 0..240 {
        let id = ids[next() as usize % ids.len()];
        let image = if id % 2 == 0 { &c.honest } else { &c.fake };
        match next() % 8 {
            0 | 1 => {
                let _ = c.client.try_deliver(&id, &image.root(&c.env));
            }
            2 => {
                let _ = c.client.try_demand(&id, &0, &243);
            }
            3 => {
                let _ = c.client.try_show(&id, &c.row(image, 243));
            }
            4 => {
                let _ = c.client.try_default(&id);
            }
            5 => {
                let _ = c.client.try_settle(&id);
            }
            6 => {
                let _ = c.client.try_cancel(&id);
            }
            _ => {
                let _ = c.dispute(id, image, 353, 243);
            }
        }
        audit(&ids);
        if step % 3 == 0 {
            c.wait(4);
        }
    }
    c.wait(MAX_ANSWER + 500);
    for id in &ids {
        let job = c.client.job(id);
        match job.state {
            State::Open => c.client.cancel(id),
            State::Delivered if job.answer_by != 0 => c.client.default(id),
            State::Delivered => c.client.settle(id),
            _ => continue,
        }
        audit(&ids);
    }
    assert_eq!(c.balances().2, 0);
}
