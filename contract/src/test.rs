extern crate std;
use super::*;
use soroban_sdk::testutils::storage::Persistent;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use std::borrow::ToOwned;

const MODEL: &[u8] = include_bytes!("../../model/model.bin");
const LEMONADE: &[u8] = include_bytes!("../../model/lemonade.rgb");
const BEER: &[u8] = include_bytes!("../../model/beer.rgb");
const COFFEE: &[u8] = include_bytes!("../../model/coffee.rgb");

const LINK: &str = "https://example.com/shop";
/// The limits of the first rule, "No alcohol". The same as in tools/deploy.sh.
const LOW: i32 = -56_669;
const HIGH: i32 = 12_390;

struct World {
    env: Env,
    pilku: PilkuClient<'static>,
    money: TokenClient<'static>,
    owner: Address,
    buyer: Address,
}

fn no_alcohol(env: &Env) -> Rule {
    let hash = |part| {
        env.crypto()
            .sha256(&Bytes::from_slice(env, part))
            .to_bytes()
    };
    Rule {
        name: String::from_str(env, "No alcohol"),
        low: LOW,
        high: HIGH,
        hashes: Vec::from_iter(env, MODEL.chunks(PART).map(hash)),
    }
}

fn terms(env: &Env, rule: u32) -> Terms {
    let name = String::from_str(env, "Craft Corner");
    Terms {
        name,
        top: 50,
        floor: 10,
        fall: 400,
        hold: 0,
        rule,
    }
}

/// A space that falls from 50 to 10 in 400 seconds, and an advertiser with 1,000.
fn world(ai: bool) -> World {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let issuer = Address::generate(&env);
    let token = env.register_stellar_asset_contract_v2(issuer).address();
    let pilku = PilkuClient::new(&env, &env.register(Pilku, (token.clone(),)));
    assert_eq!(pilku.add_rule(&no_alcohol(&env)), 1);
    for (i, part) in MODEL.chunks(PART).enumerate() {
        pilku.install(&1, &(i as u32), &Bytes::from_slice(&env, part));
    }
    let (owner, buyer) = (Address::generate(&env), Address::generate(&env));
    StellarAssetClient::new(&env, &token).mint(&buyer, &1_000);
    pilku.open(&owner, &terms(&env, ai as u32));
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
        self.try_offer(pay, &self.bytes(ad), LINK).unwrap()
    }
    fn try_offer(&self, pay: i128, ad: &Bytes, link: &str) -> Result<Answer, Error> {
        let link = String::from_str(&self.env, link);
        let r = self
            .pilku
            .try_offer(&self.owner, &self.buyer, &pay, ad, &link);
        r.map(|answer| answer.unwrap()).map_err(|e| e.unwrap())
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
fn the_owner_can_accept_a_payment_below_the_price() {
    let w = world(true);
    w.wait(300);
    w.offer(50, COFFEE);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    assert_eq!(w.pilku.price(&w.owner), 50);
    w.pilku.answer(&w.owner, &1, &true);
    assert_eq!(w.pilku.ad(&w.owner), Some(w.bytes(COFFEE)));
    assert_eq!(w.holds(), [960, 0, 40]);
}

#[test]
fn without_ai_the_owner_decides_on_every_ad() {
    let w = world(false);
    assert_eq!(w.offer(50, LEMONADE), Answer::NotSure);
    assert_eq!(w.offer(50, BEER), Answer::NotSure);
    w.pilku.set_rule(&w.owner, &1);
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
    let r = w.try_offer(9, &w.bytes(LEMONADE), LINK);
    assert_eq!(r, Err(Error::TooLow));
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
    assert_eq!(w.try_offer(50, &bad, LINK), Err(Error::BadAd));
    assert_eq!(w.pilku.try_look(&1, &bad), Err(Ok(Error::BadAd)));
    assert_eq!(w.pilku.try_space(&other), Err(Ok(Error::NoSpace)));
    assert_eq!(
        w.pilku.try_install(&1, &0, &bad),
        Err(Ok(Error::WrongModel))
    );
    assert_eq!(
        w.pilku.try_install(&1, &3, &bad),
        Err(Ok(Error::WrongModel))
    );
    let good = terms(&w.env, 1);
    let long = String::from_str(&w.env, &"a".repeat(61));
    for bad in [
        Terms {
            floor: 51,
            ..good.clone()
        },
        Terms {
            floor: 0,
            ..good.clone()
        },
        Terms {
            fall: 0,
            ..good.clone()
        },
        Terms {
            top: i128::MAX,
            ..good.clone()
        },
        Terms {
            hold: LONGEST_HOLD + 1,
            ..good.clone()
        },
        Terms {
            name: String::from_str(&w.env, ""),
            ..good.clone()
        },
        Terms {
            name: long,
            ..good.clone()
        },
    ] {
        assert_eq!(w.pilku.try_open(&other, &bad), Err(Ok(Error::BadTerms)));
    }
    w.pilku.set_rule(&w.owner, &0);
    assert_eq!(w.try_offer(50, &bad, LINK), Err(Error::BadAd));
}

#[test]
fn each_action_needs_its_own_signature() {
    let w = world(true);
    w.offer(50, COFFEE);
    w.env.set_auths(&[]);
    assert!(w.pilku.try_answer(&w.owner, &1, &true).is_err());
    assert!(w.pilku.try_withdraw(&w.owner, &1).is_err());
    assert!(w.pilku.try_remove(&w.owner).is_err());
    assert!(w.pilku.try_set_rule(&w.owner, &0).is_err());
    assert!(w.pilku.try_open(&w.owner, &terms(&w.env, 1)).is_err());
    let (ad, link) = (w.bytes(LEMONADE), String::from_str(&w.env, LINK));
    let r = w.pilku.try_offer(&w.owner, &w.buyer, &50, &ad, &link);
    assert!(r.is_err());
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
        w.pilku.set_rule(&w.owner, &0);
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

#[test]
fn an_ad_keeps_its_guaranteed_time() {
    let w = world(true);
    let held = Terms {
        hold: 3_600,
        ..terms(&w.env, 1)
    };
    w.offer(50, COFFEE);
    w.pilku.open(&w.owner, &held);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    w.wait(3_599);
    let r = w.try_offer(50, &w.bytes(LEMONADE), LINK);
    assert_eq!(r, Err(Error::Busy));
    let r = w.pilku.try_answer(&w.owner, &1, &true);
    assert_eq!(r, Err(Ok(Error::Busy)));
    // New terms don't shorten the time that was sold. The price waits too.
    w.pilku.open(&w.owner, &terms(&w.env, 1));
    let r = w.try_offer(50, &w.bytes(LEMONADE), LINK);
    assert_eq!(r, Err(Error::Busy));
    assert_eq!(w.pilku.price(&w.owner), 50);
    w.wait(101);
    assert_eq!(w.pilku.price(&w.owner), 40);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
}

#[test]
fn taking_an_ad_down_frees_the_space() {
    let w = world(true);
    w.pilku.open(
        &w.owner,
        &Terms {
            hold: 3_600,
            ..terms(&w.env, 1)
        },
    );
    w.offer(50, LEMONADE);
    w.pilku.remove(&w.owner);
    assert_eq!(w.pilku.link(&w.owner), None);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
}

#[test]
fn an_ad_brings_its_link() {
    let w = world(true);
    let ad = w.bytes(LEMONADE);
    for bad in [
        "",
        "http://example.com",
        "javascript:alert(1)",
        " https://a.b",
    ] {
        assert_eq!(w.try_offer(50, &ad, bad), Err(Error::BadLink));
    }
    let long = "https://".to_owned() + &"a".repeat(193);
    assert_eq!(w.try_offer(50, &ad, &long), Err(Error::BadLink));
    assert_eq!(w.try_offer(50, &ad, &long[..200]), Ok(Answer::Yes));
    w.offer(50, COFFEE);
    let link = String::from_str(&w.env, LINK);
    assert_eq!(w.pilku.waiting(&w.owner, &1).link, link);
    w.pilku.answer(&w.owner, &1, &true);
    assert_eq!(w.pilku.link(&w.owner), Some(link));
}

/// The opposite rule: the same AI with its last layer turned around, so it only wants what
/// "No alcohol" refuses. It shows that a rule is only data.
#[test]
fn a_space_can_use_another_ai() {
    let w = world(true);
    let mut numbers = MODEL.to_vec();
    let last = MODEL_BYTES - 192 - 4;
    let bias = i32::from_le_bytes(numbers[last..last + 4].try_into().unwrap());
    numbers[last..last + 4].copy_from_slice(&(-bias).to_le_bytes());
    for n in &mut numbers[last + 4..] {
        *n = (*n as i8).wrapping_neg() as u8;
    }
    let hash = |part| w.env.crypto().sha256(&w.bytes(part)).to_bytes();
    let rule = Rule {
        name: String::from_str(&w.env, "Only alcohol"),
        low: -HIGH,
        high: -LOW,
        hashes: Vec::from_iter(&w.env, numbers.chunks(PART).map(hash)),
    };
    assert_eq!(w.pilku.add_rule(&rule), 2);
    w.pilku.set_rule(&w.owner, &2);
    let r = w.try_offer(50, &w.bytes(BEER), LINK);
    assert_eq!(r, Err(Error::NoRule), "its AI is not complete yet");
    for (i, part) in numbers.chunks(PART).enumerate() {
        w.pilku.install(&2, &(i as u32), &w.bytes(part));
    }
    assert_eq!(w.offer(50, LEMONADE), Answer::No);
    assert_eq!(w.offer(50, BEER), Answer::Yes);
    // The first rule is untouched.
    assert_eq!(w.pilku.look(&1, &w.bytes(BEER)).0, Answer::No);
}

#[test]
fn a_rule_must_exist_and_be_complete() {
    let w = world(true);
    let r = w.pilku.try_open(&w.owner, &terms(&w.env, 7));
    assert_eq!(r, Err(Ok(Error::NoRule)));
    assert_eq!(w.pilku.try_set_rule(&w.owner, &7), Err(Ok(Error::NoRule)));
    let good = no_alcohol(&w.env);
    for bad in [
        Rule {
            low: 1,
            high: 0,
            ..good.clone()
        },
        Rule {
            hashes: Vec::new(&w.env),
            ..good.clone()
        },
        Rule {
            name: String::from_str(&w.env, ""),
            ..good
        },
    ] {
        assert_eq!(w.pilku.try_add_rule(&bad), Err(Ok(Error::BadTerms)));
    }
}
