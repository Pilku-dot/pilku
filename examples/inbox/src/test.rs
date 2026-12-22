extern crate std;
use super::*;
use pilku::{Pilku as PilkuContract, PilkuClient as Teacher};
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::token::{StellarAssetClient, TokenClient};
use soroban_sdk::Vec;

const AI: &[u8] = include_bytes!("../../../model/general/ai.bin");
const LEMONADE: &[u8] = include_bytes!("../../../model/lemonade.rgb");
const BEER: &[u8] = include_bytes!("../../../model/beer.rgb");
const DAY_SECONDS: u64 = 86_400;

struct World {
    env: Env,
    inboxes: InboxesClient<'static>,
    money: TokenClient<'static>,
    owner: Address,
    sender: Address,
}

/// An owner who taught Pilku to accept lemonade and not beer, with an inbox of 100 for a day.
fn world() -> World {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_000);
    let (owner, sender) = (Address::generate(&env), Address::generate(&env));
    let token = env
        .register_stellar_asset_contract_v2(owner.clone())
        .address();
    let pilku = env.register(PilkuContract, (token.clone(),));
    let teacher = Teacher::new(&env, &pilku);
    let bytes = |part| Bytes::from_slice(&env, part);
    let hash = |part| env.crypto().sha256(&bytes(part)).to_bytes();
    teacher.add_rule(&pilku::Rule {
        author: owner.clone(),
        name: String::from_str(&env, "General"),
        low: i32::MIN,
        high: i32::MAX,
        hashes: Vec::from_iter(&env, AI.chunks(60_000).map(hash)),
    });
    for (i, part) in AI.chunks(60_000).enumerate() {
        teacher.install(&1, &(i as u32), &bytes(part));
    }
    let lesson = |picture, fits| pilku::Lesson {
        seen: teacher.see(&1, &bytes(picture)),
        fits,
    };
    let (yes, no) = (lesson(LEMONADE, true), lesson(BEER, false));
    let lessons = (0..10).map(|i| if i % 2 == 0 { yes.clone() } else { no.clone() });
    let name = String::from_str(&env, "Drinks");
    teacher.add_taste(&owner, &name, &1, &Vec::from_iter(&env, lessons));
    StellarAssetClient::new(&env, &token).mint(&owner, &100);
    let inboxes = InboxesClient::new(&env, &env.register(Inboxes, (pilku, token.clone())));
    assert_eq!(inboxes.open(&owner, &1, &100, &(1_000 + DAY_SECONDS)), 1);
    World {
        money: TokenClient::new(&env, &token),
        env,
        inboxes,
        owner,
        sender,
    }
}

impl World {
    fn send(&self, picture: &[u8]) -> Answer {
        let link = String::from_str(&self.env, "https://example.com/file");
        self.inboxes.send(
            &1,
            &self.sender,
            &Bytes::from_slice(&self.env, picture),
            &link,
        )
    }
    /// Money of the owner, the inbox and the sender.
    fn holds(&self) -> [i128; 3] {
        [&self.owner, &self.inboxes.address, &self.sender].map(|a| self.money.balance(a))
    }
}

#[test]
fn the_ai_filters_and_the_picked_sender_is_paid() {
    let w = world();
    assert_eq!(w.holds(), [0, 100, 0]);
    assert_eq!(w.send(BEER), Answer::No);
    assert_eq!(w.inboxes.inbox(&1).count, 0);
    assert_eq!(w.send(LEMONADE), Answer::Yes);
    assert_eq!(w.inboxes.sent(&1, &1).sender, w.sender);
    assert_eq!(w.inboxes.try_pick(&1, &2), Err(Ok(Error::NotFound)));
    w.inboxes.pick(&1, &1);
    assert_eq!(w.holds(), [0, 0, 100]);
    assert_eq!(w.inboxes.try_pick(&1, &1), Err(Ok(Error::Closed)));
    assert_eq!(w.inboxes.try_close(&1), Err(Ok(Error::Closed)));
}

#[test]
fn the_reward_only_returns_after_the_promised_time() {
    let w = world();
    assert_eq!(w.inboxes.try_close(&1), Err(Ok(Error::TooEarly)));
    w.env.ledger().set_timestamp(1_000 + DAY_SECONDS);
    w.inboxes.close(&1);
    assert_eq!(w.holds(), [100, 0, 0]);
}

#[test]
fn only_the_owner_picks_or_closes() {
    let w = world();
    w.send(LEMONADE);
    w.env.ledger().set_timestamp(1_000 + DAY_SECONDS);
    w.env.set_auths(&[]);
    assert!(w.inboxes.try_pick(&1, &1).is_err());
    assert!(w.inboxes.try_close(&1).is_err());
    let until = 1_001 + DAY_SECONDS;
    assert!(w.inboxes.try_open(&w.owner, &1, &1, &until).is_err());
    assert_eq!(w.holds(), [0, 100, 0]);
}

#[test]
fn bad_terms_are_rejected() {
    let w = world();
    for (reward, until) in [(0, 2_000), (1, 1_000), (1, 1_001 + LONGEST)] {
        let r = w.inboxes.try_open(&w.owner, &1, &reward, &until);
        assert_eq!(r, Err(Ok(Error::BadTerms)));
    }
}
