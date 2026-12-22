//! Pilku: ad spaces for websites, where the contract looks at each ad before it goes up.
//!
//! 1. A website's owner opens a space and chooses a rule, such as "No alcohol".
//! 2. An advertiser offers a picture, a link and a payment. The contract runs the rule's
//!    small AI on the picture.
//! 3. The picture is fine: the owner is paid and the ad goes up. It breaks the rule:
//!    refused, nobody pays.
//! 4. Not sure: the payment waits here until the owner says yes or no, or the advertiser
//!    takes it back.
//!
//! All websites share this contract, and share each AI. A new rule is new data, not new code.
#![no_std]

mod model;
#[cfg(test)]
mod test;

use model::{score, AD_BYTES, MODEL_BYTES, PART, PARTS};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes,
    BytesN, Env, String, Vec,
};

/// Storage is rented by the ledger. One day, at one ledger every 5 seconds.
const DAY: u32 = 17_280;
const KEEP: u32 = 30 * DAY;
/// Pictures use cheaper storage that the ledger deletes when the time ends.
const KEEP_AD: u32 = 7 * DAY;
/// The longest time an ad can be guaranteed, in seconds. Shorter than its picture is kept.
const LONGEST_HOLD: u64 = 5 * 24 * 60 * 60;
const LONGEST_NAME: u32 = 60;
const LONGEST_LINK: usize = 200;

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// These are not the numbers this rule's AI was registered with.
    WrongModel = 1,
    /// This account has no ad space.
    NoSpace = 2,
    /// The name, the prices or the times are not allowed.
    BadTerms = 3,
    /// The ad must be 128 x 128 pixels in color.
    BadAd = 4,
    /// The payment is lower than the price.
    TooLow = 5,
    /// This ad is not waiting for an answer.
    NotWaiting = 6,
    /// This ad waited for more than a week, so its picture is gone. The payment can go back.
    Expired = 7,
    /// There is no such rule, or its AI is not complete.
    NoRule = 8,
    /// The current ad still has guaranteed time.
    Busy = 9,
    /// The link must start with https:// and have at most 200 characters.
    BadLink = 10,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Answer {
    Yes = 0,
    No = 1,
    NotSure = 2,
}

/// A small AI that any space can use. Its author can't change it later.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rule {
    pub name: String,
    /// Below `low` the ad goes up by itself. From `high` on it is refused. Between them the
    /// owner decides.
    pub low: i32,
    pub high: i32,
    /// SHA-256 of each part of the numbers it learned.
    pub hashes: Vec<BytesN<32>>,
}

/// What an owner chooses.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Terms {
    /// The website, as advertisers see it.
    pub name: String,
    pub top: i128,
    pub floor: i128,
    /// Seconds the price takes to fall from top to floor.
    pub fall: u64,
    /// Seconds an ad stays before someone else can take the space.
    pub hold: u64,
    /// The rule's number. 0 means the owner decides on every ad.
    pub rule: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Space {
    pub terms: Terms,
    /// When the price starts to fall. Until then, an ad that is up can't be replaced.
    pub since: u64,
    /// Whose ad is up.
    pub shown: Option<Address>,
    /// Numbers the ads that wait.
    pub count: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Waiting {
    pub buyer: Address,
    pub paid: i128,
    pub link: String,
}

#[contracttype]
enum Key {
    Token,
    Rules,
    Rule(u32),
    Model(u32, u32),
    Space(Address),
    Ad(Address),
    Link(Address),
    Waiting(Address, u32),
    WaitingAd(Address, u32),
}

#[contractevent]
pub struct Offered {
    #[topic]
    pub owner: Address,
    pub buyer: Address,
    pub answer: Answer,
    /// Zero unless the ad waits.
    pub number: u32,
}

#[contractevent]
pub struct Shown {
    #[topic]
    pub owner: Address,
    pub buyer: Address,
    pub price: i128,
}

#[contract]
pub struct Pilku;

#[contractimpl]
impl Pilku {
    pub fn __constructor(env: Env, token: Address) {
        env.storage().instance().set(&Key::Token, &token);
    }

    // ---------- Rules ----------

    /// Registers a rule and returns its number. Anyone may add one. A space only uses it if
    /// its owner chooses it.
    pub fn add_rule(env: Env, rule: Rule) -> Result<u32, Error> {
        let named = (1..=LONGEST_NAME).contains(&rule.name.len());
        if !named || rule.low > rule.high || rule.hashes.len() != PARTS {
            return Err(Error::BadTerms);
        }
        let number = env.storage().instance().get(&Key::Rules).unwrap_or(0u32) + 1;
        env.storage().instance().set(&Key::Rules, &number);
        put(&env, &Key::Rule(number), &rule);
        Ok(number)
    }

    /// Stores one part of a rule's AI, or renews its storage. Anyone may call this: it only
    /// accepts the bytes the rule was registered with.
    pub fn install(env: Env, rule: u32, part: u32, bytes: Bytes) -> Result<(), Error> {
        let hash = Self::rule(env.clone(), rule)?.hashes.get(part);
        if hash != Some(env.crypto().sha256(&bytes).to_bytes()) {
            return Err(Error::WrongModel);
        }
        put(&env, &Key::Model(rule, part), &bytes);
        Ok(())
    }

    pub fn rule(env: Env, rule: u32) -> Result<Rule, Error> {
        let found = env.storage().persistent().get(&Key::Rule(rule));
        found.ok_or(Error::NoRule)
    }

    /// What a rule's AI says about an ad. Free to ask, because it changes nothing.
    pub fn look(env: Env, rule: u32, ad: Bytes) -> Result<(Answer, i32), Error> {
        if ad.len() != AD_BYTES as u32 {
            return Err(Error::BadAd);
        }
        let Rule { low, high, .. } = Self::rule(env.clone(), rule)?;
        let mut model = [0u8; MODEL_BYTES];
        for (i, part) in model.chunks_mut(PART).enumerate() {
            let key = Key::Model(rule, i as u32);
            let stored: Option<Bytes> = env.storage().persistent().get(&key);
            stored.ok_or(Error::NoRule)?.copy_into_slice(part);
        }
        let mut pixels = [0u8; AD_BYTES];
        ad.copy_into_slice(&mut pixels);
        let score = score(&model, &pixels);
        let answer = match score {
            s if s < low => Answer::Yes,
            s if s < high => Answer::NotSure,
            _ => Answer::No,
        };
        Ok((answer, score))
    }

    // ---------- The owner ----------

    /// Opens the caller's ad space, or changes its terms. The price starts from the top. An
    /// ad that is up keeps its guaranteed time.
    pub fn open(env: Env, owner: Address, terms: Terms) -> Result<(), Error> {
        owner.require_auth();
        let named = (1..=LONGEST_NAME).contains(&terms.name.len());
        let priced = terms.floor >= 1 && terms.top >= terms.floor;
        let sized = terms.top <= i128::from(i64::MAX) && terms.hold <= LONGEST_HOLD;
        if !named || !priced || !sized || terms.fall == 0 {
            return Err(Error::BadTerms);
        }
        if terms.rule != 0 {
            Self::rule(env.clone(), terms.rule)?;
        }
        let key = Key::Space(owner);
        let old: Option<Space> = env.storage().persistent().get(&key);
        let now = env.ledger().timestamp();
        let space = match old {
            Some(old) => Space {
                terms,
                since: old.since.max(now),
                ..old
            },
            None => Space {
                terms,
                since: now,
                shown: None,
                count: 0,
            },
        };
        put(&env, &key, &space);
        Ok(())
    }

    /// Changes only the rule. 0 means the owner decides on every ad.
    pub fn set_rule(env: Env, owner: Address, rule: u32) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        if rule != 0 {
            Self::rule(env.clone(), rule)?;
        }
        space.terms.rule = rule;
        put(&env, &Key::Space(owner), &space);
        Ok(())
    }

    /// The owner answers an ad that waits. Yes works as soon as the current ad's guaranteed
    /// time ends, also if the price is higher by then: it's the owner's choice.
    pub fn answer(env: Env, owner: Address, number: u32, yes: bool) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        let waiting = Self::waiting(env.clone(), owner.clone(), number)?;
        if yes {
            free_price(&env, &space)?;
            let ad = Self::waiting_ad(env.clone(), owner.clone(), number).ok_or(Error::Expired)?;
            show(&env, &owner, &mut space, &waiting, &ad);
        } else {
            pay(&env, &waiting.buyer, waiting.paid);
        }
        forget(&env, owner, number);
        Ok(())
    }

    /// The owner takes the current ad down. The payment stays with the owner.
    pub fn remove(env: Env, owner: Address) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        space.shown = None;
        space.since = space.since.min(env.ledger().timestamp());
        put(&env, &Key::Space(owner.clone()), &space);
        env.storage().temporary().remove(&Key::Ad(owner.clone()));
        env.storage().temporary().remove(&Key::Link(owner));
        Ok(())
    }

    // ---------- The advertiser ----------

    /// Offers an ad. `payment` covers the price, and the change comes back: the price keeps
    /// falling while the transaction travels.
    pub fn offer(
        env: Env,
        owner: Address,
        buyer: Address,
        payment: i128,
        ad: Bytes,
        link: String,
    ) -> Result<Answer, Error> {
        buyer.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        let price = free_price(&env, &space)?;
        if payment < price {
            return Err(Error::TooLow);
        }
        check_link(&link)?;
        let answer = match space.terms.rule {
            0 if ad.len() != AD_BYTES as u32 => return Err(Error::BadAd),
            0 => Answer::NotSure,
            rule => Self::look(env.clone(), rule, ad.clone())?.0,
        };
        let mut number = 0;
        if answer != Answer::No {
            money(&env).transfer(&buyer, env.current_contract_address(), &payment);
            if payment > price {
                pay(&env, &buyer, payment - price);
            }
            let deal = Waiting {
                buyer: buyer.clone(),
                paid: price,
                link,
            };
            if answer == Answer::Yes {
                show(&env, &owner, &mut space, &deal, &ad);
            } else {
                space.count += 1;
                number = space.count;
                put(&env, &Key::Waiting(owner.clone(), number), &deal);
                put_ad(&env, &Key::WaitingAd(owner.clone(), number), &ad);
                put(&env, &Key::Space(owner.clone()), &space);
            }
        }
        Offered {
            owner,
            buyer,
            answer,
            number,
        }
        .publish(&env);
        Ok(answer)
    }

    /// The advertiser stops waiting and takes the payment back.
    pub fn withdraw(env: Env, owner: Address, number: u32) -> Result<(), Error> {
        let waiting = Self::waiting(env.clone(), owner.clone(), number)?;
        waiting.buyer.require_auth();
        pay(&env, &waiting.buyer, waiting.paid);
        forget(&env, owner, number);
        Ok(())
    }

    // ---------- Reading ----------

    pub fn space(env: Env, owner: Address) -> Result<Space, Error> {
        let found = env.storage().persistent().get(&Key::Space(owner));
        found.ok_or(Error::NoSpace)
    }

    pub fn price(env: Env, owner: Address) -> Result<i128, Error> {
        Ok(price(&env, &Self::space(env.clone(), owner)?))
    }

    /// The exact pixels that are up now. An ad stays up for about a week at most.
    pub fn ad(env: Env, owner: Address) -> Option<Bytes> {
        env.storage().temporary().get(&Key::Ad(owner))
    }

    /// Where the current ad leads.
    pub fn link(env: Env, owner: Address) -> Option<String> {
        env.storage().temporary().get(&Key::Link(owner))
    }

    pub fn waiting(env: Env, owner: Address, number: u32) -> Result<Waiting, Error> {
        let found = env.storage().persistent().get(&Key::Waiting(owner, number));
        found.ok_or(Error::NotWaiting)
    }

    pub fn waiting_ad(env: Env, owner: Address, number: u32) -> Option<Bytes> {
        env.storage()
            .temporary()
            .get(&Key::WaitingAd(owner, number))
    }
}

fn price(env: &Env, space: &Space) -> i128 {
    let Terms {
        top, floor, fall, ..
    } = space.terms;
    let passed = env
        .ledger()
        .timestamp()
        .saturating_sub(space.since)
        .min(fall);
    top - (top - floor) * i128::from(passed) / i128::from(fall)
}

/// The price, if the space can be taken now.
fn free_price(env: &Env, space: &Space) -> Result<i128, Error> {
    if space.shown.is_some() && env.ledger().timestamp() < space.since {
        return Err(Error::Busy);
    }
    Ok(price(env, space))
}

fn check_link(link: &String) -> Result<(), Error> {
    let mut text = [0u8; LONGEST_LINK];
    let text = text.get_mut(..link.len() as usize).ok_or(Error::BadLink)?;
    link.copy_into_slice(text);
    match text.starts_with(b"https://") {
        true => Ok(()),
        false => Err(Error::BadLink),
    }
}

/// Pays the owner from this contract and puts the ad up. The price starts from the top when
/// the guaranteed time ends.
fn show(env: &Env, owner: &Address, space: &mut Space, deal: &Waiting, ad: &Bytes) {
    pay(env, owner, deal.paid);
    space.shown = Some(deal.buyer.clone());
    space.since = env.ledger().timestamp() + space.terms.hold;
    put_ad(env, &Key::Ad(owner.clone()), ad);
    put_ad(env, &Key::Link(owner.clone()), &deal.link);
    put(env, &Key::Space(owner.clone()), &*space);
    Shown {
        owner: owner.clone(),
        buyer: deal.buyer.clone(),
        price: deal.paid,
    }
    .publish(env);
}

fn forget(env: &Env, owner: Address, number: u32) {
    let (deal, ad) = (
        Key::Waiting(owner.clone(), number),
        Key::WaitingAd(owner, number),
    );
    env.storage().persistent().remove(&deal);
    env.storage().temporary().remove(&ad);
}

fn money(env: &Env) -> token::TokenClient<'_> {
    let token: Address = env.storage().instance().get(&Key::Token).unwrap();
    token::TokenClient::new(env, &token)
}

fn pay(env: &Env, to: &Address, amount: i128) {
    money(env).transfer(&env.current_contract_address(), to, &amount);
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, value: &V) {
    env.storage().persistent().set(key, value);
    // Renews at most once a day. Renewing on every call would make the cost depend on the
    // exact ledger, and Stellar rejects a call that costs more than its simulation did.
    env.storage().persistent().extend_ttl(key, KEEP - DAY, KEEP);
    env.storage().instance().extend_ttl(KEEP - DAY, KEEP);
}

fn put_ad<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, value: &V) {
    env.storage().temporary().set(key, value);
    env.storage()
        .temporary()
        .extend_ttl(key, KEEP_AD - DAY, KEEP_AD);
}
