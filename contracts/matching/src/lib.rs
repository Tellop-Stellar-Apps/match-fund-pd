//! A match fund: a sponsor's pool of money is shared among projects, and the
//! number of people behind a project counts more than the money they bring.
//! This way of sharing is called quadratic matching.
//!
//! The sums, in whole numbers that everyone can check:
//!  1. A supporter's root is the square root of all that this wallet gave to
//!     one project, rounded down.
//!  2. Every two supporters of a project make a pair. A pair is worth the one
//!     root times the other. A project's `pairs` is the worth of all its pairs.
//!  3. A project's match is the pool x its pairs / the pairs of all projects,
//!     rounded down.
//!
//! So one supporter alone makes no pair and earns no match, ten people with 1
//! beat one person with 10, and more support never makes a project's match
//! smaller. Each match is rounded down, so together they are never more than
//! the pool.
//!
//! Books write the same rule as (the sum of the roots) squared, minus the money
//! given. With exact roots that is two times the pairs, and the two falls away
//! in 3. A root here is rounded down and the money is not, so that form would
//! sometimes make a match a little smaller when somebody adds support.
//!
//! When the matches are fixed: at the end of the round. After it nobody can
//! support, add a project or add to the pool, and `pay` and `take_back` change
//! none of the numbers above. So the order of the payments changes nothing.
//!
//! Who can move what:
//!  - a wallet puts in its own money only, by signing `support`; the sponsor
//!    puts money into the pool by signing `add_to_pool`;
//!  - after the end anyone may call `pay`: the project's support and its match
//!    go to its receiver, once, and nowhere else;
//!  - after the end the sponsor takes back only what no project earned, once.
//!    That does not wait for the payments and takes nothing from them.
//!
//! What this contract cannot see: one person who uses several wallets looks
//! like several people. The sponsor can be that person, up to the last second:
//! a late project of their own with two more of their wallets behind it earns
//! back much of the pool. The money of the supporters stays with their projects.
//!
//! Amounts are whole numbers of the test money's smallest unit (10,000,000 of
//! them make one test XLM). Times are the network's own clock, in seconds.
//!
//! A `///` note travels inside the published program, and its room costs rent.
//! So only the calls have one; every other note is a plain `//`.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error,
    token::TokenClient, Address, Env, IntoVal, String, Val, Vec,
};

#[cfg(test)]
mod test;

const ONE_TEST_XLM: i128 = 10_000_000;
// The least that one `support` or one `add_to_pool` brings.
pub const LEAST_AMOUNT: i128 = ONE_TEST_XLM;
// The three limits below keep pool x pairs under 5 x 10^37, and an i128 holds
// up to 1.7 x 10^38. A higher limit needs this sum done again.

// The most one wallet gives to one project, in all.
pub const MOST_SUPPORT: i128 = 1_000_000 * ONE_TEST_XLM;
// The most the pool holds.
pub const MOST_POOL: i128 = 1_000_000 * ONE_TEST_XLM;
// The most wallets that support one project.
pub const MOST_SUPPORTERS: u32 = 1_000_000;
// The most projects in the round. Every sum over the projects is this short.
pub const MOST_PROJECTS: u32 = 8;
// The longest project name, in bytes.
pub const MOST_NAME_BYTES: u32 = 60;
// The longest round, in days.
pub const MOST_DAYS_OPEN: u32 = 60;

// One day of ledgers: one closes about every five seconds.
const DAY: u32 = 17_280;
const DAY_IN_SECONDS: u64 = 24 * 60 * 60;
// A project's and a supporter's record live until this long after the round's
// end, for payments that come late. Every record ends at that one ledger, so
// no later call adds days to it.
const LATE_PAYMENTS: u32 = 30 * DAY;

// The life the constructor gives the contract, which the publish pays once.
const PUBLISH_KEEP: u32 = 14 * DAY;
// A call tops the contract up only when this much or less is left...
const CONTRACT_TOP_UP_BELOW: u32 = 6 * DAY;
// ...and then to this, so no call pays for more than a week of its life.
const CONTRACT_KEEP: u32 = 7 * DAY;

// Every refusal this contract makes, numbered from 900. The test money's own
// refusals (1 to 15) also reach the caller: 10 is a wallet without enough test XLM.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    // The constructor's round was not 1 to `MOST_DAYS_OPEN` days long.
    DaysOutOfRange = 900,
    // The round has ended: no more support, projects or money for the pool.
    RoundOver = 901,
    // The round has not ended: nothing is paid yet.
    RoundNotOver = 902,
    // A project's name is empty or longer than `MOST_NAME_BYTES`.
    NameOutOfRange = 903,
    // The round has `MOST_PROJECTS` projects already.
    TooManyProjects = 904,
    // The receiver is the sponsor, this contract or the money's contract.
    ReceiverNotAllowed = 905,
    // Another project has this receiver already.
    ReceiverTwice = 906,
    // No project has this number.
    NoSuchProject = 907,
    // The sponsor would steer the pool.
    SponsorCannotSupport = 908,
    // The project's own receiver would raise its own match.
    ReceiverCannotSupport = 909,
    // Less than `LEAST_AMOUNT`.
    AmountTooSmall = 910,
    // This wallet's support of the project would be more than `MOST_SUPPORT`.
    TooMuchSupport = 911,
    // The pool would be more than `MOST_POOL`.
    TooMuchInPool = 912,
    // The project has `MOST_SUPPORTERS` supporters already.
    TooManySupporters = 913,
    // Nobody supported this project.
    NothingToPay = 914,
    // This project was paid before.
    AlreadyPaid = 915,
    // The projects earned the whole pool, or the sponsor took the rest before.
    NothingToTakeBack = 916,
}

// One project and its sums.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Project {
    // The project's number: the first one is 1.
    pub number: u32,
    pub name: String,
    pub receiver: Address,
    // All the money its supporters gave.
    pub direct: i128,
    // How many wallets gave it.
    pub supporters: u32,
    // The roots of all its supporters, added.
    pub roots: i128,
    // The worth of all its pairs: for every two supporters, root times root.
    pub pairs: i128,
    pub paid: bool,
}

// The whole round at one moment, as a page reads it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Overview {
    // The sponsor's wallet.
    pub owner: Address,
    pub money_contract: Address,
    // The second the round ends.
    pub ends_at: u64,
    // The network's time at this reading.
    pub now: u64,
    // All the money the sponsor put in. It stays the same when money is paid out.
    pub pool: i128,
    // Whether the sponsor took back what no project earned.
    pub taken_back: bool,
    // By number, the first one first.
    pub projects: Vec<Project>,
    // Each project's match as it stands now, in the same order.
    pub matches: Vec<i128>,
}

// What the contract fixes when it is published.
#[contracttype]
#[derive(Clone)]
struct Rules {
    owner: Address,
    money_contract: Address,
    ends_at: u64,
    // The ledger that every record lives until.
    keep_until: u32,
}

// Each key carries the app's own word, so none is one of OpenZeppelin's.
#[contracttype]
#[derive(Clone)]
enum DataKey {
    MatchRules,
    MatchPool,
    MatchTakenBack,
    // How many projects there are.
    MatchProjects,
    // A project, by number.
    MatchProject(u32),
    // All that a wallet gave to a project.
    MatchSupport(u32, Address),
}

// The sponsor added a project.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProjectAdded {
    #[topic]
    pub project: u32,
    pub name: String,
    pub receiver: Address,
}

// The sponsor put `amount` into the pool, which now holds `pool`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PoolRaised {
    pub amount: i128,
    pub pool: i128,
}

// A wallet gave `amount` to a project, `in_all` with what it gave before.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Supported {
    #[topic]
    pub project: u32,
    #[topic]
    pub who: Address,
    pub amount: i128,
    pub in_all: i128,
}

// A project's support and its match went to its receiver.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Paid {
    #[topic]
    pub project: u32,
    pub receiver: Address,
    pub direct: i128,
    pub from_pool: i128,
}

// The sponsor took back what no project earned.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TakenBack {
    pub amount: i128,
}

#[contract]
pub struct Matching;

#[contractimpl]
impl Matching {
    /// Runs once, when the contract is published: stores the values, sets the round's end, and keeps the contract alive two weeks.
    pub fn __constructor(e: &Env, owner: Address, money_contract: Address, days_open: u32) {
        if days_open == 0 || days_open > MOST_DAYS_OPEN {
            panic_with_error!(e, Error::DaysOutOfRange);
        }
        let rules = Rules {
            owner,
            money_contract,
            ends_at: e.ledger().timestamp() + u64::from(days_open) * DAY_IN_SECONDS,
            keep_until: e.ledger().sequence() + days_open * DAY + LATE_PAYMENTS,
        };
        e.storage().instance().set(&DataKey::MatchRules, &rules);
        e.storage()
            .instance()
            .extend_ttl(PUBLISH_KEEP, PUBLISH_KEEP);
    }

    /// Owner only, before the end: adds a project whose support and match will go to `receiver`.
    pub fn add_project(e: &Env, name: String, receiver: Address) -> Result<(), Error> {
        let rules = rules(e);
        rules.owner.require_auth();
        if is_over(e, &rules) {
            return Err(Error::RoundOver);
        }
        if name.is_empty() || name.len() > MOST_NAME_BYTES {
            return Err(Error::NameOutOfRange);
        }
        let number = project_count(e) + 1;
        if number > MOST_PROJECTS {
            return Err(Error::TooManyProjects);
        }
        if receiver == rules.owner
            || receiver == e.current_contract_address()
            || receiver == rules.money_contract
        {
            return Err(Error::ReceiverNotAllowed);
        }
        if all_projects(e).iter().any(|one| one.receiver == receiver) {
            return Err(Error::ReceiverTwice);
        }
        let project = Project {
            number,
            name: name.clone(),
            receiver: receiver.clone(),
            direct: 0,
            supporters: 0,
            roots: 0,
            pairs: 0,
            paid: false,
        };
        keep_project(e, &rules, &project);
        e.storage().instance().set(&DataKey::MatchProjects, &number);
        ProjectAdded {
            project: number,
            name,
            receiver,
        }
        .publish(e);
        keep_contract_alive(e);
        Ok(())
    }

    /// Owner only, before the end: puts `amount` of the owner's money into the pool.
    pub fn add_to_pool(e: &Env, amount: i128) -> Result<(), Error> {
        let rules = rules(e);
        rules.owner.require_auth();
        if is_over(e, &rules) {
            return Err(Error::RoundOver);
        }
        if amount < LEAST_AMOUNT {
            return Err(Error::AmountTooSmall);
        }
        let before = pool(e);
        if amount > MOST_POOL - before {
            return Err(Error::TooMuchInPool);
        }
        let pool = before + amount;
        e.storage().instance().set(&DataKey::MatchPool, &pool);
        money(e, &rules).transfer(&rules.owner, &e.current_contract_address(), &amount);
        PoolRaised { amount, pool }.publish(e);
        keep_contract_alive(e);
        Ok(())
    }

    /// The supporter only, signing this call, before the end: gives `amount` to a project.
    /// All that one wallet gives to a project counts as one supporter with one sum.
    pub fn support(e: &Env, who: Address, project: u32, amount: i128) -> Result<(), Error> {
        who.require_auth();
        let rules = rules(e);
        if is_over(e, &rules) {
            return Err(Error::RoundOver);
        }
        let mut project = project_of(e, project)?;
        if who == rules.owner {
            return Err(Error::SponsorCannotSupport);
        }
        if who == project.receiver {
            return Err(Error::ReceiverCannotSupport);
        }
        if amount < LEAST_AMOUNT {
            return Err(Error::AmountTooSmall);
        }
        let before = support_of_project(e, project.number, &who);
        if amount > MOST_SUPPORT - before {
            return Err(Error::TooMuchSupport);
        }
        if before == 0 && project.supporters == MOST_SUPPORTERS {
            return Err(Error::TooManySupporters);
        }
        let in_all = before + amount;
        add_support(&mut project, before, in_all);
        keep_project(e, &rules, &project);
        let own = DataKey::MatchSupport(project.number, who.clone());
        keep_record(e, &rules, &own, &in_all);

        // The records are written; now the money.
        money(e, &rules).transfer(&who, &e.current_contract_address(), &amount);
        Supported {
            project: project.number,
            who,
            amount,
            in_all,
        }
        .publish(e);
        keep_contract_alive(e);
        Ok(())
    }

    /// Anyone, after the end: sends a project's support and its match to its receiver, once.
    pub fn pay(e: &Env, project: u32) -> Result<(), Error> {
        let rules = rules(e);
        if !is_over(e, &rules) {
            return Err(Error::RoundNotOver);
        }
        let mut project = project_of(e, project)?;
        if project.supporters == 0 {
            return Err(Error::NothingToPay);
        }
        if project.paid {
            return Err(Error::AlreadyPaid);
        }
        let from_pool = match_of(pool(e), project.pairs, pairs_of(&all_projects(e)));
        project.paid = true;
        keep_project(e, &rules, &project);
        money(e, &rules).transfer(
            &e.current_contract_address(),
            &project.receiver,
            &(project.direct + from_pool),
        );
        Paid {
            project: project.number,
            receiver: project.receiver,
            direct: project.direct,
            from_pool,
        }
        .publish(e);
        keep_contract_alive(e);
        Ok(())
    }

    /// Owner only, after the end: takes back what no project earned, once. The projects can be paid before or after it.
    pub fn take_back(e: &Env) -> Result<(), Error> {
        let rules = rules(e);
        rules.owner.require_auth();
        if !is_over(e, &rules) {
            return Err(Error::RoundNotOver);
        }
        let pool = pool(e);
        let earned: i128 = matches_of(e, pool, &all_projects(e)).iter().sum();
        let amount = pool - earned;
        if amount == 0 || is_taken_back(e) {
            return Err(Error::NothingToTakeBack);
        }
        e.storage().instance().set(&DataKey::MatchTakenBack, &true);
        money(e, &rules).transfer(&e.current_contract_address(), &rules.owner, &amount);
        TakenBack { amount }.publish(e);
        keep_contract_alive(e);
        Ok(())
    }

    /// Anyone: the round, its projects and what each would earn now, all at one moment.
    pub fn overview(e: &Env) -> Overview {
        let Rules {
            owner,
            money_contract,
            ends_at,
            ..
        } = rules(e);
        let (pool, projects) = (pool(e), all_projects(e));
        Overview {
            owner,
            money_contract,
            ends_at,
            now: e.ledger().timestamp(),
            pool,
            taken_back: is_taken_back(e),
            matches: matches_of(e, pool, &projects),
            projects,
        }
    }

    /// Anyone: how much `who` gave to each project, the first project first.
    pub fn support_of(e: &Env, who: Address) -> Vec<i128> {
        let mut given = Vec::new(e);
        for number in 1..=project_count(e) {
            given.push_back(support_of_project(e, number, &who));
        }
        given
    }
}

// ---- The sums: the page works them out the same way, in `lib/match-fund/sums.ts` ----

// The largest whole number whose square is not above `amount`: tries large steps first and keeps each one that still fits.
fn root_of(amount: i128) -> i128 {
    let mut root = 0;
    let mut step = 1_i128 << 62;
    while step > 0 {
        let next = root + step;
        if next * next <= amount {
            root = next;
        }
        step /= 2;
    }
    root
}

// Puts one wallet's support, `before` until now and `in_all` from now on, into a project's sums.
fn add_support(project: &mut Project, before: i128, in_all: i128) {
    let (old_root, new_root) = (root_of(before), root_of(in_all));
    // This wallet makes a pair with every other supporter, so its pairs grow by its new part of the root.
    let others = project.roots - old_root;
    project.pairs += (new_root - old_root) * others;
    project.roots = others + new_root;
    project.direct += in_all - before;
    if before == 0 {
        project.supporters += 1;
    }
}

// A project's part of the pool, rounded down.
fn match_of(pool: i128, pairs: i128, all_pairs: i128) -> i128 {
    if all_pairs == 0 {
        return 0;
    }
    pool * pairs / all_pairs
}

fn pairs_of(projects: &Vec<Project>) -> i128 {
    projects.iter().map(|project| project.pairs).sum()
}

fn matches_of(e: &Env, pool: i128, projects: &Vec<Project>) -> Vec<i128> {
    let all_pairs = pairs_of(projects);
    let mut matches = Vec::new(e);
    for project in projects.iter() {
        matches.push_back(match_of(pool, project.pairs, all_pairs));
    }
    matches
}

// ---- The records ----

fn rules(e: &Env) -> Rules {
    e.storage().instance().get(&DataKey::MatchRules).unwrap()
}

fn money<'a>(e: &Env, rules: &Rules) -> TokenClient<'a> {
    TokenClient::new(e, &rules.money_contract)
}

fn is_over(e: &Env, rules: &Rules) -> bool {
    e.ledger().timestamp() >= rules.ends_at
}

// All that the sponsor put in. Nothing ever lowers it: the matches are worked out from it.
fn pool(e: &Env) -> i128 {
    e.storage().instance().get(&DataKey::MatchPool).unwrap_or(0)
}

fn is_taken_back(e: &Env) -> bool {
    e.storage().instance().has(&DataKey::MatchTakenBack)
}

fn project_count(e: &Env) -> u32 {
    e.storage()
        .instance()
        .get(&DataKey::MatchProjects)
        .unwrap_or(0)
}

fn project_of(e: &Env, number: u32) -> Result<Project, Error> {
    e.storage()
        .persistent()
        .get(&DataKey::MatchProject(number))
        .ok_or(Error::NoSuchProject)
}

// Every project, by number: at most `MOST_PROJECTS`.
fn all_projects(e: &Env) -> Vec<Project> {
    let mut projects = Vec::new(e);
    for number in 1..=project_count(e) {
        projects.push_back(project_of(e, number).unwrap());
    }
    projects
}

fn support_of_project(e: &Env, project: u32, who: &Address) -> i128 {
    e.storage()
        .persistent()
        .get(&DataKey::MatchSupport(project, who.clone()))
        .unwrap_or(0)
}

fn keep_project(e: &Env, rules: &Rules, project: &Project) {
    keep_record(e, rules, &DataKey::MatchProject(project.number), project);
}

// Writes a record that lives until the round's own last ledger. A payment even later finds it all the same.
fn keep_record<V: IntoVal<Env, Val>>(e: &Env, rules: &Rules, name: &DataKey, value: &V) {
    e.storage().persistent().set(name, value);
    let left = rules.keep_until.saturating_sub(e.ledger().sequence());
    if left > 0 {
        e.storage().persistent().extend_ttl(name, left, left);
    }
}

fn keep_contract_alive(e: &Env) {
    e.storage()
        .instance()
        .extend_ttl(CONTRACT_TOP_UP_BELOW, CONTRACT_KEEP);
}
