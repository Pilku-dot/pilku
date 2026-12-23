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

fn no_alcohol(env: &Env, author: &Address) -> Rule {
    let hash = |part| {
        env.crypto()
            .sha256(&Bytes::from_slice(env, part))
            .to_bytes()
    };
    Rule {
        author: author.clone(),
        name: String::from_str(env, "No alcohol"),
        low: LOW,
        high: HIGH,
        hashes: Vec::from_iter(env, MODEL.chunks(PART).map(hash)),
    }
}

fn terms(env: &Env, judge: Judge) -> Terms {
    let name = String::from_str(env, "Craft Corner");
    Terms {
        name,
        top: 50,
        floor: 10,
        fall: 400,
        hold: 0,
        judge,
        listed: false,
    }
}

/// A space that falls from 50 to 10 in 400 seconds, and an advertiser with 1,000.
fn world(ai: bool) -> World {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let issuer = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(issuer.clone())
        .address();
    let pilku = PilkuClient::new(&env, &env.register(Pilku, (token.clone(),)));
    assert_eq!(pilku.add_rule(&no_alcohol(&env, &issuer)), 1);
    for (i, part) in MODEL.chunks(PART).enumerate() {
        pilku.install(&1, &(i as u32), &Bytes::from_slice(&env, part));
    }
    let (owner, buyer) = (Address::generate(&env), Address::generate(&env));
    StellarAssetClient::new(&env, &token).mint(&buyer, &1_000);
    let judge = if ai { Judge::Rule(1) } else { Judge::Owner };
    assert_eq!(pilku.open(&owner, &terms(&env, judge)), 1);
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
            .try_offer(&self.owner, &1, &self.buyer, &pay, ad, &link);
        r.map(|answer| answer.unwrap()).map_err(|e| e.unwrap())
    }
    fn bytes(&self, ad: &[u8]) -> Bytes {
        Bytes::from_slice(&self.env, ad)
    }
    /// Money of the advertiser, the contract and the owner.
    fn holds(&self) -> [i128; 3] {
        [&self.buyer, &self.pilku.address, &self.owner].map(|a| self.money.balance(a))
    }
    fn shows(&self, ad: &[u8]) -> bool {
        self.pilku.ad(&self.owner, &1).map(|up| up.picture) == Some(self.fingerprint(ad))
    }
    fn fingerprint(&self, ad: &[u8]) -> BytesN<32> {
        self.env.crypto().sha256(&self.bytes(ad)).to_bytes()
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
    assert!(w.shows(LEMONADE));
    assert_eq!(w.pilku.space(&w.owner, &1).shown, Some(w.buyer.clone()));
    assert_eq!(w.pilku.price(&w.owner, &1), 50);
}

#[test]
fn beer_is_refused_and_nobody_pays() {
    let w = world(true);
    assert_eq!(w.offer(50, BEER), Answer::No);
    assert_eq!(w.holds(), [1_000, 0, 0]);
    assert_eq!(w.pilku.ad(&w.owner, &1), None);
    assert_eq!(w.pilku.space(&w.owner, &1).count, 0);
}

#[test]
fn not_sure_wins_nothing_until_the_owner_says_yes() {
    let w = world(true);
    assert_eq!(w.offer(60, COFFEE), Answer::NotSure);
    assert_eq!(w.holds(), [950, 50, 0]);
    assert_eq!(w.pilku.ad(&w.owner, &1), None);
    let ad = w.pilku.waiting(&w.owner, &1, &1).ad;
    assert_eq!(ad.picture, w.fingerprint(COFFEE));
    w.pilku.accept(&w.owner, &1, &1, &w.bytes(COFFEE));
    assert_eq!(w.holds(), [950, 0, 50]);
    assert!(w.shows(COFFEE));
    assert_eq!(
        w.pilku.try_accept(&w.owner, &1, &1, &w.bytes(COFFEE)),
        Err(Ok(Error::NotWaiting))
    );
}

#[test]
fn the_payment_returns_if_the_owner_says_no_or_the_advertiser_leaves() {
    let w = world(true);
    w.offer(50, COFFEE);
    w.offer(50, COFFEE);
    assert_eq!(w.holds(), [900, 100, 0]);
    w.pilku.decline(&w.owner, &1, &1);
    w.pilku.withdraw(&w.owner, &1, &2);
    assert_eq!(w.holds(), [1_000, 0, 0]);
    assert!(w.pilku.try_waiting(&w.owner, &1, &1).is_err());
    assert_eq!(
        w.pilku.try_withdraw(&w.owner, &1, &2),
        Err(Ok(Error::NotWaiting))
    );
}

#[test]
fn the_owner_can_accept_a_payment_below_the_price() {
    let w = world(true);
    w.wait(300);
    w.offer(50, COFFEE);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    assert_eq!(w.pilku.price(&w.owner, &1), 50);
    w.pilku.accept(&w.owner, &1, &1, &w.bytes(COFFEE));
    assert!(w.shows(COFFEE));
    assert_eq!(w.holds(), [960, 0, 40]);
}

#[test]
fn without_ai_the_owner_decides_on_every_ad() {
    let w = world(false);
    assert_eq!(w.offer(50, LEMONADE), Answer::NotSure);
    assert_eq!(w.offer(50, BEER), Answer::NotSure);
    w.pilku.set_judge(&w.owner, &1, &Judge::Rule(1));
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
        assert_eq!(w.pilku.price(&w.owner, &1), price);
    }
    let r = w.try_offer(9, &w.bytes(LEMONADE), LINK);
    assert_eq!(r, Err(Error::TooLow));
}

#[test]
fn the_owner_can_take_an_ad_down() {
    let w = world(true);
    w.offer(50, LEMONADE);
    w.pilku.remove(&w.owner, &1);
    assert_eq!(w.pilku.ad(&w.owner, &1), None);
    assert_eq!(w.pilku.space(&w.owner, &1).shown, None);
    assert_eq!(w.holds(), [950, 0, 50]);
}

#[test]
fn wrong_input_is_rejected() {
    let w = world(true);
    let other = Address::generate(&w.env);
    let bad = w.bytes(&LEMONADE[1..]);
    assert_eq!(w.try_offer(50, &bad, LINK), Err(Error::BadAd));
    assert_eq!(w.pilku.try_look(&1, &bad), Err(Ok(Error::BadAd)));
    assert_eq!(w.pilku.try_space(&other, &1), Err(Ok(Error::NoSpace)));
    assert_eq!(
        w.pilku.try_install(&1, &0, &bad),
        Err(Ok(Error::WrongModel))
    );
    assert_eq!(
        w.pilku.try_install(&1, &3, &bad),
        Err(Ok(Error::WrongModel))
    );
    let good = terms(&w.env, Judge::Rule(1));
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
    w.pilku.set_judge(&w.owner, &1, &Judge::Owner);
    assert_eq!(w.try_offer(50, &bad, LINK), Err(Error::BadAd));
}

#[test]
fn each_action_needs_its_own_signature() {
    let w = world(true);
    w.offer(50, COFFEE);
    w.env.set_auths(&[]);
    let coffee = w.bytes(COFFEE);
    assert!(w.pilku.try_accept(&w.owner, &1, &1, &coffee).is_err());
    assert!(w.pilku.try_decline(&w.owner, &1, &1).is_err());
    assert!(w.pilku.try_withdraw(&w.owner, &1, &1).is_err());
    assert!(w.pilku.try_remove(&w.owner, &1).is_err());
    assert!(w.pilku.try_set_judge(&w.owner, &1, &Judge::Owner).is_err());
    assert!(w
        .pilku
        .try_open(&w.owner, &terms(&w.env, Judge::Rule(1)))
        .is_err());
    let (ad, link) = (w.bytes(LEMONADE), String::from_str(&w.env, LINK));
    let r = w.pilku.try_offer(&w.owner, &1, &w.buyer, &50, &ad, &link);
    assert!(r.is_err());
    assert_eq!(w.holds(), [950, 50, 0]);
}

#[test]
fn a_call_does_not_renew_storage_that_is_fresh() {
    let w = world(true);
    let left = || {
        w.env.as_contract(&w.pilku.address, || {
            let key = Key::Space(w.owner.clone(), 1);
            w.env.storage().persistent().get_ttl(&key)
        })
    };
    assert_eq!(left(), KEEP);
    for (ledgers, expected) in [(1, KEEP - 1), (DAY, KEEP)] {
        let now = w.env.ledger().sequence();
        w.env.ledger().set_sequence_number(now + ledgers);
        w.pilku.set_judge(&w.owner, &1, &Judge::Owner);
        assert_eq!(left(), expected);
    }
}

#[test]
fn the_owner_says_yes_to_the_same_picture_and_it_gets_a_new_week() {
    let w = world(true);
    w.offer(50, COFFEE);
    let offered = w.pilku.waiting(&w.owner, &1, &1).ad.ledger;
    w.env.ledger().set_sequence_number(offered + 6 * DAY);
    let r = w.pilku.try_accept(&w.owner, &1, &1, &w.bytes(BEER));
    assert_eq!(r, Err(Ok(Error::OtherPicture)));
    assert_eq!(w.holds(), [950, 50, 0]);
    w.pilku.accept(&w.owner, &1, &1, &w.bytes(COFFEE));
    let up = w.pilku.ad(&w.owner, &1).unwrap();
    assert_eq!(up.ledger, offered + 6 * DAY);
    assert_eq!(up.picture, w.fingerprint(COFFEE));
    w.env.ledger().set_sequence_number(up.ledger + KEEP_AD);
    assert!(w.shows(COFFEE));
    w.env.ledger().set_sequence_number(up.ledger + KEEP_AD + 1);
    assert_eq!(w.pilku.ad(&w.owner, &1), None);
}

#[test]
fn the_payment_can_return_after_a_week() {
    let w = world(true);
    w.offer(50, COFFEE);
    let now = w.env.ledger().sequence();
    w.env.ledger().set_sequence_number(now + KEEP_AD + 1);
    w.pilku.withdraw(&w.owner, &1, &1);
    assert_eq!(w.holds(), [1_000, 0, 0]);
}

#[test]
fn an_ad_keeps_its_guaranteed_time() {
    let w = world(true);
    let held = Terms {
        hold: 3_600,
        ..terms(&w.env, Judge::Rule(1))
    };
    w.offer(50, COFFEE);
    w.pilku.change(&w.owner, &1, &held);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    w.wait(3_599);
    let r = w.try_offer(50, &w.bytes(LEMONADE), LINK);
    assert_eq!(r, Err(Error::Busy));
    let r = w.pilku.try_accept(&w.owner, &1, &1, &w.bytes(COFFEE));
    assert_eq!(r, Err(Ok(Error::Busy)));
    // New terms don't shorten the time that was sold. The price waits too.
    w.pilku.change(&w.owner, &1, &terms(&w.env, Judge::Rule(1)));
    let r = w.try_offer(50, &w.bytes(LEMONADE), LINK);
    assert_eq!(r, Err(Error::Busy));
    assert_eq!(w.pilku.price(&w.owner, &1), 50);
    w.wait(101);
    assert_eq!(w.pilku.price(&w.owner, &1), 40);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
}

#[test]
fn taking_an_ad_down_frees_the_space() {
    let w = world(true);
    w.pilku.change(
        &w.owner,
        &1,
        &Terms {
            hold: 3_600,
            ..terms(&w.env, Judge::Rule(1))
        },
    );
    w.offer(50, LEMONADE);
    w.pilku.remove(&w.owner, &1);
    assert_eq!(w.pilku.ad(&w.owner, &1), None);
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
    assert_eq!(w.try_offer(50, &ad, "https://"), Ok(Answer::Yes)); // The pages use it for "no website".
    assert_eq!(w.try_offer(50, &ad, &long[..200]), Ok(Answer::Yes));
    w.offer(50, COFFEE);
    let link = String::from_str(&w.env, LINK);
    assert_eq!(w.pilku.waiting(&w.owner, &1, &1).ad.link, link);
    w.pilku.accept(&w.owner, &1, &1, &w.bytes(COFFEE));
    assert_eq!(w.pilku.ad(&w.owner, &1).unwrap().link, link);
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
        author: w.buyer.clone(),
        name: String::from_str(&w.env, "Only alcohol"),
        low: -HIGH,
        high: -LOW,
        hashes: Vec::from_iter(&w.env, numbers.chunks(PART).map(hash)),
    };
    assert_eq!(w.pilku.add_rule(&rule), 2);
    w.pilku.set_judge(&w.owner, &1, &Judge::Rule(2));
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
    let r = w.pilku.try_open(&w.owner, &terms(&w.env, Judge::Rule(7)));
    assert_eq!(r, Err(Ok(Error::NoRule)));
    assert_eq!(
        w.pilku.try_set_judge(&w.owner, &1, &Judge::Rule(7)),
        Err(Ok(Error::NoRule))
    );
    let good = no_alcohol(&w.env, &w.owner);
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

const GENERAL: &[u8] = include_bytes!("../../model/general/ai.bin");

impl World {
    /// Rule 2 is the AI that owners teach. By itself it never decides.
    fn with_general(self) -> Self {
        let hash = |part| self.env.crypto().sha256(&self.bytes(part)).to_bytes();
        let rule = Rule {
            author: self.owner.clone(),
            name: String::from_str(&self.env, "General"),
            low: i32::MIN,
            high: i32::MAX,
            hashes: Vec::from_iter(&self.env, GENERAL.chunks(PART).map(hash)),
        };
        assert_eq!(self.pilku.add_rule(&rule), 2);
        for (i, part) in GENERAL.chunks(PART).enumerate() {
            self.pilku.install(&2, &(i as u32), &self.bytes(part));
        }
        assert_eq!(self.start("Drinks"), 1);
        self.judge(Judge::Taste(1));
        self
    }
    /// Starts a taste with no lessons.
    fn start(&self, name: &str) -> u32 {
        let name = String::from_str(&self.env, name);
        self.pilku
            .add_taste(&self.owner, &name, &2, &Vec::new(&self.env))
    }
    fn judge(&self, judge: Judge) {
        self.pilku.set_judge(&self.owner, &1, &judge);
    }
    fn lesson(&self, picture: &[u8], fits: bool) -> Lesson {
        let seen = self.pilku.see(&2, &self.bytes(picture));
        Lesson { seen, fits }
    }
    fn teach(&self, picture: &[u8], fits: bool, times: usize) {
        let lesson = self.lesson(picture, fits);
        let lessons = Vec::from_iter(&self.env, std::iter::repeat_n(lesson, times));
        self.pilku.teach(&self.owner, &1, &lessons);
    }
    fn ask(&self, picture: &[u8]) -> Answer {
        self.pilku.ask(&self.owner, &1, &self.bytes(picture)).0
    }
    fn lessons(&self) -> [u32; 2] {
        let taste = self.pilku.taste(&self.owner, &1);
        [taste.fits.count, taste.other.count]
    }
}

#[test]
fn an_owner_teaches_what_fits() {
    let w = world(true).with_general();
    assert_eq!(w.ask(LEMONADE), Answer::NotSure);
    w.teach(BEER, true, 5);
    w.teach(LEMONADE, false, 4);
    assert_eq!(w.ask(BEER), Answer::NotSure, "one lesson is missing");
    w.teach(LEMONADE, false, 1);
    assert_eq!(w.offer(50, LEMONADE), Answer::No);
    assert_eq!(w.offer(50, BEER), Answer::Yes);
    // Another owner has no taste, and the first rule is untouched.
    let picture = w.bytes(BEER);
    let other = Address::generate(&w.env);
    let r = w.pilku.try_ask(&other, &1, &picture);
    assert_eq!(r, Err(Ok(Error::NoTaste)));
    assert_eq!(w.pilku.look(&1, &picture).0, Answer::No);
    assert_eq!(w.pilku.look(&2, &picture).0, Answer::NotSure);
}

#[test]
fn the_owners_answers_are_lessons() {
    let w = world(true).with_general();
    for n in 1..=5 {
        assert_eq!(w.offer(50, LEMONADE), Answer::NotSure);
        w.pilku.accept(&w.owner, &1, &n, &w.bytes(LEMONADE));
    }
    assert_eq!(w.lessons(), [5, 0]);
    for n in 6..=10 {
        assert_eq!(w.offer(50, BEER), Answer::NotSure);
        w.pilku.decline(&w.owner, &1, &n);
    }
    assert_eq!(w.lessons(), [5, 5]);
    assert_eq!(w.offer(50, BEER), Answer::No);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    // If a rule looked at the ad, the answer teaches nothing.
    w.pilku.set_judge(&w.owner, &1, &Judge::Rule(2));
    assert_eq!(w.offer(50, BEER), Answer::NotSure);
    w.pilku.accept(&w.owner, &1, &11, &w.bytes(BEER));
    assert_eq!(w.lessons(), [5, 5]);
}

#[test]
fn offers_keep_what_the_owner_taught() {
    let w = world(true).with_general();
    w.teach(LEMONADE, true, 5);
    w.teach(BEER, false, 5);
    let now = w.env.ledger().sequence();
    w.env.ledger().set_sequence_number(now + 2 * DAY);
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    let left = w.env.as_contract(&w.pilku.address, || {
        let key = Key::Taste(w.owner.clone(), 1);
        w.env.storage().persistent().get_ttl(&key)
    });
    assert_eq!(left, KEEP);
}

#[test]
fn only_the_owner_teaches_and_only_an_ai_learns() {
    let w = world(true).with_general();
    let lessons = vec![&w.env, w.lesson(BEER, true)];
    let name = String::from_str(&w.env, "Drinks");
    let r = w.pilku.try_add_taste(&w.owner, &name, &7, &lessons);
    assert_eq!(r, Err(Ok(Error::NoRule)));
    let empty = String::from_str(&w.env, "");
    let r = w.pilku.try_add_taste(&w.owner, &empty, &2, &lessons);
    assert_eq!(r, Err(Ok(Error::BadTerms)));
    let r = w.pilku.try_teach(&w.owner, &7, &lessons);
    assert_eq!(r, Err(Ok(Error::NoTaste)));
    let r = w.pilku.try_see(&2, &w.bytes(&BEER[1..]));
    assert_eq!(r, Err(Ok(Error::BadAd)));
    w.env.set_auths(&[]);
    let r = w.pilku.try_add_taste(&w.owner, &name, &2, &lessons);
    assert!(r.is_err());
    assert!(w.pilku.try_teach(&w.owner, &1, &lessons).is_err());
    assert!(w.pilku.try_forget(&w.owner, &1).is_err());
    assert_eq!(w.lessons(), [0, 0]);
    assert_eq!(w.pilku.tastes(&w.owner), 1);
}

#[test]
fn an_account_can_have_many_spaces() {
    let w = world(true);
    let second = Terms {
        name: String::from_str(&w.env, "Garden Notes"),
        top: 80,
        ..terms(&w.env, Judge::Owner)
    };
    assert_eq!(w.pilku.open(&w.owner, &second), 2);
    assert_eq!(w.pilku.spaces(&w.owner), 2);
    // The same picture: one space's AI says yes, the other space waits for its owner.
    let (ad, link) = (w.bytes(LEMONADE), String::from_str(&w.env, LINK));
    let pay = |space: u32, amount: i128| {
        w.pilku
            .offer(&w.owner, &space, &w.buyer, &amount, &ad, &link)
    };
    assert_eq!(pay(1, 50), Answer::Yes);
    assert_eq!(pay(2, 80), Answer::NotSure);
    assert_eq!(w.holds(), [870, 80, 50]);
    assert_eq!(w.pilku.ad(&w.owner, &2), None);
    // Each space numbers its own ads.
    let r = w.pilku.try_accept(&w.owner, &1, &1, &ad);
    assert_eq!(r, Err(Ok(Error::NotWaiting)));
    w.pilku.accept(&w.owner, &2, &1, &ad);
    w.pilku.remove(&w.owner, &1);
    assert_eq!(w.pilku.ad(&w.owner, &1), None);
    assert!(w.pilku.ad(&w.owner, &2).is_some());
    // Changing one leaves the other as it was, and only an open space can change.
    w.pilku.change(&w.owner, &1, &terms(&w.env, Judge::Owner));
    assert_eq!(w.pilku.space(&w.owner, &2).terms, second);
    let r = w.pilku.try_change(&w.owner, &3, &second);
    assert_eq!(r, Err(Ok(Error::NoSpace)));
    assert_eq!(w.pilku.spaces(&w.buyer), 0);
}

#[test]
fn spaces_are_in_a_list_if_their_owner_wants() {
    let w = world(true);
    assert_eq!(w.pilku.listings(), 0);
    let hidden = terms(&w.env, Judge::Owner);
    let listed = Terms {
        listed: true,
        ..hidden.clone()
    };
    // Spaces of different owners share the list.
    assert_eq!(w.pilku.open(&w.buyer, &listed), 1);
    assert_eq!(w.pilku.open(&w.owner, &hidden), 2);
    w.pilku.change(&w.owner, &2, &listed);
    let line = |owner: &Address, space| {
        let owner = owner.clone();
        Some(Listing { owner, space })
    };
    assert_eq!(w.pilku.listing(&1), line(&w.buyer, 1));
    assert_eq!(w.pilku.listing(&2), line(&w.owner, 2));
    // Hiding a space and showing it again doesn't repeat it.
    w.pilku.change(&w.owner, &2, &hidden);
    assert!(!w.pilku.space(&w.owner, &2).terms.listed);
    w.pilku.change(&w.owner, &2, &listed);
    assert_eq!(w.pilku.listings(), 2);
    assert_eq!(w.pilku.listing(&3), None);
}

#[test]
fn an_owner_can_have_many_tastes() {
    let w = world(true).with_general();
    let lessons = |fits, other| {
        let five = |picture, fits| std::iter::repeat_n(w.lesson(picture, fits), 5);
        Vec::from_iter(&w.env, five(fits, true).chain(five(other, false)))
    };
    let name = |text| String::from_str(&w.env, text);
    let first = lessons(LEMONADE, BEER);
    let second = lessons(BEER, LEMONADE);
    let fresh = w.pilku.add_taste(&w.owner, &name("Fresh"), &2, &first);
    let bar = w.pilku.add_taste(&w.owner, &name("Bar"), &2, &second);
    assert_eq!((fresh, bar), (2, 3));
    assert_eq!(w.pilku.taste(&w.owner, &bar).name, name("Bar"));
    w.judge(Judge::Taste(fresh));
    assert_eq!(w.offer(50, LEMONADE), Answer::Yes);
    w.judge(Judge::Taste(bar));
    assert_eq!(w.offer(50, LEMONADE), Answer::No);
    // The first one learned nothing from them, and nobody can use another account's.
    assert_eq!(w.lessons(), [0, 0]);
    let r = w
        .pilku
        .try_open(&w.buyer, &terms(&w.env, Judge::Taste(bar)));
    assert_eq!(r, Err(Ok(Error::NoTaste)));
}

#[test]
fn an_answer_teaches_the_taste_that_looked() {
    let w = world(true).with_general();
    assert_eq!(w.offer(50, LEMONADE), Answer::NotSure);
    let other = w.start("Other");
    w.judge(Judge::Taste(other));
    w.pilku.accept(&w.owner, &1, &1, &w.bytes(LEMONADE));
    assert_eq!(w.lessons(), [1, 0]);
    assert_eq!(w.pilku.taste(&w.owner, &other).fits.count, 0);
}

#[test]
fn a_deleted_taste_leaves_the_owner_deciding() {
    let w = world(true).with_general();
    w.teach(LEMONADE, true, 5);
    w.teach(BEER, false, 5);
    assert_eq!(w.offer(50, COFFEE), Answer::NotSure);
    w.pilku.forget(&w.owner, &1);
    assert_eq!(w.offer(50, LEMONADE), Answer::NotSure);
    assert_eq!(w.offer(50, BEER), Answer::NotSure);
    // Answers and refunds still work, and its number isn't used again.
    w.pilku.accept(&w.owner, &1, &1, &w.bytes(COFFEE));
    w.pilku.decline(&w.owner, &1, &2);
    w.pilku.withdraw(&w.owner, &1, &3);
    assert_eq!(w.holds(), [950, 0, 50]);
    assert_eq!(w.start("New"), 2);
    let r = w.pilku.try_taste(&w.owner, &1);
    assert_eq!(r, Err(Ok(Error::NoTaste)));
    let r = w.pilku.try_set_judge(&w.owner, &1, &Judge::Taste(1));
    assert_eq!(r, Err(Ok(Error::NoTaste)));
}

#[test]
fn a_rule_says_who_added_it() {
    let w = world(true);
    let rule = no_alcohol(&w.env, &w.buyer);
    assert_eq!(w.pilku.add_rule(&rule), 2);
    assert_eq!(w.pilku.rule(&2).author, w.buyer);
    w.env.set_auths(&[]);
    assert!(w.pilku.try_add_rule(&rule).is_err());
}
