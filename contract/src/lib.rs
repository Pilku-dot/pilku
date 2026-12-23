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
//! An owner can also teach a taste of their own with a few examples: the contract keeps what
//! that owner taught, and learns more each time they answer an ad that waits.
//! An account can have many spaces and many tastes. Each has a number, counted from 1.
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
pub use taste::{Lesson, Taste};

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
    /// This account has no ad space with this number.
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
    /// This account has no taste with this number.
    NoTaste = 11,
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
    /// Who added it.
    pub author: Address,
    pub name: String,
    /// Below `low` the ad goes up by itself. From `high` on it is refused. Between them the
    /// owner decides.
    pub low: i32,
    pub high: i32,
    /// SHA-256 of each part of the numbers it learned.
    pub hashes: Vec<BytesN<32>>,
}

/// Who decides about the ads of a space.
#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Judge {
    /// Every ad waits for the owner.
    Owner,
    /// The AI of the rule with this number.
    Rule(u32),
    /// What the owner taught, in their taste with this number.
    Taste(u32),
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
    pub judge: Judge,
    /// Whether advertisers see it in the list of all spaces.
    pub listed: bool,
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
    /// Its number in the list of all spaces. Zero if it was never there.
    pub listed: u32,
}

/// A line in the list of all spaces. If the owner hides the space later, the line stays and the
/// space's terms say so.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Listing {
    pub owner: Address,
    pub space: u32,
}

/// The ad that is up. To see it, find this contract's event for the space in `ledger`, read the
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
    /// Who looked at it.
    pub judge: Judge,
    /// If it was a taste, what the AI noticed, so the owner's answer becomes a lesson. Empty
    /// for the others.
    pub seen: Bytes,
}

#[contracttype]
enum Key {
    Token,
    Rules,
    Rule(u32),
    Model(u32, u32),
    /// How many tastes an account has made, and each of them.
    Tastes(Address),
    Taste(Address, u32),
    /// How many spaces an account has opened, and each of them.
    Spaces(Address),
    Space(Address, u32),
    /// How many lines the list of all spaces has, and each of them.
    Listings,
    Listing(u32),
    Ad(Address, u32),
    /// Owner, space, and the ad's number.
    Waiting(Address, u32, u32),
}

#[contractevent]
pub struct Offered {
    #[topic]
    pub owner: Address,
    #[topic]
    pub space: u32,
    pub buyer: Address,
    pub answer: Answer,
    /// Zero unless the ad waits.
    pub number: u32,
}

#[contractevent]
pub struct Shown {
    #[topic]
    pub owner: Address,
    #[topic]
    pub space: u32,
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

    /// Registers a rule and returns its number. Anyone may add one, signed as its author. A
    /// space only uses it if its owner chooses it.
    pub fn add_rule(env: Env, rule: Rule) -> Result<u32, Error> {
        rule.author.require_auth();
        if !named(&rule.name) || rule.low > rule.high || rule.hashes.len() != PARTS {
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

    /// The owner starts a taste with examples, and gets its number. Only what `see` returned
    /// for each picture is sent, so one transaction holds many and the pictures stay out of
    /// the ledger.
    pub fn add_taste(
        env: Env,
        owner: Address,
        name: String,
        rule: u32,
        lessons: Vec<Lesson>,
    ) -> Result<u32, Error> {
        owner.require_auth();
        if !named(&name) {
            return Err(Error::BadTerms);
        }
        Self::rule(env.clone(), rule)?;
        let number = Self::tastes(env.clone(), owner.clone()) + 1;
        put(&env, &Key::Tastes(owner.clone()), &number);
        learn(&env, owner, number, Taste::new(&env, name, rule), lessons);
        Ok(number)
    }

    /// The owner adds examples to a taste.
    pub fn teach(env: Env, owner: Address, taste: u32, lessons: Vec<Lesson>) -> Result<(), Error> {
        owner.require_auth();
        let old = Self::taste(env.clone(), owner.clone(), taste)?;
        learn(&env, owner, taste, old, lessons);
        Ok(())
    }

    /// The owner deletes a taste. In a space that used it, every ad waits for the owner.
    pub fn forget(env: Env, owner: Address, taste: u32) {
        owner.require_auth();
        env.storage().persistent().remove(&Key::Taste(owner, taste));
    }

    pub fn taste(env: Env, owner: Address, taste: u32) -> Result<Taste, Error> {
        let found = env.storage().persistent().get(&Key::Taste(owner, taste));
        found.ok_or(Error::NoTaste)
    }

    /// How many tastes this account has made. A deleted one keeps its number.
    pub fn tastes(env: Env, owner: Address) -> u32 {
        count(&env, &Key::Tastes(owner))
    }

    /// Would this owner accept this picture? Any contract may ask. Changes nothing.
    pub fn ask(
        env: Env,
        owner: Address,
        taste: u32,
        picture: Bytes,
    ) -> Result<(Answer, i32), Error> {
        let taste = Self::taste(env.clone(), owner, taste)?;
        Ok(taste.judge(&run(&env, taste.rule, &picture, seen)?))
    }

    // ---------- The owner ----------

    /// Opens a new ad space for the caller, and returns its number. The price starts from the
    /// top.
    pub fn open(env: Env, owner: Address, terms: Terms) -> Result<u32, Error> {
        owner.require_auth();
        check_terms(&env, &owner, &terms)?;
        let number = Self::spaces(env.clone(), owner.clone()) + 1;
        put(&env, &Key::Spaces(owner.clone()), &number);
        let mut space = Space {
            terms,
            since: env.ledger().timestamp(),
            shown: None,
            count: 0,
            listed: 0,
        };
        enlist(&env, &owner, number, &mut space);
        save(&env, owner, number, &space);
        Ok(number)
    }

    /// Changes the terms of a space. The price starts from the top again. An ad that is up
    /// keeps its guaranteed time.
    pub fn change(env: Env, owner: Address, space: u32, terms: Terms) -> Result<(), Error> {
        owner.require_auth();
        check_terms(&env, &owner, &terms)?;
        let old = Self::space(env.clone(), owner.clone(), space)?;
        let mut new = Space {
            terms,
            since: old.since.max(env.ledger().timestamp()),
            ..old
        };
        enlist(&env, &owner, space, &mut new);
        save(&env, owner, space, &new);
        Ok(())
    }

    /// Changes only who decides.
    pub fn set_judge(env: Env, owner: Address, space: u32, judge: Judge) -> Result<(), Error> {
        owner.require_auth();
        let mut place = Self::space(env.clone(), owner.clone(), space)?;
        check_judge(&env, &owner, judge)?;
        place.terms.judge = judge;
        save(&env, owner, space, &place);
        Ok(())
    }

    /// The owner says yes to an ad that waits. Works as soon as the current ad's guaranteed
    /// time ends, also if the price is higher by then: it's the owner's choice. The picture
    /// comes again, so it can be read for a week from now. If a taste looked at it, the answer
    /// is one more lesson.
    pub fn accept(
        env: Env,
        owner: Address,
        space: u32,
        number: u32,
        picture: Bytes,
    ) -> Result<(), Error> {
        owner.require_auth();
        let mut place = Self::space(env.clone(), owner.clone(), space)?;
        let mut waiting = Self::waiting(env.clone(), owner.clone(), space, number)?;
        free_price(&env, &place)?;
        if env.crypto().sha256(&picture).to_bytes() != waiting.ad.picture {
            return Err(Error::OtherPicture);
        }
        waiting.ad.ledger = env.ledger().sequence();
        show(&env, &owner, space, &mut place, &waiting);
        end(&env, owner, space, number, waiting, Some(true));
        Ok(())
    }

    /// The owner says no, and the payment goes back.
    pub fn decline(env: Env, owner: Address, space: u32, number: u32) -> Result<(), Error> {
        owner.require_auth();
        let waiting = Self::waiting(env.clone(), owner.clone(), space, number)?;
        pay(&env, &waiting.buyer, waiting.paid);
        end(&env, owner, space, number, waiting, Some(false));
        Ok(())
    }

    /// The owner takes the current ad down. The payment stays with the owner.
    pub fn remove(env: Env, owner: Address, space: u32) -> Result<(), Error> {
        owner.require_auth();
        let mut place = Self::space(env.clone(), owner.clone(), space)?;
        place.shown = None;
        place.since = place.since.min(env.ledger().timestamp());
        save(&env, owner.clone(), space, &place);
        env.storage().temporary().remove(&Key::Ad(owner, space));
        Ok(())
    }

    // ---------- The advertiser ----------

    /// Offers an ad. `payment` covers the price, and the change comes back: the price keeps
    /// falling while the transaction travels.
    pub fn offer(
        env: Env,
        owner: Address,
        space: u32,
        buyer: Address,
        payment: i128,
        ad: Bytes,
        link: String,
    ) -> Result<Answer, Error> {
        buyer.require_auth();
        let mut place = Self::space(env.clone(), owner.clone(), space)?;
        let price = free_price(&env, &place)?;
        if payment < price {
            return Err(Error::TooLow);
        }
        check_link(&link)?;
        if ad.len() != AD_BYTES as u32 {
            return Err(Error::BadAd);
        }
        let mut noticed = Bytes::new(&env);
        let judge = place.terms.judge;
        let answer = match judge {
            Judge::Owner => Answer::NotSure,
            Judge::Rule(rule) => Self::look(env.clone(), rule, ad.clone())?.0,
            Judge::Taste(number) => match Self::taste(env.clone(), owner.clone(), number) {
                Ok(taste) => {
                    keep(&env, &Key::Taste(owner.clone(), number));
                    let seen = run(&env, taste.rule, &ad, seen)?;
                    noticed = Bytes::from_array(&env, &seen);
                    taste.judge(&seen).0
                }
                // The owner deleted it.
                Err(_) => Answer::NotSure,
            },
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
                judge,
                seen: noticed,
            };
            if answer == Answer::Yes {
                show(&env, &owner, space, &mut place, &deal);
            } else {
                place.count += 1;
                number = place.count;
                put(&env, &Key::Waiting(owner.clone(), space, number), &deal);
                save(&env, owner.clone(), space, &place);
            }
        }
        Offered {
            owner,
            space,
            buyer,
            answer,
            number,
        }
        .publish(&env);
        Ok(answer)
    }

    /// The advertiser stops waiting and takes the payment back.
    pub fn withdraw(env: Env, owner: Address, space: u32, number: u32) -> Result<(), Error> {
        let waiting = Self::waiting(env.clone(), owner.clone(), space, number)?;
        waiting.buyer.require_auth();
        pay(&env, &waiting.buyer, waiting.paid);
        end(&env, owner, space, number, waiting, None);
        Ok(())
    }

    // ---------- Reading ----------

    /// How many spaces this account has opened.
    pub fn spaces(env: Env, owner: Address) -> u32 {
        count(&env, &Key::Spaces(owner))
    }

    pub fn space(env: Env, owner: Address, space: u32) -> Result<Space, Error> {
        let found = env.storage().persistent().get(&Key::Space(owner, space));
        found.ok_or(Error::NoSpace)
    }

    /// How many lines the list of all spaces has.
    pub fn listings(env: Env) -> u32 {
        count(&env, &Key::Listings)
    }

    /// A line of that list, counted from 1.
    pub fn listing(env: Env, number: u32) -> Option<Listing> {
        env.storage().persistent().get(&Key::Listing(number))
    }

    pub fn price(env: Env, owner: Address, space: u32) -> Result<i128, Error> {
        Ok(price(&env, &Self::space(env.clone(), owner, space)?))
    }

    /// The ad that is up now. It stays up for about a week at most.
    pub fn ad(env: Env, owner: Address, space: u32) -> Option<Ad> {
        env.storage().temporary().get(&Key::Ad(owner, space))
    }

    pub fn waiting(env: Env, owner: Address, space: u32, number: u32) -> Result<Waiting, Error> {
        let key = Key::Waiting(owner, space, number);
        env.storage()
            .persistent()
            .get(&key)
            .ok_or(Error::NotWaiting)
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

fn learn(env: &Env, owner: Address, number: u32, mut taste: Taste, lessons: Vec<Lesson>) {
    for lesson in lessons {
        taste.learn(env, &lesson);
    }
    put(env, &Key::Taste(owner, number), &taste);
}

fn count(env: &Env, key: &Key) -> u32 {
    env.storage().persistent().get(key).unwrap_or(0)
}

/// Adds a space to the list of all spaces, the first time its owner wants it there.
fn enlist(env: &Env, owner: &Address, number: u32, space: &mut Space) {
    if !space.terms.listed || space.listed > 0 {
        return;
    }
    space.listed = count(env, &Key::Listings) + 1;
    put(env, &Key::Listings, &space.listed);
    let owner = owner.clone();
    let line = Listing {
        owner,
        space: number,
    };
    put(env, &Key::Listing(space.listed), &line);
}

/// Stores a space, and keeps its line in the list for as long.
fn save(env: &Env, owner: Address, number: u32, space: &Space) {
    put(env, &Key::Space(owner, number), space);
    if space.listed > 0 {
        keep(env, &Key::Listing(space.listed));
    }
}

fn named(name: &String) -> bool {
    (1..=LONGEST_NAME).contains(&name.len())
}

fn check_terms(env: &Env, owner: &Address, terms: &Terms) -> Result<(), Error> {
    let priced = terms.floor >= 1 && terms.top >= terms.floor;
    let sized = terms.top <= i128::from(i64::MAX) && terms.hold <= LONGEST_HOLD;
    if !named(&terms.name) || !priced || !sized || terms.fall == 0 {
        return Err(Error::BadTerms);
    }
    check_judge(env, owner, terms.judge)
}

/// The rule must exist, or the taste must be one of the owner's.
fn check_judge(env: &Env, owner: &Address, judge: Judge) -> Result<(), Error> {
    match judge {
        Judge::Owner => Ok(()),
        Judge::Rule(rule) => Pilku::rule(env.clone(), rule).map(|_| ()),
        Judge::Taste(taste) => Pilku::taste(env.clone(), owner.clone(), taste).map(|_| ()),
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
fn show(env: &Env, owner: &Address, space: u32, place: &mut Space, deal: &Waiting) {
    pay(env, owner, deal.paid);
    place.shown = Some(deal.buyer.clone());
    place.since = env.ledger().timestamp() + place.terms.hold;
    let key = Key::Ad(owner.clone(), space);
    env.storage().temporary().set(&key, &deal.ad);
    env.storage()
        .temporary()
        .extend_ttl(&key, KEEP_AD - DAY, KEEP_AD);
    save(env, owner.clone(), space, place);
    Shown {
        owner: owner.clone(),
        space,
        buyer: deal.buyer.clone(),
        price: deal.paid,
    }
    .publish(env);
}

/// An ad stops waiting. If a taste looked at it and still exists, the owner's answer becomes
/// a lesson.
fn end(env: &Env, owner: Address, space: u32, number: u32, waiting: Waiting, answer: Option<bool>) {
    let key = Key::Waiting(owner.clone(), space, number);
    env.storage().persistent().remove(&key);
    let (Judge::Taste(number), Some(fits)) = (waiting.judge, answer) else {
        return;
    };
    let taste = Pilku::taste(env.clone(), owner.clone(), number);
    if let (Ok(taste), Ok(seen)) = (taste, waiting.seen.try_into()) {
        learn(env, owner, number, taste, vec![env, Lesson { seen, fits }]);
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
