//! Pilku: an ad space that looks at each ad before selling itself.
//!
//! 1. The owner opens a space. Its price falls with time, and starts high again after
//!    each sale.
//! 2. An advertiser offers an ad and a payment. The contract runs a small AI on the ad.
//! 3. No alcohol: the owner is paid and the ad goes up. Alcohol: refused, nobody pays.
//! 4. Not sure: the payment waits here until the owner says yes or no, or the advertiser
//!    takes it back. The space stays for sale.
//!
//! The owner can turn the AI off and decide on every ad.
#![no_std]

mod model;
#[cfg(test)]
mod test;

use model::{score, AD_BYTES, HIGH, LOW, MODEL_BYTES, PART, PART_HASHES};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes, Env,
};

/// Storage is rented by the ledger. One day, at one ledger every 5 seconds.
const DAY: u32 = 17_280;
const KEEP: u32 = 30 * DAY;
/// Pictures use cheaper storage that the ledger deletes when the time ends.
const KEEP_AD: u32 = 7 * DAY;

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// These are not the bytes of the agreed AI, or it is not installed yet.
    WrongModel = 1,
    /// This account has no ad space.
    NoSpace = 2,
    /// The prices or the time are not allowed.
    BadTerms = 3,
    /// The ad must be 128 x 128 pixels in color.
    BadAd = 4,
    /// The payment is lower than the price.
    TooLow = 5,
    /// This ad is not waiting for an answer.
    NotWaiting = 6,
    /// This ad waited for more than a week, so its picture is gone. The payment can go back.
    Expired = 7,
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Answer {
    Yes = 0,
    No = 1,
    NotSure = 2,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Space {
    pub top: i128,
    pub floor: i128,
    /// Seconds the price takes to fall from top to floor.
    pub fall: u64,
    /// When the price last started from the top.
    pub since: u64,
    /// When false, every ad waits for the owner.
    pub ai: bool,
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
}

#[contracttype]
enum Key {
    Token,
    Model(u32),
    Space(Address),
    Ad(Address),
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

    /// Stores one part of the AI. Anyone may call this: it only accepts the bytes whose
    /// hashes are fixed in this code.
    pub fn install(env: Env, part: u32, bytes: Bytes) -> Result<(), Error> {
        let hash = PART_HASHES.get(part as usize).ok_or(Error::WrongModel)?;
        if env.crypto().sha256(&bytes).to_array() != *hash {
            return Err(Error::WrongModel);
        }
        put(&env, &Key::Model(part), &bytes);
        Ok(())
    }

    /// Opens the caller's ad space, or changes its prices. The price starts from the top.
    pub fn open(
        env: Env,
        owner: Address,
        top: i128,
        floor: i128,
        fall: u64,
        ai: bool,
    ) -> Result<(), Error> {
        owner.require_auth();
        if floor < 1 || top < floor || top > i128::from(i64::MAX) || fall == 0 {
            return Err(Error::BadTerms);
        }
        let key = Key::Space(owner);
        let old: Option<Space> = env.storage().persistent().get(&key);
        let (shown, count) = old.map_or((None, 0), |s| (s.shown, s.count));
        let since = env.ledger().timestamp();
        put(
            &env,
            &key,
            &Space {
                top,
                floor,
                fall,
                since,
                ai,
                shown,
                count,
            },
        );
        Ok(())
    }

    /// Turns the AI on or off.
    pub fn set_ai(env: Env, owner: Address, ai: bool) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        space.ai = ai;
        put(&env, &Key::Space(owner), &space);
        Ok(())
    }

    /// What the AI says about an ad. Free to ask, because it changes nothing.
    pub fn look(env: Env, ad: Bytes) -> Result<(Answer, i32), Error> {
        if ad.len() != AD_BYTES as u32 {
            return Err(Error::BadAd);
        }
        let mut model = [0u8; MODEL_BYTES];
        for (i, part) in model.chunks_mut(PART).enumerate() {
            let stored: Option<Bytes> = env.storage().persistent().get(&Key::Model(i as u32));
            stored.ok_or(Error::WrongModel)?.copy_into_slice(part);
        }
        let mut pixels = [0u8; AD_BYTES];
        ad.copy_into_slice(&mut pixels);
        let score = score(&model, &pixels);
        let answer = match score {
            s if s < LOW => Answer::Yes,
            s if s < HIGH => Answer::NotSure,
            _ => Answer::No,
        };
        Ok((answer, score))
    }

    /// Offers an ad. `pay` covers the price, and the change comes back: the price keeps
    /// falling while the transaction travels.
    pub fn offer(
        env: Env,
        owner: Address,
        buyer: Address,
        pay: i128,
        ad: Bytes,
    ) -> Result<Answer, Error> {
        buyer.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        let price = price(&env, &space);
        if pay < price {
            return Err(Error::TooLow);
        }
        let answer = match space.ai {
            true => Self::look(env.clone(), ad.clone())?.0,
            false if ad.len() != AD_BYTES as u32 => return Err(Error::BadAd),
            false => Answer::NotSure,
        };
        let mut number = 0;
        if answer != Answer::No {
            let (here, money) = (env.current_contract_address(), money(&env));
            money.transfer(&buyer, &here, &pay);
            if pay > price {
                money.transfer(&here, &buyer, &(pay - price));
            }
            if answer == Answer::Yes {
                show(&env, &owner, &mut space, &buyer, price, &ad);
            } else {
                space.count += 1;
                number = space.count;
                let waiting = Waiting {
                    buyer: buyer.clone(),
                    paid: price,
                };
                put(&env, &Key::Waiting(owner.clone(), number), &waiting);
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

    /// The owner answers an ad that waits. Yes needs a payment that still covers the
    /// price, so a waiting ad cannot push out someone who just paid more.
    pub fn answer(env: Env, owner: Address, number: u32, yes: bool) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        let waiting = Self::waiting(env.clone(), owner.clone(), number)?;
        if yes {
            if waiting.paid < price(&env, &space) {
                return Err(Error::TooLow);
            }
            let ad = Self::waiting_ad(env.clone(), owner.clone(), number).ok_or(Error::Expired)?;
            show(&env, &owner, &mut space, &waiting.buyer, waiting.paid, &ad);
        } else {
            money(&env).transfer(
                &env.current_contract_address(),
                &waiting.buyer,
                &waiting.paid,
            );
        }
        forget(&env, owner, number);
        Ok(())
    }

    /// The advertiser stops waiting and takes the payment back.
    pub fn withdraw(env: Env, owner: Address, number: u32) -> Result<(), Error> {
        let waiting = Self::waiting(env.clone(), owner.clone(), number)?;
        waiting.buyer.require_auth();
        money(&env).transfer(
            &env.current_contract_address(),
            &waiting.buyer,
            &waiting.paid,
        );
        forget(&env, owner, number);
        Ok(())
    }

    /// The owner takes the current ad down. The payment stays with the owner.
    pub fn remove(env: Env, owner: Address) -> Result<(), Error> {
        owner.require_auth();
        let mut space = Self::space(env.clone(), owner.clone())?;
        space.shown = None;
        put(&env, &Key::Space(owner.clone()), &space);
        env.storage().temporary().remove(&Key::Ad(owner));
        Ok(())
    }

    pub fn space(env: Env, owner: Address) -> Result<Space, Error> {
        env.storage()
            .persistent()
            .get(&Key::Space(owner))
            .ok_or(Error::NoSpace)
    }

    pub fn price(env: Env, owner: Address) -> Result<i128, Error> {
        Ok(price(&env, &Self::space(env.clone(), owner)?))
    }

    /// The exact pixels that are up now. An ad stays up for about a week.
    pub fn ad(env: Env, owner: Address) -> Option<Bytes> {
        env.storage().temporary().get(&Key::Ad(owner))
    }

    pub fn waiting(env: Env, owner: Address, number: u32) -> Result<Waiting, Error> {
        env.storage()
            .persistent()
            .get(&Key::Waiting(owner, number))
            .ok_or(Error::NotWaiting)
    }

    pub fn waiting_ad(env: Env, owner: Address, number: u32) -> Option<Bytes> {
        env.storage()
            .temporary()
            .get(&Key::WaitingAd(owner, number))
    }
}

fn price(env: &Env, space: &Space) -> i128 {
    let passed = (env.ledger().timestamp() - space.since).min(space.fall);
    space.top - (space.top - space.floor) * i128::from(passed) / i128::from(space.fall)
}

/// Pays the owner from this contract and puts the ad up. The price starts from the top.
fn show(env: &Env, owner: &Address, space: &mut Space, buyer: &Address, price: i128, ad: &Bytes) {
    money(env).transfer(&env.current_contract_address(), owner, &price);
    space.shown = Some(buyer.clone());
    space.since = env.ledger().timestamp();
    put_ad(env, &Key::Ad(owner.clone()), ad);
    put(env, &Key::Space(owner.clone()), &*space);
    Shown {
        owner: owner.clone(),
        buyer: buyer.clone(),
        price,
    }
    .publish(env);
}

fn forget(env: &Env, owner: Address, number: u32) {
    env.storage()
        .persistent()
        .remove(&Key::Waiting(owner.clone(), number));
    env.storage()
        .temporary()
        .remove(&Key::WaitingAd(owner, number));
}

fn money(env: &Env) -> token::TokenClient<'_> {
    let token: Address = env.storage().instance().get(&Key::Token).unwrap();
    token::TokenClient::new(env, &token)
}

fn put<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &Key, value: &V) {
    env.storage().persistent().set(key, value);
    // Renews at most once a day. Renewing on every call would make the cost depend on the
    // exact ledger, and Stellar rejects a call that costs more than its simulation did.
    env.storage().persistent().extend_ttl(key, KEEP - DAY, KEEP);
    env.storage().instance().extend_ttl(KEEP - DAY, KEEP);
}

fn put_ad(env: &Env, key: &Key, ad: &Bytes) {
    env.storage().temporary().set(key, ad);
    env.storage()
        .temporary()
        .extend_ttl(key, KEEP_AD - DAY, KEEP_AD);
}
