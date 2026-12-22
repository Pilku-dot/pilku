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
//! An owner can also teach a rule of their own with a few examples: the contract keeps what
//! that owner taught, and learns more each time they answer an ad that waits.
#![no_std]

mod model;
mod taste;
#[cfg(test)]
mod test;

use model::{score, seen, AD_BYTES, LAST, MODEL_BYTES, PART, PARTS};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, vec, Address, Bytes,
    BytesN, Env, String, Vec,
};
use taste::{Lesson, Taste};

/// Storage is rented by the ledger. One day, at one ledger every 5 seconds.
const DAY: u32 = 17_280;
const KEEP: u32 = 30 * DAY;
/// An ad uses cheaper storage that the ledger deletes when the time ends. Its picture is not
/// stored: it stays in the transaction that brought it, and public servers keep transactions
/// for about as long as this.
const KEEP_AD: u32 = 7 * DAY;
/// The longest time an ad can be guaranteed, in seconds. Shorter than KEEP_AD.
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
    /// This is not the picture that was offered.
    OtherPicture = 7,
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
    /// The rule's AI only describes the ad, and what the owner taught decides.
    pub taught: bool,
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

/// The ad that is up. To see it, find this contract's event for the owner in `ledger`, read the
/// picture in that transaction, and compare it with `picture`.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ad {
    /// SHA-256 of the picture.
    pub picture: BytesN<32>,
    pub ledger: u32,
    pub link: String,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Waiting {
    pub ad: Ad,
    pub buyer: Address,
    pub paid: i128,
    /// The rule that looked at it.
    pub rule: u32,
    /// In a space that is taught, what the AI noticed, so the owner's answer becomes a
    /// lesson. Empty in other spaces.
    pub seen: Bytes,
}

#[contracttype]
enum Key {
    Token,
    Rules,
    Rule(u32),
    Model(u32, u32),
    Taste(Address, u32),
    Space(Address),
    Ad(Address),
    Waiting(Address, u32),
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
        let Rule { low, high, .. } = Self::rule(env.clone(), rule)?;
        let score = run(&env, rule, &ad, score)?;
        let answer = match score {
            s if s < low => Answer::Yes,
            s if s < high => Answer::NotSure,
            _ => Answer::No,
        };
        Ok((answer, score))
    }

    // ---------- What an owner taught ----------

    /// What a rule's AI notices in a picture, in 192 numbers. Free to ask.
    pub fn see(env: Env, rule: u32, picture: Bytes) -> Result<BytesN<{ LAST }>, Error> {
        Ok(BytesN::from_array(&env, &run(&env, rule, &picture, seen)?))
    }

    /// The owner teaches with examples. Only what `see` returned for each picture is sent, so
    /// one transaction holds many and the pictures stay out of the ledger.
    pub fn teach(env: Env, owner: Address, rule: u32, lessons: Vec<Lesson>) -> Result<(), Error> {
        owner.require_auth();
        Self::rule(env.clone(), rule)?;
        learn(&env, owner, rule, lessons);
        Ok(())
    }

    /// The owner starts again from nothing.
    pub fn unteach(env: Env, owner: Address, rule: u32) {
        owner.require_auth();
        env.storage().persistent().remove(&Key::Taste(owner, rule));
    }

    pub fn taste(env: Env, owner: Address, rule: u32) -> Taste {
        let found = env.storage().persistent().get(&Key::Taste(owner, rule));
        found.unwrap_or_else(|| Taste::new(&env))
    }

    /// Would this owner accept this picture? Any contract may ask. Changes nothing.
    pub fn ask(
        env: Env,
        owner: Address,
        rule: u32,
        picture: Bytes,
    ) -> Result<(Answer, i32), Error> {
        let seen = run(&env, rule, &picture, seen)?;
        Ok(Self::taste(env, owner, rule).judge(&seen))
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
        check_rule(&env, terms.rule, terms.taught)?;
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

    /// Changes only who decides. See `Terms`.
    pub fn set_rule(env: Env, owner: Address, rule: u32, taught: bool) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        check_rule(&env, rule, taught)?;
        space.terms.rule = rule;
        space.terms.taught = taught;
        put(&env, &Key::Space(owner), &space);
        Ok(())
    }

    /// The owner says yes to an ad that waits. Works as soon as the current ad's guaranteed
    /// time ends, also if the price is higher by then: it's the owner's choice. The picture
    /// comes again, so it can be read for a week from now. In a space that is taught, the
    /// answer is one more lesson.
    pub fn accept(env: Env, owner: Address, number: u32, picture: Bytes) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        let mut waiting = Self::waiting(env.clone(), owner.clone(), number)?;
        free_price(&env, &space)?;
        if env.crypto().sha256(&picture).to_bytes() != waiting.ad.picture {
            return Err(Error::OtherPicture);
        }
        waiting.ad.ledger = env.ledger().sequence();
        show(&env, &owner, &mut space, &waiting);
        end(&env, owner, number, waiting, Some(true));
        Ok(())
    }

    /// The owner says no, and the payment goes back.
    pub fn decline(env: Env, owner: Address, number: u32) -> Result<(), Error> {
        owner.require_auth();
        let waiting = Self::waiting(env.clone(), owner.clone(), number)?;
        pay(&env, &waiting.buyer, waiting.paid);
        end(&env, owner, number, waiting, Some(false));
        Ok(())
    }

    /// The owner takes the current ad down. The payment stays with the owner.
    pub fn remove(env: Env, owner: Address) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        space.shown = None;
        space.since = space.since.min(env.ledger().timestamp());
        put(&env, &Key::Space(owner.clone()), &space);
        env.storage().temporary().remove(&Key::Ad(owner));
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
        let mut noticed = Bytes::new(&env);
        let answer = match space.terms.rule {
            0 if ad.len() != AD_BYTES as u32 => return Err(Error::BadAd),
            0 => Answer::NotSure,
            rule if space.terms.taught => {
                let seen = run(&env, rule, &ad, seen)?;
                noticed = Bytes::from_array(&env, &seen);
                let key = Key::Taste(owner.clone(), rule);
                if env.storage().persistent().has(&key) {
                    keep(&env, &key);
                }
                Self::taste(env.clone(), owner.clone(), rule).judge(&seen).0
            }
            rule => Self::look(env.clone(), rule, ad.clone())?.0,
        };
        let mut number = 0;
        if answer != Answer::No {
            money(&env).transfer(&buyer, env.current_contract_address(), &payment);
            if payment > price {
                pay(&env, &buyer, payment - price);
            }
            let deal = Waiting {
                ad: Ad {
                    picture: env.crypto().sha256(&ad).to_bytes(),
                    ledger: env.ledger().sequence(),
                    link,
                },
                buyer: buyer.clone(),
                paid: price,
                rule: space.terms.rule,
                seen: noticed,
            };
            if answer == Answer::Yes {
                show(&env, &owner, &mut space, &deal);
            } else {
                space.count += 1;
                number = space.count;
                put(&env, &Key::Waiting(owner.clone(), number), &deal);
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
        end(&env, owner, number, waiting, None);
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

    /// The ad that is up now. It stays up for about a week at most.
    pub fn ad(env: Env, owner: Address) -> Option<Ad> {
        env.storage().temporary().get(&Key::Ad(owner))
    }

    pub fn waiting(env: Env, owner: Address, number: u32) -> Result<Waiting, Error> {
        let found = env.storage().persistent().get(&Key::Waiting(owner, number));
        found.ok_or(Error::NotWaiting)
    }
}

/// Runs a rule's AI on a picture.
fn run<T>(
    env: &Env,
    rule: u32,
    picture: &Bytes,
    ai: fn(&[u8; MODEL_BYTES], &[u8; AD_BYTES]) -> T,
) -> Result<T, Error> {
    if picture.len() != AD_BYTES as u32 {
        return Err(Error::BadAd);
    }
    let mut model = [0u8; MODEL_BYTES];
    for (i, part) in model.chunks_mut(PART).enumerate() {
        let key = Key::Model(rule, i as u32);
        let stored: Option<Bytes> = env.storage().persistent().get(&key);
        stored.ok_or(Error::NoRule)?.copy_into_slice(part);
    }
    let mut pixels = [0u8; AD_BYTES];
    picture.copy_into_slice(&mut pixels);
    Ok(ai(&model, &pixels))
}

fn learn(env: &Env, owner: Address, rule: u32, lessons: Vec<Lesson>) {
    let mut taste = Pilku::taste(env.clone(), owner.clone(), rule);
    for lesson in lessons {
        taste.learn(env, &lesson);
    }
    put(env, &Key::Taste(owner, rule), &taste);
}

/// A rule must exist, and only an AI can be taught.
fn check_rule(env: &Env, rule: u32, taught: bool) -> Result<(), Error> {
    match rule {
        0 if taught => Err(Error::NoRule),
        0 => Ok(()),
        rule => Pilku::rule(env.clone(), rule).map(|_| ()),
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
fn show(env: &Env, owner: &Address, space: &mut Space, deal: &Waiting) {
    pay(env, owner, deal.paid);
    space.shown = Some(deal.buyer.clone());
    space.since = env.ledger().timestamp() + space.terms.hold;
    let key = Key::Ad(owner.clone());
    env.storage().temporary().set(&key, &deal.ad);
    env.storage()
        .temporary()
        .extend_ttl(&key, KEEP_AD - DAY, KEEP_AD);
    put(env, &Key::Space(owner.clone()), &*space);
    Shown {
        owner: owner.clone(),
        buyer: deal.buyer.clone(),
        price: deal.paid,
    }
    .publish(env);
}

/// An ad stops waiting. In a space that is taught, the owner's answer becomes a lesson.
fn end(env: &Env, owner: Address, number: u32, waiting: Waiting, answer: Option<bool>) {
    let key = Key::Waiting(owner.clone(), number);
    env.storage().persistent().remove(&key);
    if let (Some(fits), Ok(seen)) = (answer, waiting.seen.try_into()) {
        let lesson = Lesson { seen, fits };
        learn(env, owner, waiting.rule, vec![env, lesson]);
    }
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
    keep(env, key);
}

fn keep(env: &Env, key: &Key) {
    // Renews at most once a day. Renewing on every call would make the cost depend on the
    // exact ledger, and Stellar rejects a call that costs more than its simulation did. The
    // contract's code isn't renewed here, because it's large and the caller would pay for it.
    env.storage().persistent().extend_ttl(key, KEEP - DAY, KEEP);
}
