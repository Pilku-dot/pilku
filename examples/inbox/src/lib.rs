//! An example of another contract that uses what an owner taught Pilku: an inbox with a reward.
//!
//! 1. The owner opens an inbox and locks a reward here.
//! 2. People send pictures. This contract asks Pilku whether the owner would accept each one,
//!    and refuses those that don't fit.
//! 3. The owner picks one, and its sender gets the reward in the same transaction.
//! 4. If the owner picks none, the reward can go back, but only after the date they promised.
//!
//! It is an example. Nobody has audited it.
#![no_std]

#[cfg(test)]
mod test;

use soroban_sdk::{
    contract, contractclient, contracterror, contractevent, contractimpl, contracttype, token,
    Address, Bytes, BytesN, Env, String,
};

const DAY: u32 = 17_280; // In ledgers.
/// The longest an inbox can promise to wait, in seconds. Pictures are read from their
/// transactions, and public servers keep those for about a week.
const LONGEST: u64 = 5 * 24 * 60 * 60;

/// The part of Pilku that this contract uses.
#[contractclient(name = "PilkuClient")]
pub trait Pilku {
    fn ask(env: Env, owner: Address, taste: u32, picture: Bytes) -> (Answer, i32);
}

#[contracttype]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Answer {
    Yes = 0,
    No = 1,
    NotSure = 2,
}

#[contracterror]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Error {
    BadTerms = 1,
    /// This inbox doesn't exist, or it already ended.
    Closed = 2,
    /// The owner promised to wait longer.
    TooEarly = 3,
    NotFound = 4,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Inbox {
    pub owner: Address,
    /// The number of the owner's fine-tuning in Pilku.
    pub taste: u32,
    pub reward: i128,
    /// Before this time the owner can't take the reward back.
    pub until: u64,
    pub count: u32,
}

#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sent {
    pub sender: Address,
    /// SHA-256 of the picture. The picture itself is in the transaction of `ledger`.
    pub picture: BytesN<32>,
    pub ledger: u32,
    /// Where the owner finds the full file, or the sender.
    pub link: String,
}

/// Helps a page find the transaction that has the picture.
#[contractevent]
pub struct Arrived {
    #[topic]
    pub inbox: u32,
    pub number: u32,
}

#[contracttype]
enum Key {
    Pilku,
    Money,
    Count,
    Inbox(u32),
    Sent(u32, u32),
}

#[contract]
pub struct Inboxes;

#[contractimpl]
impl Inboxes {
    pub fn __constructor(env: Env, pilku: Address, money: Address) {
        env.storage().instance().set(&Key::Pilku, &pilku);
        env.storage().instance().set(&Key::Money, &money);
    }

    /// Opens an inbox, locks its reward and returns its number.
    pub fn open(
        env: Env,
        owner: Address,
        taste: u32,
        reward: i128,
        until: u64,
    ) -> Result<u32, Error> {
        owner.require_auth();
        let now = env.ledger().timestamp();
        if reward < 1 || until <= now || until - now > LONGEST {
            return Err(Error::BadTerms);
        }
        let number = env.storage().instance().get(&Key::Count).unwrap_or(0u32) + 1;
        env.storage().instance().set(&Key::Count, &number);
        money(&env).transfer(&owner, env.current_contract_address(), &reward);
        save(
            &env,
            number,
            &Inbox {
                owner,
                taste,
                reward,
                until,
                count: 0,
            },
        );
        Ok(number)
    }

    /// Sends a picture. The ones that don't fit are refused and not stored.
    pub fn send(
        env: Env,
        inbox: u32,
        sender: Address,
        picture: Bytes,
        link: String,
    ) -> Result<Answer, Error> {
        sender.require_auth();
        let mut open = Self::inbox(env.clone(), inbox)?;
        let pilku: Address = env.storage().instance().get(&Key::Pilku).unwrap();
        let (answer, _) = PilkuClient::new(&env, &pilku).ask(&open.owner, &open.taste, &picture);
        if answer != Answer::No {
            open.count += 1;
            let key = Key::Sent(inbox, open.count);
            let sent = Sent {
                sender,
                picture: env.crypto().sha256(&picture).to_bytes(),
                ledger: env.ledger().sequence(),
                link,
            };
            env.storage().temporary().set(&key, &sent);
            env.storage().temporary().extend_ttl(&key, 6 * DAY, 7 * DAY);
            save(&env, inbox, &open);
            Arrived {
                inbox,
                number: open.count,
            }
            .publish(&env);
        }
        Ok(answer)
    }

    /// The owner picks a picture. Its sender gets the reward and the inbox ends.
    pub fn pick(env: Env, inbox: u32, number: u32) -> Result<(), Error> {
        let open = Self::inbox(env.clone(), inbox)?;
        open.owner.require_auth();
        let sent = Self::sent(env.clone(), inbox, number)?;
        finish(&env, inbox, &open, &sent.sender);
        Ok(())
    }

    /// The owner takes the reward back, after the promised time.
    pub fn close(env: Env, inbox: u32) -> Result<(), Error> {
        let open = Self::inbox(env.clone(), inbox)?;
        open.owner.require_auth();
        if env.ledger().timestamp() < open.until {
            return Err(Error::TooEarly);
        }
        finish(&env, inbox, &open, &open.owner);
        Ok(())
    }

    pub fn inbox(env: Env, inbox: u32) -> Result<Inbox, Error> {
        let found = env.storage().persistent().get(&Key::Inbox(inbox));
        found.ok_or(Error::Closed)
    }

    pub fn sent(env: Env, inbox: u32, number: u32) -> Result<Sent, Error> {
        let found = env.storage().temporary().get(&Key::Sent(inbox, number));
        found.ok_or(Error::NotFound)
    }
}

fn save(env: &Env, number: u32, inbox: &Inbox) {
    let key = Key::Inbox(number);
    env.storage().persistent().set(&key, inbox);
    env.storage()
        .persistent()
        .extend_ttl(&key, 29 * DAY, 30 * DAY);
}

fn finish(env: &Env, number: u32, inbox: &Inbox, to: &Address) {
    env.storage().persistent().remove(&Key::Inbox(number));
    money(env).transfer(&env.current_contract_address(), to, &inbox.reward);
}

fn money(env: &Env) -> token::TokenClient<'_> {
    let money: Address = env.storage().instance().get(&Key::Money).unwrap();
    token::TokenClient::new(env, &money)
}
