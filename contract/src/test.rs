extern crate std;
use super::*;
use soroban_sdk::testutils::storage::Persistent;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::token::{StellarAssetClient, TokenClient};

const MODEL: &[u8] = include_bytes!("../../model/model.bin");
const LEMONADE: &[u8] = include_bytes!("../../model/lemonade.rgb");
const BEER: &[u8] = include_bytes!("../../model/beer.rgb");
const COFFEE: &[u8] = include_bytes!("../../model/coffee.rgb");

struct World {
    env: Env,
    pilku: PilkuClient<'static>,
    money: TokenClient<'static>,
    owner: Address,
    buyer: Address,
}

/// A space that falls from 50 to 10 in 400 seconds, and an advertiser with 1,000.
fn world(ai: bool) -> World {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let pilku = PilkuClient::new(&env, &env.register(Pilku, (token.clone(),)));
    for (i, part) in MODEL.chunks(PART).enumerate() {
        pilku.install(&(i as u32), &Bytes::from_slice(&env, part));
    }
    let (owner, buyer) = (Address::generate(&env), Address::generate(&env));
    StellarAssetClient::new(&env, &token).mint(&buyer, &1_000);
    pilku.open(&owner, &50, &10, &400, &ai);
    World {
        money: TokenClient::new(&env, &token),
        env,
        pilku,
        owner,
        buyer,
    }
}

impl World {
    fn offer(&self, pay: i128, ad: &[u8]) -> Answer {
        self.pilku
            .offer(&self.owner, &self.buyer, &pay, &self.bytes(ad))
    }
    fn bytes(&self, ad: &[u8]) -> Bytes {
        Bytes::from_slice(&self.env, ad)
    }
    /// Money of the advertiser, the contract and the owner.
    fn holds(&self) -> [i128; 3] {
        [&self.buyer, &self.pilku.address, &self.owner].map(|a| self.money.balance(a))
    }
    fn wait(&self, seconds: u64) {
        self.env
            .ledger()
            .set_timestamp(self.env.ledger().timestamp() + seconds);
    }
}

#[test]
fn lemonade_goes_up_and_the_owner_is_paid() {
    let w = world(true);
    w.wait(100);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    assert_eq!(w.holds(), [960, 0, 40]);
    assert_eq!(w.pilku.ad(&w.owner), Some(w.bytes(LEMONADE)));
    assert_eq!(w.pilku.space(&w.owner).shown, Some(w.buyer.clone()));
    assert_eq!(w.pilku.price(&w.owner), 50);
}

#[test]
fn beer_is_refused_and_nobody_pays() {
    let w = world(true);
    assert_eq!(w.offer(50, BEER), Answer::No);
    assert_eq!(w.holds(), [1_000, 0, 0]);
    assert_eq!(w.pilku.ad(&w.owner), None);
    assert_eq!(w.pilku.space(&w.owner).count, 0);
}

#[test]
fn not_sure_wins_nothing_until_the_owner_says_yes() {
    let w = world(true);
    assert_eq!(w.offer(60, COFFEE), Answer::NotSure);
    assert_eq!(w.holds(), [950, 50, 0]);
    assert_eq!(w.pilku.ad(&w.owner), None);
    assert_eq!(w.pilku.waiting_ad(&w.owner, &1), Some(w.bytes(COFFEE)));
    w.pilku.answer(&w.owner, &1, &true);
    assert_eq!(w.holds(), [950, 0, 50]);
    assert_eq!(w.pilku.ad(&w.owner), Some(w.bytes(COFFEE)));
    assert_eq!(
        w.pilku.try_answer(&w.owner, &1, &true),
        Err(Ok(Error::NotWaiting))
    );
}

#[test]
fn the_payment_returns_if_the_owner_says_no_or_the_advertiser_leaves() {
    let w = world(true);
    w.offer(50, COFFEE);
    w.offer(50, COFFEE);
    assert_eq!(w.holds(), [900, 100, 0]);
    w.pilku.answer(&w.owner, &1, &false);
    w.pilku.withdraw(&w.owner, &2);
    assert_eq!(w.holds(), [1_000, 0, 0]);
    assert_eq!(w.pilku.waiting_ad(&w.owner, &1), None);
    assert_eq!(
        w.pilku.try_withdraw(&w.owner, &2),
        Err(Ok(Error::NotWaiting))
    );
}

#[test]
fn a_waiting_ad_cannot_push_out_a_higher_payment() {
    let w = world(true);
    w.wait(300);
    w.offer(50, COFFEE);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    assert_eq!(
        w.pilku.try_answer(&w.owner, &1, &true),
        Err(Ok(Error::TooLow))
    );
    w.wait(300);
    w.pilku.answer(&w.owner, &1, &true);
    assert_eq!(w.pilku.ad(&w.owner), Some(w.bytes(COFFEE)));
    assert_eq!(w.holds(), [960, 0, 40]);
}

#[test]
fn without_ai_the_owner_decides_on_every_ad() {
    let w = world(false);
    assert_eq!(w.offer(50, LEMONADE), Answer::NotSure);
    assert_eq!(w.offer(50, BEER), Answer::NotSure);
    w.pilku.set_ai(&w.owner, &true);
    assert_eq!(w.offer(50, BEER), Answer::No);
}

#[test]
fn the_price_falls_and_stops_at_the_floor() {
    let w = world(true);
    for (seconds, price) in [
        (0, 50),
        (100, 40),
        (100, 30),
        (199, 11),
        (1, 10),
        (9_999, 10),
    ] {
        w.wait(seconds);
        assert_eq!(w.pilku.price(&w.owner), price);
    }
    let r = w
        .pilku
        .try_offer(&w.owner, &w.buyer, &9, &w.bytes(LEMONADE));
    assert_eq!(r, Err(Ok(Error::TooLow)));
}

#[test]
fn the_owner_can_take_an_ad_down() {
    let w = world(true);
    w.offer(50, LEMONADE);
    w.pilku.remove(&w.owner);
    assert_eq!(w.pilku.ad(&w.owner), None);
    assert_eq!(w.pilku.space(&w.owner).shown, None);
    assert_eq!(w.holds(), [950, 0, 50]);
}

#[test]
fn wrong_input_is_rejected() {
    let w = world(true);
    let other = Address::generate(&w.env);
    let bad = w.bytes(&LEMONADE[1..]);
    assert_eq!(
        w.pilku.try_offer(&w.owner, &w.buyer, &50, &bad),
        Err(Ok(Error::BadAd))
    );
    assert_eq!(w.pilku.try_look(&bad), Err(Ok(Error::BadAd)));
    assert_eq!(w.pilku.try_space(&other), Err(Ok(Error::NoSpace)));
    assert_eq!(w.pilku.try_install(&0, &bad), Err(Ok(Error::WrongModel)));
    assert_eq!(w.pilku.try_install(&3, &bad), Err(Ok(Error::WrongModel)));
    for (top, floor, fall) in [(5, 6, 9), (5, 0, 9), (5, 5, 0), (i128::MAX, 1, 9)] {
        let r = w.pilku.try_open(&other, &top, &floor, &fall, &true);
        assert_eq!(r, Err(Ok(Error::BadTerms)));
    }
    w.pilku.set_ai(&w.owner, &false);
    assert_eq!(
        w.pilku.try_offer(&w.owner, &w.buyer, &50, &bad),
        Err(Ok(Error::BadAd))
    );
}

#[test]
fn each_action_needs_its_own_signature() {
    let w = world(true);
    w.offer(50, COFFEE);
    w.env.set_auths(&[]);
    assert!(w.pilku.try_answer(&w.owner, &1, &true).is_err());
    assert!(w.pilku.try_withdraw(&w.owner, &1).is_err());
    assert!(w.pilku.try_remove(&w.owner).is_err());
    assert!(w.pilku.try_set_ai(&w.owner, &false).is_err());
    assert!(w.pilku.try_open(&w.owner, &5, &1, &9, &true).is_err());
    assert!(w
        .pilku
        .try_offer(&w.owner, &w.buyer, &50, &w.bytes(LEMONADE))
        .is_err());
    assert_eq!(w.holds(), [950, 50, 0]);
}

#[test]
fn a_call_does_not_renew_storage_that_is_fresh() {
    let w = world(true);
    let left = || {
        w.env.as_contract(&w.pilku.address, || {
            let key = Key::Space(w.owner.clone());
            w.env.storage().persistent().get_ttl(&key)
        })
    };
    assert_eq!(left(), KEEP);
    for (ledgers, expected) in [(1, KEEP - 1), (DAY, KEEP)] {
        let now = w.env.ledger().sequence();
        w.env.ledger().set_sequence_number(now + ledgers);
        w.pilku.set_ai(&w.owner, &false);
        assert_eq!(left(), expected);
    }
}

#[test]
fn the_payment_can_return_after_the_picture_is_gone() {
    let w = world(true);
    w.offer(50, COFFEE);
    let now = w.env.ledger().sequence();
    w.env.ledger().set_sequence_number(now + KEEP_AD + 1);
    assert_eq!(w.pilku.waiting_ad(&w.owner, &1), None);
    let r = w.pilku.try_answer(&w.owner, &1, &true);
    assert_eq!(r, Err(Ok(Error::Expired)));
    assert_eq!(w.holds(), [950, 50, 0]);
    w.pilku.withdraw(&w.owner, &1);
    assert_eq!(w.holds(), [1_000, 0, 0]);
}
