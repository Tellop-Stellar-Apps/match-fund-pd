//! The match fund against the test money's real contract (the Stellar Asset
//! Contract that the SDK registers), never a stand-in for it.
extern crate std;

use std::{collections::BTreeMap, rc::Rc, vec, vec::Vec as List};

use super::*;
use soroban_sdk::{
    testutils::{
        storage::Persistent as _, Address as _, AuthorizedFunction, AuthorizedInvocation,
        Deployer as _, EnvTestConfig, Events as _, Ledger as _, MockAuth, MockAuthInvoke,
    },
    token::StellarAssetClient,
    xdr, Event as _, InvokeError, Symbol, TryFromVal,
};

const XLM: i128 = ONE_TEST_XLM;
const DAYS: u32 = 14;
const ROUND: u64 = DAYS as u64 * DAY_IN_SECONDS;
/// The test network's own numbers on 2026-12-24.
const NOW: u64 = 1_798_100_000;
const LEDGER: u32 = 6_415_122;
const LONGEST_LIFE: u32 = 180 * DAY;

/// The money's own refusal of a wallet without enough of it.
const MONEY_NOT_ENOUGH: u32 = 10;
/// The money's own refusal of a wallet that did not accept this money first.
const MONEY_NOT_ACCEPTED: u32 = 13;

struct Fund {
    e: Env,
    matching: MatchingClient<'static>,
    money: TokenClient<'static>,
    owner: Address,
}

/// A test environment with the test network's clock and lives, that writes no snapshot files.
fn new_env() -> Env {
    let e = Env::new_with_config(EnvTestConfig {
        capture_snapshot_at_drop: false,
    });
    e.ledger().with_mut(|ledger| {
        ledger.timestamp = NOW;
        ledger.sequence_number = LEDGER;
        ledger.max_entry_ttl = LONGEST_LIFE;
        ledger.min_persistent_entry_ttl = 7 * DAY;
        ledger.min_temp_entry_ttl = DAY;
    });
    e
}

fn publish(e: &Env, owner: &Address, money: &Address, days: u32) -> MatchingClient<'static> {
    let values = MatchingArgs::__constructor(owner, money, &days);
    MatchingClient::new(e, &e.register(Matching, values))
}

/// A published fund, then every signature mocked. The contract is registered
/// first: a constructor that asked for a signature fails here, as at publish.
fn fund_for(days: u32) -> Fund {
    let e = new_env();
    let owner = Address::generate(&e);
    let money = e
        .register_stellar_asset_contract_v2(Address::generate(&e))
        .address();
    let matching = publish(&e, &owner, &money, days);
    e.mock_all_auths();
    let fund = Fund {
        money: TokenClient::new(&e, &money),
        e,
        matching,
        owner,
    };
    fund.give(&fund.owner, MOST_POOL + XLM);
    fund
}

fn fund() -> Fund {
    fund_for(DAYS)
}

/// A fund with this pool and this many projects.
fn fund_with(pool: i128, projects: u32) -> Fund {
    let fund = fund();
    if pool > 0 {
        fund.matching.add_to_pool(&pool);
    }
    for _ in 0..projects {
        fund.project();
    }
    fund
}

impl Fund {
    /// A new wallet with this much test money.
    fn wallet(&self, amount: i128) -> Address {
        let wallet = Address::generate(&self.e);
        self.give(&wallet, amount);
        wallet
    }
    fn give(&self, wallet: &Address, amount: i128) {
        StellarAssetClient::new(&self.e, &self.money.address).mint(wallet, &amount);
    }
    /// Adds a project with a new receiver, and answers that receiver.
    fn project(&self) -> Address {
        let receiver = Address::generate(&self.e);
        self.matching.add_project(&self.text("Garden"), &receiver);
        receiver
    }
    fn text(&self, words: &str) -> String {
        String::from_str(&self.e, words)
    }
    /// A new wallet gives this much to a project.
    fn supporter(&self, project: u32, amount: i128) -> Address {
        let who = self.wallet(amount);
        self.matching.support(&who, &project, &amount);
        who
    }
    fn try_support(&self, who: &Address, project: u32, amount: i128) -> Result<(), Refused> {
        refused(self.matching.try_support(who, &project, &amount))
    }
    fn try_pay(&self, project: u32) -> Result<(), Refused> {
        refused(self.matching.try_pay(&project))
    }
    fn try_take_back(&self) -> Result<(), Refused> {
        refused(self.matching.try_take_back())
    }
    fn read(&self, project: u32) -> Project {
        self.matching.overview().projects.get(project - 1).unwrap()
    }
    fn matches(&self) -> List<i128> {
        self.matching.overview().matches.iter().collect()
    }
    /// What the contract holds.
    fn held(&self) -> i128 {
        self.money.balance(&self.matching.address)
    }
    fn end(&self) {
        wait(&self.e, ROUND);
    }
    /// Runs `inside` as the contract, to write a record that only a million calls could make.
    fn as_contract<T>(&self, inside: impl FnOnce() -> T) -> T {
        self.e.as_contract(&self.matching.address, inside)
    }
}

/// Time passes at the network's pace: a ledger every five seconds.
fn wait(e: &Env, seconds: u64) {
    e.ledger().with_mut(|ledger| {
        ledger.timestamp += seconds;
        ledger.sequence_number += (seconds / 5) as u32;
    });
}

/// Why a call was refused.
#[derive(Debug, Eq, PartialEq)]
enum Refused {
    /// By the fund, with its own number.
    Fund(Error),
    /// By the money's contract, with that contract's number.
    Money(u32),
    /// By the network: somebody did not sign.
    NotSigned,
}

fn refused<T: core::fmt::Debug, C: core::fmt::Debug>(
    answer: Result<Result<T, C>, Result<Error, InvokeError>>,
) -> Result<(), Refused> {
    match answer {
        Ok(_) => Ok(()),
        Err(Ok(error)) => Err(Refused::Fund(error)),
        Err(Err(InvokeError::Contract(number))) => Err(Refused::Money(number)),
        Err(Err(InvokeError::Abort)) => Err(Refused::NotSigned),
    }
}

fn no(error: Error) -> Result<(), Refused> {
    Err(Refused::Fund(error))
}

/// A small fixed-seed generator (xorshift), so a failure can be run again.
fn dice(seed: u64) -> impl FnMut(u64) -> u64 {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
    move |below| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state % below
    }
}

// ---- The sums ----

/// The example worked out by hand. `tests/match-sums.test.mjs` holds the same
/// numbers for the page's own sums; change both or neither.
///
///   pool 100 test XLM
///   Garden:  1, 1 and 5      roots 3162, 3162, 7071
///            pairs 3162 x 3162 + 3162 x 7071 + 3162 x 7071 = 54,715,248
///   Library: 5, and 2 + 3    roots 7071, 7071 (a wallet that gives twice is one supporter)
///            pairs 7071 x 7071 = 49,999,041
///   Bench:   90              root 30000, no pair
///   all pairs 104,714,289
///   Garden  1,000,000,000 x 54,715,248 / 104,714,289 = 522,519,405, rounded down
///   Library 1,000,000,000 x 49,999,041 / 104,714,289 = 477,480,594, rounded down
///   left    1
#[test]
fn the_example_worked_out_by_hand() {
    let fund = fund();
    let receivers: List<Address> = (0..3).map(|_| fund.project()).collect();
    fund.matching.add_to_pool(&(100 * XLM));
    let ada = fund.wallet(100 * XLM);
    for (project, amount) in [(1, 1), (2, 5), (3, 90)] {
        fund.matching.support(&ada, &project, &(amount * XLM));
    }
    let bo = fund.wallet(100 * XLM);
    for (project, amount) in [(2, 2), (1, 1), (2, 3)] {
        fund.matching.support(&bo, &project, &(amount * XLM));
    }
    fund.supporter(1, 5 * XLM);

    let overview = fund.matching.overview();
    let sums: List<(i128, u32, i128, i128)> = overview
        .projects
        .iter()
        .map(|one| (one.direct, one.supporters, one.roots, one.pairs))
        .collect();
    assert_eq!(
        sums,
        vec![
            (70_000_000, 3, 13_395, 54_715_248),
            (100_000_000, 2, 14_142, 49_999_041),
            (900_000_000, 1, 30_000, 0),
        ]
    );
    assert_eq!(fund.matches(), vec![522_519_405, 477_480_594, 0]);
    assert_eq!(
        fund.matching.support_of(&bo).iter().collect::<List<i128>>(),
        vec![XLM, 5 * XLM, 0]
    );

    fund.end();
    for project in 1..=3 {
        fund.matching.pay(&project);
    }
    let paid: List<i128> = receivers
        .iter()
        .map(|one| fund.money.balance(one))
        .collect();
    assert_eq!(paid, vec![592_519_405, 577_480_594, 900_000_000]);
    assert_eq!(fund.held(), 1);
    let before = fund.money.balance(&fund.owner);
    fund.matching.take_back();
    assert_eq!(fund.money.balance(&fund.owner), before + 1);
    assert_eq!(fund.held(), 0);
}

#[test]
fn ten_people_with_one_beat_one_person_with_ten() {
    let fund = fund_with(1_000 * XLM, 2);
    for _ in 0..10 {
        fund.supporter(1, XLM);
    }
    fund.supporter(2, 10 * XLM);
    assert_eq!(fund.read(1).direct, fund.read(2).direct);
    assert_eq!(fund.matches(), vec![1_000 * XLM, 0]);
    // A second person beside the one with 10 earns a little: 1 pair against 45.
    fund.supporter(2, XLM);
    assert_eq!(fund.matches(), vec![9_343_358_066, 656_641_933]);
}

#[test]
fn one_supporter_earns_no_match_and_the_receiver_still_gets_the_support() {
    let fund = fund_with(50 * XLM, 0);
    let receiver = fund.project();
    fund.supporter(1, 12_345_678);
    assert_eq!(fund.matches(), vec![0]);
    fund.end();
    fund.matching.pay(&1);
    assert_eq!(fund.money.balance(&receiver), 12_345_678);
    fund.matching.take_back();
    assert_eq!(fund.money.balance(&fund.owner), MOST_POOL + XLM);
    assert_eq!(fund.held(), 0);
}

#[test]
fn a_wallet_that_gives_twice_is_one_supporter_with_one_sum() {
    let fund = fund_with(100 * XLM, 2);
    let ada = fund.wallet(100 * XLM);
    fund.matching.support(&ada, &1, &(4 * XLM));
    fund.matching.support(&ada, &1, &(6 * XLM));
    let read = fund.read(1);
    assert_eq!((read.supporters, read.pairs), (1, 0));
    assert_eq!(fund.matches(), vec![0, 0]);

    // In two parts or in one, with another supporter in between: the same sums.
    fund.supporter(1, 3 * XLM);
    fund.matching.support(&ada, &1, &(7 * XLM));
    fund.supporter(2, 3 * XLM);
    fund.supporter(2, 17 * XLM);
    let (parts, whole) = (fund.read(1), fund.read(2));
    assert_eq!(
        (parts.direct, parts.supporters, parts.roots, parts.pairs),
        (whole.direct, whole.supporters, whole.roots, whole.pairs)
    );
}

#[test]
fn a_root_is_the_largest_whole_number_whose_square_fits() {
    for root in (0..3_000).chain([3_162, 7_071, 3_162_277, 3_162_278, i128::from(u32::MAX)]) {
        let square = root * root;
        assert_eq!(root_of(square), root);
        assert_eq!(root_of(square + 2 * root), root);
        assert_eq!(root_of(square + 2 * root + 1), root + 1);
        if root > 0 {
            assert_eq!(root_of(square - 1), root - 1);
        }
    }
    assert_eq!(root_of(LEAST_AMOUNT), 3_162);
    assert_eq!(root_of(MOST_SUPPORT), 3_162_277);
    let mut next = dice(7);
    for _ in 0..3_000 {
        let amount = i128::from(next(MOST_SUPPORT as u64 + 1));
        assert_eq!(root_of(amount), amount.isqrt());
    }
}

/// Were the match worked out as (the sum of the roots) squared minus the money
/// given, the first case below would lose: the root is rounded down and the money is not.
#[test]
fn more_support_never_makes_a_projects_match_smaller() {
    let fund = fund_with(100 * XLM, 2);
    for _ in 0..2 {
        fund.supporter(2, 5 * XLM);
    }
    fund.supporter(1, XLM);
    let rich = fund.supporter(1, 3_000 * XLM);
    let before = fund.matches()[0];
    fund.give(&rich, XLM);
    fund.matching.support(&rich, &1, &XLM);
    assert!(fund.matches()[0] >= before);

    let mut next = dice(11);
    let wallets: List<Address> = (0..4).map(|_| fund.wallet(MOST_SUPPORT)).collect();
    for _ in 0..200 {
        let project = next(2) as usize;
        let before = fund.matches()[project];
        let size = 10_i128.pow(next(4) as u32);
        let amount = XLM + i128::from(next(size as u64 * XLM as u64));
        fund.matching
            .support(&wallets[next(4) as usize], &(project as u32 + 1), &amount);
        assert!(fund.matches()[project] >= before);
    }
}

// ---- What fixes the matches ----

/// Three projects with a match each and some dust, at the end of the round; the receivers by number.
fn a_round_at_its_end() -> (Fund, List<Address>) {
    let fund = fund_with(100 * XLM, 0);
    let receivers: List<Address> = (0..3).map(|_| fund.project()).collect();
    for (project, amounts) in [(1, [1, 1, 5]), (2, [5, 5, 2]), (3, [90, 1, 1])] {
        for amount in amounts {
            fund.supporter(project, amount * XLM);
        }
    }
    fund.end();
    (fund, receivers)
}

/// Every order of the numbers 0 to `count` - 1.
fn orders(count: usize) -> List<List<usize>> {
    if count == 0 {
        return vec![vec![]];
    }
    let mut all = vec![];
    for shorter in orders(count - 1) {
        for at in 0..count {
            let mut order = shorter.clone();
            order.insert(at, count - 1);
            all.push(order);
        }
    }
    all
}

#[test]
fn every_order_of_payments_gives_each_project_the_same() {
    let orders = orders(4);
    assert_eq!(orders.len(), 24);
    for order in orders {
        let (fund, receivers) = a_round_at_its_end();
        let (matches, sponsor) = (fund.matches(), fund.money.balance(&fund.owner));
        let earned: i128 = matches.iter().sum();
        let left = 100 * XLM - earned;
        // Three parts, each rounded down by less than one unit.
        assert!((1..3).contains(&left));
        for step in order {
            // Steps 0 to 2 pay a project; step 3 is the sponsor's.
            if step == 3 {
                fund.matching.take_back();
                assert_eq!(fund.money.balance(&fund.owner), sponsor + left);
            } else {
                fund.matching.pay(&(step as u32 + 1));
                let expected = fund.read(step as u32 + 1).direct + matches[step];
                assert_eq!(fund.money.balance(&receivers[step]), expected);
            }
            // Money that somebody sends past the fund's calls changes no sum.
            fund.give(&fund.matching.address, 3 * XLM);
            assert_eq!(fund.matches(), matches);
        }
        assert_eq!(fund.held(), 4 * 3 * XLM);
    }
}

#[test]
fn after_the_end_nothing_can_change_a_match() {
    let (fund, _) = a_round_at_its_end();
    let (matches, held) = (fund.matches(), fund.held());
    let ada = fund.wallet(100 * XLM);
    assert_eq!(fund.try_support(&ada, 1, XLM), no(Error::RoundOver));
    assert_eq!(
        refused(fund.matching.try_add_to_pool(&XLM)),
        no(Error::RoundOver)
    );
    let late = fund.matching.try_add_project(&fund.text("Late"), &ada);
    assert_eq!(refused(late), no(Error::RoundOver));
    assert_eq!((fund.matches(), fund.held()), (matches, held));
    assert_eq!(fund.money.balance(&ada), 100 * XLM);
}

/// A limit of the rule, not a fault in the sums: nobody can see that the late
/// project's receiver and its two supporters are the sponsor's own wallets.
///
///   ten people with 1:   pairs 45 x 3162 x 3162 = 449,920,980
///   two wallets with 100: pair 31622 x 31622 = 999,950,884
///   the late match  1,000,000,000 x 999,950,884 / 1,449,871,864 = 689,682,246
#[test]
fn in_the_last_second_a_sponsor_with_more_wallets_earns_back_most_of_the_pool() {
    let fund = fund_with(100 * XLM, 1);
    for _ in 0..10 {
        fund.supporter(1, XLM);
    }
    assert_eq!(fund.matches(), vec![100 * XLM]);
    wait(&fund.e, ROUND - 1);
    let second_wallet = fund.project();
    fund.supporter(2, 100 * XLM);
    fund.supporter(2, 100 * XLM);
    assert_eq!(fund.matches(), vec![310_317_753, 689_682_246]);
    wait(&fund.e, 1);
    fund.matching.pay(&1);
    fund.matching.pay(&2);
    assert_eq!(fund.money.balance(&second_wallet), 200 * XLM + 689_682_246);
    // What the ten gave is where they gave it.
    assert_eq!(
        fund.money.balance(&fund.read(1).receiver),
        10 * XLM + 310_317_753
    );
}

#[test]
fn the_round_ends_at_its_second_and_not_before() {
    let fund = fund_with(10 * XLM, 1);
    let ada = fund.wallet(100 * XLM);
    assert_eq!(fund.matching.overview().ends_at, NOW + ROUND);
    wait(&fund.e, ROUND - 1);
    assert_eq!(fund.try_support(&ada, 1, XLM), Ok(()));
    fund.matching.add_to_pool(&XLM);
    fund.project();
    assert_eq!(fund.try_pay(1), no(Error::RoundNotOver));
    assert_eq!(fund.try_take_back(), no(Error::RoundNotOver));
    wait(&fund.e, 1);
    assert_eq!(fund.try_support(&ada, 1, XLM), no(Error::RoundOver));
    assert_eq!(
        refused(fund.matching.try_add_to_pool(&XLM)),
        no(Error::RoundOver)
    );
    let late = fund.matching.try_add_project(&fund.text("Late"), &ada);
    assert_eq!(refused(late), no(Error::RoundOver));
    assert_eq!(fund.try_pay(1), Ok(()));
    assert_eq!(fund.try_take_back(), Ok(()));
}

// ---- The largest numbers ----

#[test]
fn the_largest_round_overflows_nothing() {
    let fund = fund_with(MOST_POOL, 0);
    let receivers: List<Address> = (0..MOST_PROJECTS).map(|_| fund.project()).collect();
    // A million wallets with a million test XLM each, in every project: the last one still comes by a real call.
    let (root, others) = (3_162_277_i128, i128::from(MOST_SUPPORTERS) - 1);
    for number in 1..=MOST_PROJECTS {
        let project = Project {
            direct: others * MOST_SUPPORT,
            supporters: MOST_SUPPORTERS - 1,
            roots: others * root,
            pairs: others * (others - 1) / 2 * root * root,
            ..fund.read(number)
        };
        fund.as_contract(|| keep_project(&fund.e, &rules(&fund.e), &project));
        fund.give(&fund.matching.address, project.direct);
        fund.supporter(number, MOST_SUPPORT);
    }
    let read = fund.read(1);
    assert_eq!(read.supporters, MOST_SUPPORTERS);
    assert_eq!(read.pairs, 4_999_992_912_366_587_635_500_000);
    assert!(MOST_POOL.checked_mul(read.pairs).unwrap() < i128::MAX / 3);
    assert_eq!(fund.matches(), vec![MOST_POOL / 8; 8]);

    // One more wallet has no place.
    let late = fund.wallet(XLM);
    assert_eq!(
        fund.try_support(&late, 1, XLM),
        no(Error::TooManySupporters)
    );
    assert_eq!(fund.money.balance(&late), XLM);

    fund.end();
    for (at, receiver) in receivers.iter().enumerate() {
        fund.matching.pay(&(at as u32 + 1));
        let expected = i128::from(MOST_SUPPORTERS) * MOST_SUPPORT + MOST_POOL / 8;
        assert_eq!(fund.money.balance(receiver), expected);
    }
    assert_eq!(fund.held(), 0);
    assert_eq!(fund.try_take_back(), no(Error::NothingToTakeBack));
}

/// One project with every pair there can be takes the whole pool: the largest product of all.
#[test]
fn a_full_project_beside_the_smallest_pair_takes_all_but_dust() {
    let full = 4_999_992_912_366_587_635_500_000_i128;
    let smallest = 3_162 * 3_162;
    let all = full + smallest;
    assert_eq!(match_of(MOST_POOL, full, full), MOST_POOL);
    assert_eq!(match_of(MOST_POOL, full, all), MOST_POOL - 1);
    assert_eq!(match_of(MOST_POOL, smallest, all), 0);
}

#[test]
fn a_wallet_that_supports_already_may_add_to_a_full_project() {
    let fund = fund_with(0, 1);
    let ada = fund.supporter(1, XLM);
    let project = Project {
        supporters: MOST_SUPPORTERS,
        ..fund.read(1)
    };
    fund.as_contract(|| keep_project(&fund.e, &rules(&fund.e), &project));
    fund.give(&ada, XLM);
    assert_eq!(fund.try_support(&ada, 1, XLM), Ok(()));
    assert_eq!(fund.read(1).supporters, MOST_SUPPORTERS);
}

// ---- Who signs ----

/// What a wallet signs for a call that also moves its money into the fund.
fn signed_with_transfer(
    fund: &Fund,
    call: &str,
    args: Vec<Val>,
    from: &Address,
    amount: i128,
) -> AuthorizedInvocation {
    let e = &fund.e;
    AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            fund.matching.address.clone(),
            Symbol::new(e, call),
            args,
        )),
        sub_invocations: vec![AuthorizedInvocation {
            function: AuthorizedFunction::Contract((
                fund.money.address.clone(),
                Symbol::new(e, "transfer"),
                (from, &fund.matching.address, amount).into_val(e),
            )),
            sub_invocations: vec![],
        }],
    }
}

fn signed_alone(fund: &Fund, call: &str, args: Vec<Val>) -> AuthorizedInvocation {
    AuthorizedInvocation {
        function: AuthorizedFunction::Contract((
            fund.matching.address.clone(),
            Symbol::new(&fund.e, call),
            args,
        )),
        sub_invocations: vec![],
    }
}

#[test]
fn each_call_asks_one_wallet_once_and_a_payment_asks_nobody() {
    let fund = fund();
    let (e, owner) = (&fund.e, &fund.owner);
    let (name, receiver) = (fund.text("Garden"), Address::generate(e));
    fund.matching.add_project(&name, &receiver);
    let agreed = signed_alone(&fund, "add_project", (&name, &receiver).into_val(e));
    assert_eq!(e.auths(), vec![(owner.clone(), agreed)]);

    fund.matching.add_to_pool(&(9 * XLM));
    let args = (9 * XLM,).into_val(e);
    let agreed = signed_with_transfer(&fund, "add_to_pool", args, owner, 9 * XLM);
    assert_eq!(e.auths(), vec![(owner.clone(), agreed)]);

    let ada = fund.wallet(5 * XLM);
    fund.matching.support(&ada, &1, &(5 * XLM));
    let args = (&ada, 1_u32, 5 * XLM).into_val(e);
    let agreed = signed_with_transfer(&fund, "support", args, &ada, 5 * XLM);
    assert_eq!(e.auths(), vec![(ada, agreed)]);

    fund.end();
    e.set_auths(&[]);
    fund.matching.pay(&1);
    assert_eq!(e.auths(), vec![]);
    assert_eq!(fund.money.balance(&receiver), 5 * XLM);

    e.mock_all_auths();
    fund.matching.take_back();
    let agreed = signed_alone(&fund, "take_back", ().into_val(e));
    assert_eq!(e.auths(), vec![(owner.clone(), agreed)]);
}

/// Mocks `signer`'s signature, and no other, for this call and the money it moves from `from`.
fn only_signed_by(
    fund: &Fund,
    signer: &Address,
    call: &str,
    args: Vec<Val>,
    from: &Address,
    amount: i128,
) {
    let e = &fund.e;
    e.mock_auths(&[MockAuth {
        address: signer,
        invoke: &MockAuthInvoke {
            contract: &fund.matching.address,
            fn_name: call,
            args,
            sub_invokes: &[MockAuthInvoke {
                contract: &fund.money.address,
                fn_name: "transfer",
                args: (from, &fund.matching.address, amount).into_val(e),
                sub_invokes: &[],
            }],
        },
    }]);
}

#[test]
fn nobody_gives_another_wallets_money() {
    let fund = fund_with(0, 1);
    let e = &fund.e;
    let (ada, mallory) = (fund.wallet(9 * XLM), fund.wallet(9 * XLM));
    let args = |amount: i128| (&ada, 1_u32, amount).into_val(e);
    e.set_auths(&[]);
    assert_eq!(fund.try_support(&ada, 1, XLM), Err(Refused::NotSigned));
    only_signed_by(&fund, &mallory, "support", args(XLM), &ada, XLM);
    assert_eq!(fund.try_support(&ada, 1, XLM), Err(Refused::NotSigned));
    // What Ada signed for 1 does not carry 2.
    only_signed_by(&fund, &ada, "support", args(XLM), &ada, XLM);
    assert_eq!(fund.try_support(&ada, 1, 2 * XLM), Err(Refused::NotSigned));
    assert_eq!(fund.money.balance(&ada), 9 * XLM);
    assert_eq!(fund.read(1).supporters, 0);
    only_signed_by(&fund, &ada, "support", args(XLM), &ada, XLM);
    assert_eq!(fund.try_support(&ada, 1, XLM), Ok(()));
}

#[test]
fn only_the_sponsor_adds_projects_raises_the_pool_and_takes_back() {
    let fund = fund_with(5 * XLM, 1);
    let e = &fund.e;
    let mallory = fund.wallet(9 * XLM);
    let name = fund.text("Mine");
    let add_project = || refused(fund.matching.try_add_project(&name, &mallory));
    let add_to_pool = || refused(fund.matching.try_add_to_pool(&XLM));
    let by_mallory = |call: &str, args: Vec<Val>| {
        only_signed_by(&fund, &mallory, call, args, &mallory, XLM);
    };
    e.set_auths(&[]);
    assert_eq!(add_project(), Err(Refused::NotSigned));
    assert_eq!(add_to_pool(), Err(Refused::NotSigned));
    by_mallory("add_project", (&name, &mallory).into_val(e));
    assert_eq!(add_project(), Err(Refused::NotSigned));
    by_mallory("add_to_pool", (XLM,).into_val(e));
    assert_eq!(add_to_pool(), Err(Refused::NotSigned));
    fund.end();
    by_mallory("take_back", ().into_val(e));
    assert_eq!(fund.try_take_back(), Err(Refused::NotSigned));
    let overview = fund.matching.overview();
    assert_eq!((overview.projects.len(), overview.pool), (1, 5 * XLM));
    assert_eq!(fund.held(), 5 * XLM);
}

/// A fund with the network's native money, between real `G...` wallets, as on the test network.
struct RealFund {
    e: Env,
    matching: MatchingClient<'static>,
    money: TokenClient<'static>,
    owner: Address,
    owner_id: xdr::AccountId,
}

fn real_fund() -> RealFund {
    let e = new_env();
    e.ledger()
        .with_mut(|ledger| ledger.base_reserve = 5_000_000);
    let create = xdr::HostFunction::CreateContract(xdr::CreateContractArgs {
        contract_id_preimage: xdr::ContractIdPreimage::Asset(xdr::Asset::Native),
        executable: xdr::ContractExecutable::StellarAsset,
    });
    let money = e.host().invoke_function(create).unwrap();
    let money = Address::try_from_val(&e, &Val::try_from_val(&e, &money).unwrap()).unwrap();
    let (owner, owner_id) = account(&e, 1, 200 * XLM);
    let matching = publish(&e, &owner, &money, DAYS);
    RealFund {
        money: TokenClient::new(&e, &money),
        e,
        matching,
        owner,
        owner_id,
    }
}

fn account_id(fill: u8) -> xdr::AccountId {
    xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(xdr::Uint256(
        [fill; 32],
    )))
}

fn address_of(e: &Env, id: &xdr::AccountId) -> Address {
    let address = xdr::ScVal::Address(xdr::ScAddress::Account(id.clone()));
    Address::try_from_val(e, &address).unwrap()
}

/// A funded account of the network, with this much native test money.
fn account(e: &Env, fill: u8, balance: i128) -> (Address, xdr::AccountId) {
    let id = account_id(fill);
    let entry = xdr::LedgerEntry {
        last_modified_ledger_seq: 0,
        data: xdr::LedgerEntryData::Account(xdr::AccountEntry {
            account_id: id.clone(),
            balance: balance as i64,
            seq_num: xdr::SequenceNumber(0),
            num_sub_entries: 0,
            inflation_dest: None,
            flags: 0,
            home_domain: Default::default(),
            thresholds: xdr::Thresholds([1, 0, 0, 0]),
            signers: Default::default(),
            ext: xdr::AccountEntryExt::V0,
        }),
        ext: xdr::LedgerEntryExt::V0,
    };
    let at = xdr::LedgerKey::Account(xdr::LedgerKeyAccount {
        account_id: id.clone(),
    });
    e.host()
        .add_ledger_entry(&Rc::new(at), &Rc::new(entry), None)
        .unwrap();
    (address_of(e, &id), id)
}

/// The two steps a wallet takes on the network: a trial run writes down what
/// the sender of the call has to agree to, and some ledgers later the call
/// runs with exactly that and nothing else. In between another wallet gave
/// money and the sponsor raised the pool, so every sum has moved.
#[test]
fn the_sender_of_the_call_is_the_only_one_who_agrees() {
    let set_up = || {
        let fund = real_fund();
        let (receiver, _) = account(&fund.e, 2, XLM);
        let (ada, ada_id) = account(&fund.e, 3, 50 * XLM);
        fund.e.mock_all_auths();
        let name = String::from_str(&fund.e, "Garden");
        fund.matching.add_project(&name, &receiver);
        (fund, receiver, ada, ada_id)
    };
    // Runs one call as its trial run, and answers what its sender has to agree to.
    let trial = |fund: &RealFund, sender: &xdr::AccountId, call: &dyn Fn(&RealFund)| {
        fund.e.host().set_source_account(sender.clone()).unwrap();
        fund.e.mock_all_auths();
        call(fund);
        let asked = fund.e.host().get_recorded_auth_payloads().unwrap();
        assert_eq!(asked.len(), 1);
        // No address: the network's way to say "the one who sends the call".
        assert_eq!(asked[0].address, None);
        xdr::SorobanAuthorizationEntry {
            credentials: xdr::SorobanCredentials::SourceAccount,
            root_invocation: asked[0].invocation.clone(),
        }
    };
    let (trial_run, _, ada, ada_id) = set_up();
    let support = |fund: &RealFund| fund.matching.support(&ada, &1, &(5 * XLM));
    let add_to_pool = |fund: &RealFund| fund.matching.add_to_pool(&(60 * XLM));
    let take_back = |fund: &RealFund| fund.matching.take_back();
    let ada_agrees = trial(&trial_run, &ada_id, &support);
    let sponsor_agrees = trial(&trial_run, &trial_run.owner_id, &add_to_pool);

    let (real, receiver, real_ada, _) = set_up();
    assert_eq!(
        (&real.matching.address, &real_ada),
        (&trial_run.matching.address, &ada)
    );
    let (bo, _) = account(&real.e, 4, 50 * XLM);
    real.matching.support(&bo, &1, &(7 * XLM));
    real.matching.add_to_pool(&(40 * XLM));
    wait(&real.e, 100);
    let run = |sender: &xdr::AccountId, agreed: &[xdr::SorobanAuthorizationEntry]| {
        real.e.host().set_source_account(sender.clone()).unwrap();
        real.e.set_auths(agreed);
    };
    run(&ada_id, &[ada_agrees]);
    support(&real);
    run(&real.owner_id, &[sponsor_agrees]);
    add_to_pool(&real);
    assert_eq!(real.money.balance(&ada), 45 * XLM);
    assert_eq!(real.money.balance(&real.owner), 100 * XLM);

    // After the end anyone's call pays, and no wallet agrees to anything.
    wait(&real.e, ROUND);
    run(&account(&real.e, 5, 20 * XLM).1, &[]);
    real.matching.pay(&1);
    assert_eq!(real.money.balance(&receiver), (1 + 12 + 100) * XLM);

    wait(&trial_run.e, ROUND);
    let again = trial(&trial_run, &trial_run.owner_id, &take_back);
    assert_eq!(again.root_invocation.sub_invocations.len(), 0);
}

/// The network keeps 1 test XLM in every wallet, so support cannot take that one.
#[test]
fn a_real_wallet_needs_one_test_xlm_more_than_it_gives() {
    let fund = real_fund();
    fund.e.mock_all_auths();
    let (receiver, _) = account(&fund.e, 2, XLM);
    let name = String::from_str(&fund.e, "Garden");
    fund.matching.add_project(&name, &receiver);
    let (short, _) = account(&fund.e, 3, 6 * XLM - 1);
    let answer = fund.matching.try_support(&short, &1, &(5 * XLM));
    assert_eq!(refused(answer), Err(Refused::Money(MONEY_NOT_ENOUGH)));
    assert_eq!(fund.matching.overview().projects.get(0).unwrap().direct, 0);
    let (enough, _) = account(&fund.e, 4, 6 * XLM);
    fund.matching.support(&enough, &1, &(5 * XLM));
    assert_eq!(fund.money.balance(&enough), XLM);
}

// ---- Each refusal, and each limit exactly on it and one to each side ----

#[test]
fn a_project_has_a_name_and_a_receiver_of_its_own() {
    let fund = fund();
    let e = &fund.e;
    let add = |name: &str, receiver: &Address| {
        refused(fund.matching.try_add_project(&fund.text(name), receiver))
    };
    let someone = Address::generate(e);
    let longest = "x".repeat(MOST_NAME_BYTES as usize);
    assert_eq!(add("", &someone), no(Error::NameOutOfRange));
    assert_eq!(
        add(&"x".repeat(MOST_NAME_BYTES as usize + 1), &someone),
        no(Error::NameOutOfRange)
    );
    for receiver in [&fund.owner, &fund.matching.address, &fund.money.address] {
        assert_eq!(add("Garden", receiver), no(Error::ReceiverNotAllowed));
    }
    assert_eq!(fund.matching.overview().projects.len(), 0);

    assert_eq!(add(&longest, &someone), Ok(()));
    assert_eq!(add("G", &someone), no(Error::ReceiverTwice));
    assert_eq!(add("G", &Address::generate(e)), Ok(()));
    assert_eq!(add("G", &someone), no(Error::ReceiverTwice));
    assert_eq!(
        fund.read(1),
        Project {
            number: 1,
            name: fund.text(&longest),
            receiver: someone,
            direct: 0,
            supporters: 0,
            roots: 0,
            pairs: 0,
            paid: false,
        }
    );
    for _ in 3..=MOST_PROJECTS {
        assert_eq!(add("G", &Address::generate(e)), Ok(()));
    }
    assert_eq!(add("G", &Address::generate(e)), no(Error::TooManyProjects));
    let numbers: List<u32> = fund
        .matching
        .overview()
        .projects
        .iter()
        .map(|one| one.number)
        .collect();
    assert_eq!(numbers, (1..=8).collect::<List<u32>>());
}

#[test]
fn the_sponsor_and_a_projects_own_receiver_do_not_support_it() {
    let fund = fund();
    let (first, second) = (fund.project(), fund.project());
    fund.give(&first, 10 * XLM);
    assert_eq!(
        fund.try_support(&fund.owner, 1, XLM),
        no(Error::SponsorCannotSupport)
    );
    assert_eq!(
        fund.try_support(&first, 1, XLM),
        no(Error::ReceiverCannotSupport)
    );
    // Another project's receiver is a supporter like any other.
    assert_eq!(fund.try_support(&first, 2, XLM), Ok(()));
    assert_eq!(fund.read(1).supporters, 0);
    assert_eq!(fund.money.balance(&second), 0);
}

#[test]
fn support_names_a_project_there_is() {
    let fund = fund_with(0, 2);
    let ada = fund.wallet(10 * XLM);
    for project in [0, 3, u32::MAX] {
        assert_eq!(
            fund.try_support(&ada, project, XLM),
            no(Error::NoSuchProject)
        );
    }
    assert_eq!(fund.try_support(&ada, 2, XLM), Ok(()));
    fund.end();
    for project in [0, 3, u32::MAX] {
        assert_eq!(fund.try_pay(project), no(Error::NoSuchProject));
    }
}

#[test]
fn one_wallet_gives_a_project_one_to_a_million_test_xlm() {
    let fund = fund_with(0, 2);
    let ada = fund.wallet(3 * MOST_SUPPORT);
    for amount in [i128::MIN, -XLM, 0, 1, LEAST_AMOUNT - 1] {
        assert_eq!(fund.try_support(&ada, 1, amount), no(Error::AmountTooSmall));
    }
    for amount in [MOST_SUPPORT + 1, i128::MAX] {
        assert_eq!(fund.try_support(&ada, 1, amount), no(Error::TooMuchSupport));
    }
    assert_eq!(fund.try_support(&ada, 1, LEAST_AMOUNT), Ok(()));
    // The limit counts all that this wallet gave to this project.
    let rest = MOST_SUPPORT - LEAST_AMOUNT;
    for amount in [rest + 1, MOST_SUPPORT, i128::MAX] {
        assert_eq!(fund.try_support(&ada, 1, amount), no(Error::TooMuchSupport));
    }
    assert_eq!(fund.try_support(&ada, 1, rest), Ok(()));
    assert_eq!(
        fund.try_support(&ada, 1, LEAST_AMOUNT),
        no(Error::TooMuchSupport)
    );
    assert_eq!(fund.try_support(&ada, 2, MOST_SUPPORT), Ok(()));
    assert_eq!(fund.read(1).direct, MOST_SUPPORT);
    assert_eq!(fund.held(), 2 * MOST_SUPPORT);
}

#[test]
fn the_pool_holds_one_to_a_million_test_xlm() {
    let fund = fund();
    let add = |amount: i128| refused(fund.matching.try_add_to_pool(&amount));
    for amount in [i128::MIN, -XLM, 0, LEAST_AMOUNT - 1] {
        assert_eq!(add(amount), no(Error::AmountTooSmall));
    }
    for amount in [MOST_POOL + 1, i128::MAX] {
        assert_eq!(add(amount), no(Error::TooMuchInPool));
    }
    assert_eq!(add(LEAST_AMOUNT), Ok(()));
    assert_eq!(add(MOST_POOL - LEAST_AMOUNT + 1), no(Error::TooMuchInPool));
    assert_eq!(add(MOST_POOL - LEAST_AMOUNT), Ok(()));
    assert_eq!(add(LEAST_AMOUNT), no(Error::TooMuchInPool));
    assert_eq!(fund.matching.overview().pool, MOST_POOL);
    assert_eq!(fund.held(), MOST_POOL);
}

#[test]
fn a_wallet_without_the_money_changes_nothing() {
    let fund = fund_with(0, 1);
    let ada = fund.wallet(5 * XLM - 1);
    let before = fund.matching.overview();
    assert_eq!(
        fund.try_support(&ada, 1, 5 * XLM),
        Err(Refused::Money(MONEY_NOT_ENOUGH))
    );
    assert_eq!(fund.matching.overview(), before);
    assert_eq!(fund.matching.support_of(&ada).get(0), Some(0));
    assert_eq!(fund.money.balance(&ada), 5 * XLM - 1);

    let short = fund.wallet(0);
    fund.money.transfer(&fund.owner, &short, &(MOST_POOL + 1));
    assert_eq!(
        refused(fund.matching.try_add_to_pool(&XLM)),
        Err(Refused::Money(MONEY_NOT_ENOUGH))
    );
    assert_eq!(fund.matching.overview(), before);
}

// ---- After the end ----

#[test]
fn a_project_is_paid_once_and_only_when_it_has_support() {
    let fund = fund_with(10 * XLM, 0);
    let (receiver, _) = (fund.project(), fund.project());
    for _ in 0..2 {
        fund.supporter(1, 5 * XLM);
    }
    fund.end();
    assert_eq!(fund.try_pay(2), no(Error::NothingToPay));
    assert_eq!(fund.try_pay(1), Ok(()));
    assert!(fund.read(1).paid);
    for _ in 0..2 {
        assert_eq!(fund.try_pay(1), no(Error::AlreadyPaid));
    }
    assert_eq!(fund.try_pay(2), no(Error::NothingToPay));
    assert_eq!(fund.money.balance(&receiver), 20 * XLM);
    assert_eq!(fund.held(), 0);
    assert_eq!(fund.try_take_back(), no(Error::NothingToTakeBack));
    assert!(!fund.matching.overview().taken_back);
}

#[test]
fn the_sponsor_takes_back_only_what_no_project_earned_and_only_once() {
    let (fund, _) = a_round_at_its_end();
    let left = 100 * XLM - fund.matches().iter().sum::<i128>();
    let before = fund.money.balance(&fund.owner);
    // No project is paid yet: their money stays.
    let held = fund.held();
    assert_eq!(fund.try_take_back(), Ok(()));
    assert_eq!(fund.held(), held - left);
    assert!(fund.matching.overview().taken_back);
    for _ in 0..2 {
        assert_eq!(fund.try_take_back(), no(Error::NothingToTakeBack));
        assert_eq!(fund.money.balance(&fund.owner), before + left);
    }
    for project in 1..=3 {
        assert_eq!(fund.try_pay(project), Ok(()));
    }
    assert_eq!(fund.held(), 0);
}

#[test]
fn a_round_with_no_support_gives_the_whole_pool_back() {
    let fund = fund_with(7 * XLM, 3);
    fund.end();
    assert_eq!(fund.matches(), vec![0; 3]);
    fund.matching.take_back();
    assert_eq!(fund.money.balance(&fund.owner), MOST_POOL + XLM);
    assert_eq!(fund.held(), 0);
}

#[test]
fn a_round_with_no_pool_pays_the_support_alone() {
    let fund = fund();
    let receiver = fund.project();
    for _ in 0..3 {
        fund.supporter(1, 2 * XLM);
    }
    fund.end();
    assert_eq!(fund.try_take_back(), no(Error::NothingToTakeBack));
    fund.matching.pay(&1);
    assert_eq!(fund.money.balance(&receiver), 6 * XLM);
}

/// A receiver's wallet that is not on the network yet is opened by the payment itself.
#[test]
fn a_payment_opens_a_receivers_wallet_that_is_not_open_yet() {
    let fund = real_fund();
    fund.e.mock_all_auths();
    let receiver = address_of(&fund.e, &account_id(2));
    let name = String::from_str(&fund.e, "Garden");
    fund.matching.add_project(&name, &receiver);
    let (ada, _) = account(&fund.e, 3, 20 * XLM);
    fund.matching.support(&ada, &1, &LEAST_AMOUNT);
    assert!(!receiver.exists());
    wait(&fund.e, ROUND);
    fund.matching.pay(&1);
    assert_eq!(fund.money.balance(&receiver), LEAST_AMOUNT);
}

/// With another money than test XLM a receiver has to accept that money first.
/// One that did not is refused by the money, and holds up nobody else.
#[test]
fn a_receiver_that_cannot_take_the_money_holds_up_nobody() {
    let fund = fund();
    let (closed, _) = account(&fund.e, 9, 5 * XLM);
    fund.matching.add_project(&fund.text("Library"), &closed);
    let open = fund.project();
    fund.matching.add_to_pool(&(10 * XLM + 1));
    for _ in 0..2 {
        fund.supporter(1, 3 * XLM);
        fund.supporter(2, 3 * XLM);
    }
    fund.end();
    let answer = fund.try_pay(1);
    assert_eq!(answer, Err(Refused::Money(MONEY_NOT_ACCEPTED)));
    assert!(!fund.read(1).paid);
    let sponsor = fund.money.balance(&fund.owner);
    fund.matching.take_back();
    assert_eq!(fund.money.balance(&fund.owner), sponsor + 1);
    fund.matching.pay(&2);
    assert_eq!(fund.money.balance(&open), 11 * XLM);
    // Its own money stays in the fund and waits for it.
    assert_eq!(fund.held(), 11 * XLM);
}

// ---- Any order of calls ----

/// What the fund should hold, kept beside the contract's own records.
#[derive(Default)]
struct Expected {
    pool: i128,
    projects: usize,
    /// All that a wallet gave to a project, by project and wallet.
    given: BTreeMap<(usize, usize), i128>,
    paid: [bool; 8],
    taken_back: i128,
}

impl Expected {
    fn direct(&self, project: usize) -> i128 {
        self.of(project).iter().sum()
    }
    fn of(&self, project: usize) -> List<i128> {
        let of_it = self.given.iter().filter(|((to, _), _)| *to == project);
        of_it.map(|(_, amount)| *amount).collect()
    }
    /// The matches by the rule as books write it: the sum of the roots squared, less each root squared.
    fn matches(&self) -> List<i128> {
        let weights: List<i128> = (0..self.projects)
            .map(|project| {
                let roots: List<i128> = self.of(project).iter().map(|one| one.isqrt()).collect();
                let sum: i128 = roots.iter().sum();
                sum * sum - roots.iter().map(|root| root * root).sum::<i128>()
            })
            .collect();
        let all: i128 = weights.iter().sum();
        let part = |weight: &i128| self.pool * weight / all.max(1);
        weights.iter().map(part).collect()
    }
    fn held(&self) -> i128 {
        let matches = self.matches();
        let owed: i128 = (0..self.projects)
            .map(|project| match self.paid[project] {
                true => -matches[project],
                false => self.direct(project),
            })
            .sum();
        self.pool + owed - self.taken_back
    }
}

#[test]
fn no_order_of_calls_makes_or_loses_money() {
    let mut met: List<Result<(), Refused>> = vec![];
    for seed in 1..=5_u64 {
        let fund = fund();
        let start = 40 * XLM;
        let wallets: List<Address> = (0..5).map(|_| fund.wallet(start)).collect();
        let sponsor_start = fund.money.balance(&fund.owner);
        let mut receivers: List<Address> = vec![];
        let mut expected = Expected::default();
        let mut next = dice(seed);
        for step in 0..200 {
            let over = fund.e.ledger().timestamp() >= NOW + ROUND;
            let project = next(expected.projects as u64 + 1) as usize;
            let known = project < expected.projects;
            let (answer, wanted) = match next(16) {
                0 => {
                    let receiver = Address::generate(&fund.e);
                    let name = fund.text("Garden");
                    let answer = refused(fund.matching.try_add_project(&name, &receiver));
                    let wanted = if over {
                        no(Error::RoundOver)
                    } else if expected.projects == 8 {
                        no(Error::TooManyProjects)
                    } else {
                        receivers.push(receiver);
                        expected.projects += 1;
                        Ok(())
                    };
                    (answer, wanted)
                }
                1 => {
                    let amount = i128::from(next(30 * XLM as u64));
                    let answer = refused(fund.matching.try_add_to_pool(&amount));
                    let wanted = if over {
                        no(Error::RoundOver)
                    } else if amount < LEAST_AMOUNT {
                        no(Error::AmountTooSmall)
                    } else {
                        expected.pool += amount;
                        Ok(())
                    };
                    (answer, wanted)
                }
                2..=8 => {
                    let who = next(5) as usize;
                    let amount = i128::from(next(12 * XLM as u64));
                    let answer = fund.try_support(&wallets[who], project as u32 + 1, amount);
                    let given = expected.given.iter().filter(|((_, from), _)| *from == who);
                    let spent: i128 = given.map(|(_, amount)| amount).sum();
                    let wanted = if over {
                        no(Error::RoundOver)
                    } else if !known {
                        no(Error::NoSuchProject)
                    } else if amount < LEAST_AMOUNT {
                        no(Error::AmountTooSmall)
                    } else if spent + amount > start {
                        Err(Refused::Money(MONEY_NOT_ENOUGH))
                    } else {
                        *expected.given.entry((project, who)).or_default() += amount;
                        Ok(())
                    };
                    (answer, wanted)
                }
                9..=11 => {
                    let answer = fund.try_pay(project as u32 + 1);
                    let wanted = if !over {
                        no(Error::RoundNotOver)
                    } else if !known {
                        no(Error::NoSuchProject)
                    } else if expected.of(project).is_empty() {
                        no(Error::NothingToPay)
                    } else if expected.paid[project] {
                        no(Error::AlreadyPaid)
                    } else {
                        expected.paid[project] = true;
                        Ok(())
                    };
                    (answer, wanted)
                }
                12 => {
                    let left = expected.pool - expected.matches().iter().sum::<i128>();
                    let wanted = if !over {
                        no(Error::RoundNotOver)
                    } else if left == 0 || expected.taken_back > 0 {
                        no(Error::NothingToTakeBack)
                    } else {
                        expected.taken_back = left;
                        Ok(())
                    };
                    (fund.try_take_back(), wanted)
                }
                _ => {
                    wait(&fund.e, next(DAY_IN_SECONDS));
                    (Ok(()), Ok(()))
                }
            };
            assert_eq!(answer, wanted);
            if !met.contains(&answer) {
                met.push(answer);
            }

            // Money in is money out and money held, for each wallet and for the fund.
            let overview = fund.matching.overview();
            let matches = expected.matches();
            assert_eq!(overview.matches.iter().collect::<List<i128>>(), matches);
            assert!(matches.iter().sum::<i128>() <= expected.pool);
            assert_eq!(overview.pool, expected.pool);
            assert_eq!(fund.held(), expected.held());
            let sponsor = sponsor_start - expected.pool + expected.taken_back;
            assert_eq!(fund.money.balance(&fund.owner), sponsor);
            for (at, receiver) in receivers.iter().enumerate() {
                let read = overview.projects.get(at as u32).unwrap();
                assert_eq!(read.direct, expected.direct(at));
                assert_eq!(read.supporters as usize, expected.of(at).len());
                assert_eq!(read.paid, expected.paid[at]);
                let paid = if read.paid {
                    read.direct + matches[at]
                } else {
                    0
                };
                assert_eq!(fund.money.balance(receiver), paid);
            }
            for (who, wallet) in wallets.iter().enumerate() {
                let of = |project| expected.given.get(&(project, who)).copied().unwrap_or(0);
                let given: List<i128> = (0..expected.projects).map(of).collect();
                assert_eq!(
                    fund.money.balance(wallet),
                    start - given.iter().sum::<i128>()
                );
                // One wallet's own reading at each step, in turn.
                if step % wallets.len() == who {
                    let read: List<i128> = fund.matching.support_of(wallet).iter().collect();
                    assert_eq!(read, given);
                }
            }
        }

        // Whatever is left to pay is paid, and then the fund holds nothing.
        assert!(fund.e.ledger().timestamp() >= NOW + ROUND);
        for project in 1..=expected.projects as u32 {
            let _ = fund.try_pay(project);
        }
        let _ = fund.try_take_back();
        assert_eq!(fund.held(), 0);
    }
    // The loop is worth something only if it met every end a call can have here.
    for end in [
        no(Error::RoundOver),
        no(Error::RoundNotOver),
        no(Error::TooManyProjects),
        no(Error::NoSuchProject),
        no(Error::AmountTooSmall),
        no(Error::NothingToPay),
        no(Error::AlreadyPaid),
        no(Error::NothingToTakeBack),
        Err(Refused::Money(MONEY_NOT_ENOUGH)),
    ] {
        assert!(met.contains(&end), "never met: {end:?}");
    }
}

// ---- Readings and events ----

#[test]
fn the_overview_gives_the_whole_round_at_one_moment() {
    let fund = fund();
    wait(&fund.e, 50);
    let overview = Overview {
        owner: fund.owner.clone(),
        money_contract: fund.money.address.clone(),
        ends_at: NOW + ROUND,
        now: NOW + 50,
        pool: 0,
        taken_back: false,
        projects: Vec::new(&fund.e),
        matches: Vec::new(&fund.e),
    };
    assert_eq!(fund.matching.overview(), overview);
    let ada = fund.wallet(XLM);
    assert_eq!(fund.matching.support_of(&ada).len(), 0);
}

#[test]
fn each_change_is_told_to_those_who_follow_the_contract() {
    let fund = fund();
    let (e, at) = (&fund.e, &fund.matching.address);
    let told = |event: xdr::ContractEvent| {
        let all = e.events().all().filter_by_contract(at);
        assert!(all.events().contains(&event));
    };
    let (name, receiver) = (fund.text("Garden"), Address::generate(e));
    fund.matching.add_project(&name, &receiver);
    let added = ProjectAdded {
        project: 1,
        name,
        receiver: receiver.clone(),
    };
    told(added.to_xdr(e, at));
    fund.matching.add_to_pool(&(4 * XLM));
    fund.matching.add_to_pool(&(5 * XLM));
    let raised = PoolRaised {
        amount: 5 * XLM,
        pool: 9 * XLM,
    };
    told(raised.to_xdr(e, at));
    let ada = fund.wallet(9 * XLM);
    for (amount, in_all) in [(2, 2), (3, 5)] {
        fund.matching.support(&ada, &1, &(amount * XLM));
        let supported = Supported {
            project: 1,
            who: ada.clone(),
            amount: amount * XLM,
            in_all: in_all * XLM,
        };
        told(supported.to_xdr(e, at));
    }
    fund.supporter(1, 5 * XLM);
    // A project that earns no match leaves the pool to the first one.
    fund.project();
    fund.supporter(2, 5 * XLM);
    fund.end();
    fund.matching.pay(&1);
    let paid = Paid {
        project: 1,
        receiver,
        direct: 10 * XLM,
        from_pool: 9 * XLM,
    };
    told(paid.to_xdr(e, at));

    let fund = fund_with(3 * XLM, 0);
    fund.end();
    fund.matching.take_back();
    let taken = TakenBack { amount: 3 * XLM };
    let all = fund.e.events().all();
    let all = all.filter_by_contract(&fund.matching.address);
    assert!(all
        .events()
        .contains(&taken.to_xdr(&fund.e, &fund.matching.address)));
}

// ---- The values it is published with, and its life ----

#[test]
fn a_round_is_open_one_to_sixty_days() {
    for days in [1, 60] {
        let fund = fund_for(days);
        let ends_at = NOW + u64::from(days) * DAY_IN_SECONDS;
        assert_eq!(fund.matching.overview().ends_at, ends_at);
    }
    for days in [0, 61, u32::MAX] {
        let answer = std::panic::catch_unwind(|| {
            let e = new_env();
            publish(&e, &Address::generate(&e), &Address::generate(&e), days);
        });
        let words = answer.unwrap_err();
        let words = words.downcast_ref::<std::string::String>().unwrap();
        assert!(words.contains("Error(Contract, #900)"));
    }
}

#[test]
fn no_call_pays_for_weeks_of_the_contracts_life() {
    let fund = fund();
    let life = || {
        let at = &fund.matching.address;
        fund.e.deployer().get_contract_instance_ttl(at)
    };
    // The publish gave it two weeks, and the calls right after it add no life.
    assert_eq!(life(), PUBLISH_KEEP);
    fund.project();
    fund.matching.add_to_pool(&XLM);
    fund.supporter(1, XLM);
    assert_eq!(life(), PUBLISH_KEEP);
    // A ledger more than six days left: still nothing added.
    let day = u64::from(PUBLISH_KEEP - CONTRACT_TOP_UP_BELOW) * 5;
    wait(&fund.e, day - 5);
    fund.supporter(1, XLM);
    assert_eq!(life(), CONTRACT_TOP_UP_BELOW + 1);
    // Six days left: back to seven, and no more.
    wait(&fund.e, 5);
    fund.supporter(1, XLM);
    assert_eq!(life(), CONTRACT_KEEP);
    // The calls after the end keep the same rule.
    wait(&fund.e, 6 * DAY_IN_SECONDS);
    fund.matching.pay(&1);
    assert_eq!(life(), CONTRACT_KEEP);
    wait(&fund.e, DAY_IN_SECONDS);
    let left = life();
    assert_eq!(left, CONTRACT_TOP_UP_BELOW);
}

#[test]
fn every_record_lives_until_thirty_days_after_the_end_and_no_call_adds_to_that() {
    for days in [1, DAYS, MOST_DAYS_OPEN] {
        let fund = fund_for(days);
        fund.project();
        let until = |name: DataKey| {
            let storage = fund.e.storage();
            fund.e.ledger().sequence() + fund.as_contract(|| storage.persistent().get_ttl(&name))
        };
        let last = LEDGER + days * DAY + 30 * DAY;
        assert_eq!(until(DataKey::MatchProject(1)), last);
        let ada = fund.supporter(1, XLM);
        assert_eq!(until(DataKey::MatchSupport(1, ada.clone())), last);
        // Later calls write the same records again and end them at the same ledger.
        wait(&fund.e, DAY_IN_SECONDS - 5);
        fund.give(&ada, XLM);
        fund.matching.support(&ada, &1, &XLM);
        let bo = fund.supporter(1, XLM);
        for record in [
            DataKey::MatchProject(1),
            DataKey::MatchSupport(1, ada),
            DataKey::MatchSupport(1, bo),
        ] {
            assert_eq!(until(record), last);
        }
        wait(&fund.e, u64::from(days) * DAY_IN_SECONDS);
        fund.matching.pay(&1);
        assert_eq!(until(DataKey::MatchProject(1)), last);
    }
}

#[test]
fn a_payment_after_every_record_fell_asleep_still_goes_through() {
    let fund = fund_with(8 * XLM, 0);
    let receiver = fund.project();
    for _ in 0..2 {
        fund.supporter(1, XLM);
    }
    wait(&fund.e, 100 * DAY_IN_SECONDS);
    assert_eq!(fund.matches(), vec![8 * XLM]);
    fund.matching.pay(&1);
    assert_eq!(fund.money.balance(&receiver), 10 * XLM);
}
