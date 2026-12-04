#![forbid(unsafe_code)]

pub mod network;
pub mod storage;

// DrissChain native contract execution foundation.
// No external dependencies.

use ring::signature::{self, UnparsedPublicKey};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

pub type Amount = u128;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct AccountId(pub [u8; 32]);

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ContractError {
    InvalidAmount,
    InvalidReceiver,
    AccountAlreadyExists,
    AccountNotFound,
    InsufficientBalance,
    BalanceOverflow,
    InvalidSignature,
    InvalidNonce,
    FeeTooLow,
    InvalidGenesis,
    InvalidBlockHeight,
    InvalidPreviousBlock,
    InvalidProtocolVersion,
    InvalidValidatorSet,
    InvalidBlockOrder,
    InvalidBlockId,
    InvalidBlockTimestamp,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TransferEvent {
    pub sender: AccountId,
    pub receiver: AccountId,
    pub amount: Amount,
}

#[derive(Clone, Default)]
pub struct ChainState {
    balances: BTreeMap<AccountId, Amount>,
    nonces: BTreeMap<AccountId, u64>,
    collected_fees: Amount,
}

impl ChainState {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn create_account(
        &mut self,
        account: AccountId,
        initial_balance: Amount,
    ) -> Result<(), ContractError> {
        if self.balances.contains_key(&account) {
            return Err(ContractError::AccountAlreadyExists);
        }

        self.balances.insert(account, initial_balance);
        self.nonces.insert(account, 0);
        Ok(())
    }

    pub fn balance_of(&self, account: &AccountId) -> Option<Amount> {
        self.balances.get(account).copied()
    }

    fn set_balance(&mut self, account: AccountId, amount: Amount) {
        self.balances.insert(account, amount);
    }

    pub fn nonce_of(&self, account: &AccountId) -> Option<u64> {
        self.nonces.get(account).copied()
    }

    pub fn collected_fees(&self) -> Amount {
        self.collected_fees
    }
}

#[cfg(test)]
pub(crate) trait NativeContract {
    type Call;
    type Output;

    fn execute(
        &self,
        state: &mut ChainState,
        call: Self::Call,
    ) -> Result<Self::Output, ContractError>;
}

#[cfg(test)]
pub(crate) struct WalletContract;

#[cfg(test)]
pub(crate) enum WalletCall {
    Transfer {
        sender: AccountId,
        receiver: AccountId,
        amount: Amount,
    },
}

#[cfg(test)]
impl NativeContract for WalletContract {
    type Call = WalletCall;
    type Output = TransferEvent;

    fn execute(
        &self,
        state: &mut ChainState,
        call: WalletCall,
    ) -> Result<TransferEvent, ContractError> {
        match call {
            WalletCall::Transfer {
                sender,
                receiver,
                amount,
            } => {
                if amount == 0 {
                    return Err(ContractError::InvalidAmount);
                }

                if sender == receiver {
                    return Err(ContractError::InvalidReceiver);
                }

                let sender_balance = state
                    .balance_of(&sender)
                    .ok_or(ContractError::AccountNotFound)?;

                let receiver_balance = state
                    .balance_of(&receiver)
                    .ok_or(ContractError::AccountNotFound)?;

                let new_sender_balance = sender_balance
                    .checked_sub(amount)
                    .ok_or(ContractError::InsufficientBalance)?;

                let new_receiver_balance = receiver_balance
                    .checked_add(amount)
                    .ok_or(ContractError::BalanceOverflow)?;

                // Apply changes only after every validation succeeds.
                state.set_balance(sender, new_sender_balance);
                state.set_balance(receiver, new_receiver_balance);

                Ok(TransferEvent {
                    sender,
                    receiver,
                    amount,
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(id: u8) -> AccountId {
        AccountId([id; 32])
    }

    fn setup() -> (ChainState, AccountId, AccountId) {
        let mut state = ChainState::new();
        let alice = account(1);
        let bob = account(2);

        state.create_account(alice, 1_000).unwrap();
        state.create_account(bob, 200).unwrap();

        (state, alice, bob)
    }

    #[test]
    fn successful_transfer() {
        let (mut state, alice, bob) = setup();

        let result = WalletContract.execute(
            &mut state,
            WalletCall::Transfer {
                sender: alice,
                receiver: bob,
                amount: 300,
            },
        );

        assert!(result.is_ok());
        assert_eq!(state.balance_of(&alice), Some(700));
        assert_eq!(state.balance_of(&bob), Some(500));
    }

    #[test]
    fn insufficient_balance_changes_nothing() {
        let (mut state, alice, bob) = setup();

        let result = WalletContract.execute(
            &mut state,
            WalletCall::Transfer {
                sender: alice,
                receiver: bob,
                amount: 2_000,
            },
        );

        assert_eq!(result, Err(ContractError::InsufficientBalance));
        assert_eq!(state.balance_of(&alice), Some(1_000));
        assert_eq!(state.balance_of(&bob), Some(200));
    }

    #[test]
    fn zero_amount_is_rejected() {
        let (mut state, alice, bob) = setup();

        let result = WalletContract.execute(
            &mut state,
            WalletCall::Transfer {
                sender: alice,
                receiver: bob,
                amount: 0,
            },
        );

        assert_eq!(result, Err(ContractError::InvalidAmount));
    }

    #[test]
    fn duplicate_accounts_are_rejected() {
        let (mut state, alice, _) = setup();

        assert_eq!(
            state.create_account(alice, 500),
            Err(ContractError::AccountAlreadyExists)
        );
    }

    #[test]
    fn recipient_overflow_is_rejected_atomically() {
        let mut state = ChainState::new();
        let alice = account(1);
        let bob = account(2);

        state.create_account(alice, 100).unwrap();
        state.create_account(bob, Amount::MAX).unwrap();

        let result = WalletContract.execute(
            &mut state,
            WalletCall::Transfer {
                sender: alice,
                receiver: bob,
                amount: 1,
            },
        );

        assert_eq!(result, Err(ContractError::BalanceOverflow));
        assert_eq!(state.balance_of(&alice), Some(100));
        assert_eq!(state.balance_of(&bob), Some(Amount::MAX));
    }
}

// ---------------------------------------------------------------------------
// Native transaction engine
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Transaction {
    pub sender: AccountId,
    pub receiver: AccountId,
    pub amount: Amount,
    pub fee: Amount,
    pub nonce: u64,
    pub signature: Vec<u8>,
}

impl Transaction {
    // Canonical transaction payload. The signature itself is excluded.
    // All validators must use exactly these bytes for verification.
    pub fn signing_bytes(&self) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(110);

        bytes.extend_from_slice(b"DRISSCHAIN_TX_V1");
        bytes.extend_from_slice(&self.sender.0);
        bytes.extend_from_slice(&self.receiver.0);
        bytes.extend_from_slice(&self.amount.to_le_bytes());
        bytes.extend_from_slice(&self.fee.to_le_bytes());
        bytes.extend_from_slice(&self.nonce.to_le_bytes());

        bytes
    }
}

pub(crate) trait TransactionAuthenticator {
    fn verify(&self, signer: &AccountId, message: &[u8], signature: &[u8]) -> bool;
}

/// Production Ed25519 transaction signature verifier.
///
/// Account IDs are the signer's 32-byte Ed25519 public keys.
#[derive(Clone, Copy, Debug, Default)]
pub struct Ed25519Authenticator;

impl TransactionAuthenticator for Ed25519Authenticator {
    fn verify(&self, signer: &AccountId, message: &[u8], signature_bytes: &[u8]) -> bool {
        if signature_bytes.len() != 64 {
            return false;
        }

        UnparsedPublicKey::new(&signature::ED25519, signer.0)
            .verify(message, signature_bytes)
            .is_ok()
    }
}

#[cfg(test)]
mod ed25519_authentication_tests {
    use super::{AccountId, Ed25519Authenticator, TransactionAuthenticator};
    use ring::signature::{Ed25519KeyPair, KeyPair};

    fn keypair(seed: u8) -> Ed25519KeyPair {
        Ed25519KeyPair::from_seed_unchecked(&[seed; 32]).expect("valid deterministic test seed")
    }

    fn account(keypair: &Ed25519KeyPair) -> AccountId {
        AccountId(
            keypair
                .public_key()
                .as_ref()
                .try_into()
                .expect("Ed25519 public key must be 32 bytes"),
        )
    }

    #[test]
    fn accepts_valid_ed25519_signature() {
        let keypair = keypair(7);
        let signer = account(&keypair);
        let message = b"DrissChain transaction test";
        let signature = keypair.sign(message);

        assert!(Ed25519Authenticator.verify(&signer, message, signature.as_ref()));
    }

    #[test]
    fn rejects_altered_message() {
        let keypair = keypair(7);
        let signer = account(&keypair);
        let signature = keypair.sign(b"original transaction");

        assert!(!Ed25519Authenticator.verify(&signer, b"altered transaction", signature.as_ref()));
    }

    #[test]
    fn rejects_signature_from_wrong_signer() {
        let signing_key = keypair(7);
        let other_key = keypair(8);
        let wrong_signer = account(&other_key);
        let message = b"DrissChain transaction test";
        let signature = signing_key.sign(message);

        assert!(!Ed25519Authenticator.verify(&wrong_signer, message, signature.as_ref()));
    }

    #[test]
    fn rejects_malformed_signature_length() {
        let keypair = keypair(7);
        let signer = account(&keypair);

        assert!(!Ed25519Authenticator.verify(&signer, b"test", &[0u8; 63]));
    }

    #[test]
    fn rejects_invalid_public_key() {
        let invalid_signer = AccountId([0u8; 32]);

        assert!(!Ed25519Authenticator.verify(&invalid_signer, b"test", &[0u8; 64]));
    }
}

pub(crate) fn execute_transaction<A: TransactionAuthenticator>(
    state: &mut ChainState,
    transaction: &Transaction,
    authenticator: &A,
    minimum_fee: Amount,
) -> Result<TransferEvent, ContractError> {
    if transaction.amount == 0 {
        return Err(ContractError::InvalidAmount);
    }

    if transaction.sender == transaction.receiver {
        return Err(ContractError::InvalidReceiver);
    }

    let sender_balance = state
        .balance_of(&transaction.sender)
        .ok_or(ContractError::AccountNotFound)?;

    let receiver_balance = state
        .balance_of(&transaction.receiver)
        .ok_or(ContractError::AccountNotFound)?;

    if transaction.fee < minimum_fee {
        return Err(ContractError::FeeTooLow);
    }

    let expected_nonce = state
        .nonce_of(&transaction.sender)
        .ok_or(ContractError::AccountNotFound)?;

    if transaction.nonce != expected_nonce {
        return Err(ContractError::InvalidNonce);
    }

    if !authenticator.verify(
        &transaction.sender,
        &transaction.signing_bytes(),
        &transaction.signature,
    ) {
        return Err(ContractError::InvalidSignature);
    }

    let total_cost = transaction
        .amount
        .checked_add(transaction.fee)
        .ok_or(ContractError::BalanceOverflow)?;

    let new_sender_balance = sender_balance
        .checked_sub(total_cost)
        .ok_or(ContractError::InsufficientBalance)?;

    let new_receiver_balance = receiver_balance
        .checked_add(transaction.amount)
        .ok_or(ContractError::BalanceOverflow)?;

    let new_collected_fees = state
        .collected_fees
        .checked_add(transaction.fee)
        .ok_or(ContractError::BalanceOverflow)?;

    let new_nonce = expected_nonce
        .checked_add(1)
        .ok_or(ContractError::BalanceOverflow)?;

    // Commit only after all checks have succeeded.
    state.set_balance(transaction.sender, new_sender_balance);
    state.set_balance(transaction.receiver, new_receiver_balance);
    state.collected_fees = new_collected_fees;
    state.nonces.insert(transaction.sender, new_nonce);

    Ok(TransferEvent {
        sender: transaction.sender,
        receiver: transaction.receiver,
        amount: transaction.amount,
    })
}

#[cfg(test)]
mod transaction_tests {
    use super::*;

    struct TestAuthenticator;

    impl TransactionAuthenticator for TestAuthenticator {
        fn verify(&self, _signer: &AccountId, _message: &[u8], signature: &[u8]) -> bool {
            // Test-only acceptance marker. NOT cryptographic authentication.
            signature == b"valid-test-signature"
        }
    }

    fn account(id: u8) -> AccountId {
        AccountId([id; 32])
    }

    fn setup() -> (ChainState, AccountId, AccountId) {
        let mut state = ChainState::new();
        let alice = account(1);
        let bob = account(2);

        state.create_account(alice, 1_000).unwrap();
        state.create_account(bob, 200).unwrap();

        (state, alice, bob)
    }

    fn transaction(sender: AccountId, receiver: AccountId) -> Transaction {
        Transaction {
            sender,
            receiver,
            amount: 100,
            fee: 5,
            nonce: 0,
            signature: b"valid-test-signature".to_vec(),
        }
    }

    #[test]
    fn valid_transaction_updates_balances_nonce_and_fees() {
        let (mut state, alice, bob) = setup();
        let tx = transaction(alice, bob);

        assert!(execute_transaction(&mut state, &tx, &TestAuthenticator, 5).is_ok());
        assert_eq!(state.balance_of(&alice), Some(895));
        assert_eq!(state.balance_of(&bob), Some(300));
        assert_eq!(state.nonce_of(&alice), Some(1));
        assert_eq!(state.collected_fees(), 5);
    }

    #[test]
    fn replayed_transaction_is_rejected() {
        let (mut state, alice, bob) = setup();
        let tx = transaction(alice, bob);

        execute_transaction(&mut state, &tx, &TestAuthenticator, 5).unwrap();

        assert_eq!(
            execute_transaction(&mut state, &tx, &TestAuthenticator, 5),
            Err(ContractError::InvalidNonce)
        );

        assert_eq!(state.balance_of(&alice), Some(895));
        assert_eq!(state.balance_of(&bob), Some(300));
    }

    #[test]
    fn invalid_signature_changes_nothing() {
        let (mut state, alice, bob) = setup();
        let mut tx = transaction(alice, bob);
        tx.signature = b"invalid".to_vec();

        assert_eq!(
            execute_transaction(&mut state, &tx, &TestAuthenticator, 5),
            Err(ContractError::InvalidSignature)
        );

        assert_eq!(state.balance_of(&alice), Some(1_000));
        assert_eq!(state.balance_of(&bob), Some(200));
        assert_eq!(state.nonce_of(&alice), Some(0));
        assert_eq!(state.collected_fees(), 0);
    }

    #[test]
    fn insufficient_balance_changes_nothing() {
        let (mut state, alice, bob) = setup();
        let mut tx = transaction(alice, bob);
        tx.amount = 2_000;

        assert_eq!(
            execute_transaction(&mut state, &tx, &TestAuthenticator, 5),
            Err(ContractError::InsufficientBalance)
        );

        assert_eq!(state.balance_of(&alice), Some(1_000));
        assert_eq!(state.balance_of(&bob), Some(200));
        assert_eq!(state.nonce_of(&alice), Some(0));
    }

    #[test]
    fn fee_below_minimum_is_rejected() {
        let (mut state, alice, bob) = setup();
        let mut tx = transaction(alice, bob);
        tx.fee = 1;

        assert_eq!(
            execute_transaction(&mut state, &tx, &TestAuthenticator, 5),
            Err(ContractError::FeeTooLow)
        );

        assert_eq!(state.balance_of(&alice), Some(1_000));
    }
}

// ---------------------------------------------------------------------------
// DrissChain genesis and deterministic block execution
// ---------------------------------------------------------------------------

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_TRANSACTIONS_PER_BLOCK: usize = 1_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GenesisAllocation {
    pub account: AccountId,
    pub amount: Amount,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GenesisValidator {
    pub account: AccountId,
    pub voting_power: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GenesisConfig {
    pub chain_id: String,
    pub protocol_version: u32,
    pub initial_block_id: [u8; 32],
    pub total_supply: Amount,
    pub allocations: Vec<GenesisAllocation>,
    pub validators: Vec<GenesisValidator>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ValidatorRecord {
    pub account: AccountId,
    pub voting_power: u64,
}

#[derive(Clone)]
pub struct LedgerState {
    accounts: ChainState,
    chain_id: String,
    protocol_version: u32,
    height: u64,
    tip_id: [u8; 32],
    last_timestamp: u64,
    total_supply: Amount,
    validators: Vec<ValidatorRecord>,
}

impl LedgerState {
    pub fn height(&self) -> u64 {
        self.height
    }

    pub fn chain_id(&self) -> &str {
        &self.chain_id
    }

    pub fn protocol_version(&self) -> u32 {
        self.protocol_version
    }

    pub fn tip_id(&self) -> [u8; 32] {
        self.tip_id
    }

    pub fn total_supply(&self) -> Amount {
        self.total_supply
    }

    pub fn balance_of(&self, account: &AccountId) -> Option<Amount> {
        self.accounts.balance_of(account)
    }

    pub fn nonce_of(&self, account: &AccountId) -> Option<u64> {
        self.accounts.nonce_of(account)
    }

    pub fn collected_fees(&self) -> Amount {
        self.accounts.collected_fees()
    }

    pub fn validators(&self) -> &[ValidatorRecord] {
        &self.validators
    }
}

pub fn initialize_genesis(genesis: GenesisConfig) -> Result<LedgerState, ContractError> {
    if genesis.chain_id.trim().is_empty()
        || genesis.protocol_version != PROTOCOL_VERSION
        || genesis.initial_block_id == [0; 32]
        || genesis.allocations.is_empty()
        || genesis.validators.is_empty()
    {
        return Err(ContractError::InvalidGenesis);
    }

    let mut accounts = ChainState::new();
    let mut allocated: Amount = 0;

    for allocation in &genesis.allocations {
        allocated = allocated
            .checked_add(allocation.amount)
            .ok_or(ContractError::BalanceOverflow)?;

        accounts.create_account(allocation.account, allocation.amount)?;
    }

    if allocated != genesis.total_supply {
        return Err(ContractError::InvalidGenesis);
    }

    let mut validators = Vec::new();

    for validator in &genesis.validators {
        if validator.voting_power == 0
            || !genesis
                .allocations
                .iter()
                .any(|allocation| allocation.account == validator.account)
            || validators
                .iter()
                .any(|existing: &ValidatorRecord| existing.account == validator.account)
        {
            return Err(ContractError::InvalidValidatorSet);
        }

        validators.push(ValidatorRecord {
            account: validator.account,
            voting_power: validator.voting_power,
        });
    }

    validators.sort_by_key(|validator| validator.account);

    Ok(LedgerState {
        accounts,
        chain_id: genesis.chain_id,
        protocol_version: genesis.protocol_version,
        height: 0,
        tip_id: genesis.initial_block_id,
        last_timestamp: 0,
        total_supply: genesis.total_supply,
        validators,
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BlockHeader {
    pub chain_id: String,
    pub protocol_version: u32,
    pub height: u64,
    pub previous_block_id: [u8; 32],
    pub block_id: [u8; 32],
    pub timestamp: u64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    pub header: BlockHeader,
    pub transactions: Vec<Transaction>,
}

impl Block {
    /// Calculate the deterministic SHA-256 identifier for this block.
    ///
    /// The block_id field is deliberately excluded from the hash input.
    /// All variable-length fields are length-prefixed.
    pub fn calculate_id(&self) -> [u8; 32] {
        let mut hasher = Sha256::new();

        hasher.update(b"DRISSCHAIN_BLOCK_V1");

        hasher.update((self.header.chain_id.len() as u64).to_le_bytes());
        hasher.update(self.header.chain_id.as_bytes());

        hasher.update(self.header.protocol_version.to_le_bytes());
        hasher.update(self.header.height.to_le_bytes());
        hasher.update(self.header.previous_block_id);
        hasher.update(self.header.timestamp.to_le_bytes());

        hasher.update((self.transactions.len() as u64).to_le_bytes());

        for transaction in &self.transactions {
            let signing_bytes = transaction.signing_bytes();

            hasher.update((signing_bytes.len() as u64).to_le_bytes());
            hasher.update(&signing_bytes);

            hasher.update((transaction.signature.len() as u64).to_le_bytes());
            hasher.update(&transaction.signature);
        }

        hasher.finalize().into()
    }
}

pub struct BlockExecutor;

impl BlockExecutor {
    pub fn execute(
        ledger: &mut LedgerState,
        block: &Block,
        minimum_fee: Amount,
    ) -> Result<Vec<TransferEvent>, ContractError> {
        Self::execute_with_authenticator(ledger, block, &Ed25519Authenticator, minimum_fee)
    }

    // Internal generic entry point. Used by production storage and test helpers.
    pub(crate) fn execute_with_authenticator<A: TransactionAuthenticator>(
        ledger: &mut LedgerState,
        block: &Block,
        authenticator: &A,
        minimum_fee: Amount,
    ) -> Result<Vec<TransferEvent>, ContractError> {
        let header = &block.header;

        if header.chain_id != ledger.chain_id || header.protocol_version != ledger.protocol_version
        {
            return Err(ContractError::InvalidProtocolVersion);
        }

        if header.height
            != ledger
                .height
                .checked_add(1)
                .ok_or(ContractError::InvalidBlockHeight)?
        {
            return Err(ContractError::InvalidBlockHeight);
        }

        if header.previous_block_id != ledger.tip_id {
            return Err(ContractError::InvalidPreviousBlock);
        }

        if header.block_id == [0; 32] || header.block_id == ledger.tip_id {
            return Err(ContractError::InvalidBlockId);
        }

        if header.timestamp <= ledger.last_timestamp {
            return Err(ContractError::InvalidBlockTimestamp);
        }

        if block.transactions.len() > MAX_TRANSACTIONS_PER_BLOCK {
            return Err(ContractError::InvalidBlockOrder);
        }

        // Transactions must be in canonical sender/nonce order.
        for pair in block.transactions.windows(2) {
            let previous = (&pair[0].sender, pair[0].nonce);
            let current = (&pair[1].sender, pair[1].nonce);

            if previous >= current {
                return Err(ContractError::InvalidBlockOrder);
            }
        }

        // Verify that the declared block ID commits to the complete
        // canonical header and transaction contents.
        if block.calculate_id() != header.block_id {
            return Err(ContractError::InvalidBlockId);
        }

        // Execute against a temporary copy. A failed transaction discards
        // every state change made while processing this block.
        let mut candidate = ledger.accounts.clone();
        let mut events = Vec::with_capacity(block.transactions.len());

        for transaction in &block.transactions {
            let event =
                execute_transaction(&mut candidate, transaction, authenticator, minimum_fee)?;

            events.push(event);
        }

        // Commit the complete block only after every transaction succeeds.
        ledger.accounts = candidate;
        ledger.height = header.height;
        ledger.tip_id = header.block_id;
        ledger.last_timestamp = header.timestamp;

        Ok(events)
    }
}

#[cfg(test)]
mod genesis_block_tests {
    use super::*;

    struct AcceptTestSignatures;

    impl TransactionAuthenticator for AcceptTestSignatures {
        fn verify(&self, _signer: &AccountId, _message: &[u8], signature: &[u8]) -> bool {
            signature == b"valid-test-signature"
        }
    }

    fn account(id: u8) -> AccountId {
        AccountId([id; 32])
    }

    fn genesis() -> GenesisConfig {
        GenesisConfig {
            chain_id: "drisschain-local-1".to_string(),
            protocol_version: PROTOCOL_VERSION,
            initial_block_id: [1; 32],
            total_supply: 10_000,
            allocations: vec![
                GenesisAllocation {
                    account: account(1),
                    amount: 6_000,
                },
                GenesisAllocation {
                    account: account(2),
                    amount: 4_000,
                },
            ],
            validators: vec![
                GenesisValidator {
                    account: account(1),
                    voting_power: 1,
                },
                GenesisValidator {
                    account: account(2),
                    voting_power: 1,
                },
            ],
        }
    }

    fn tx(sender: AccountId, receiver: AccountId, nonce: u64) -> Transaction {
        Transaction {
            sender,
            receiver,
            amount: 100,
            fee: 5,
            nonce,
            signature: b"valid-test-signature".to_vec(),
        }
    }

    fn block(ledger: &LedgerState, transactions: Vec<Transaction>) -> Block {
        let mut block = Block {
            header: BlockHeader {
                chain_id: ledger.chain_id().to_string(),
                protocol_version: PROTOCOL_VERSION,
                height: ledger.height() + 1,
                previous_block_id: ledger.tip_id(),
                block_id: [0; 32],
                timestamp: 1,
            },
            transactions,
        };

        block.header.block_id = block.calculate_id();
        block
    }

    #[test]
    fn genesis_initializes_supply_and_validators() {
        let ledger = initialize_genesis(genesis()).unwrap();

        assert_eq!(ledger.height(), 0);
        assert_eq!(ledger.total_supply(), 10_000);
        assert_eq!(ledger.balance_of(&account(1)), Some(6_000));
        assert_eq!(ledger.balance_of(&account(2)), Some(4_000));
        assert_eq!(ledger.validators().len(), 2);
    }

    #[test]
    fn genesis_rejects_supply_mismatch() {
        let mut config = genesis();
        config.total_supply = 20_000;

        assert_eq!(
            initialize_genesis(config).err(),
            Some(ContractError::InvalidGenesis)
        );
    }

    #[test]
    fn genesis_rejects_duplicate_validator() {
        let mut config = genesis();
        config.validators.push(GenesisValidator {
            account: account(1),
            voting_power: 2,
        });

        assert_eq!(
            initialize_genesis(config).err(),
            Some(ContractError::InvalidValidatorSet)
        );
    }

    #[test]
    fn valid_block_commits_all_transactions() {
        let mut ledger = initialize_genesis(genesis()).unwrap();

        let block = block(&ledger, vec![tx(account(1), account(2), 0)]);

        let events = BlockExecutor::execute_with_authenticator(
            &mut ledger,
            &block,
            &AcceptTestSignatures,
            5,
        )
        .unwrap();

        assert_eq!(events.len(), 1);
        assert_eq!(ledger.height(), 1);
        assert_eq!(ledger.balance_of(&account(1)), Some(5_895));
        assert_eq!(ledger.balance_of(&account(2)), Some(4_100));
        assert_eq!(ledger.collected_fees(), 5);
    }

    #[test]
    fn failed_transaction_rolls_back_entire_block() {
        let mut ledger = initialize_genesis(genesis()).unwrap();

        let original_tip = ledger.tip_id();

        let mut invalid = tx(account(1), account(2), 1);
        invalid.signature = b"invalid".to_vec();

        let block = block(&ledger, vec![tx(account(1), account(2), 0), invalid]);

        let result = BlockExecutor::execute_with_authenticator(
            &mut ledger,
            &block,
            &AcceptTestSignatures,
            5,
        );

        assert_eq!(result, Err(ContractError::InvalidSignature));
        assert_eq!(ledger.height(), 0);
        assert_eq!(ledger.tip_id(), original_tip);
        assert_eq!(ledger.balance_of(&account(1)), Some(6_000));
        assert_eq!(ledger.balance_of(&account(2)), Some(4_000));
        assert_eq!(ledger.collected_fees(), 0);
    }

    #[test]
    fn modified_transaction_is_rejected_by_block_hash() {
        let mut ledger = initialize_genesis(genesis()).unwrap();

        let mut block = block(&ledger, vec![tx(account(1), account(2), 0)]);

        block.transactions[0].amount = 200;

        let result = BlockExecutor::execute_with_authenticator(
            &mut ledger,
            &block,
            &AcceptTestSignatures,
            5,
        );

        assert_eq!(result, Err(ContractError::InvalidBlockId));
        assert_eq!(ledger.height(), 0);
        assert_eq!(ledger.balance_of(&account(1)), Some(6_000));
        assert_eq!(ledger.balance_of(&account(2)), Some(4_000));
    }

    #[test]
    fn modified_signature_is_rejected_by_block_hash() {
        let mut ledger = initialize_genesis(genesis()).unwrap();

        let mut block = block(&ledger, vec![tx(account(1), account(2), 0)]);

        block.transactions[0].signature = b"changed-signature".to_vec();

        let result = BlockExecutor::execute_with_authenticator(
            &mut ledger,
            &block,
            &AcceptTestSignatures,
            5,
        );

        assert_eq!(result, Err(ContractError::InvalidBlockId));
        assert_eq!(ledger.height(), 0);
    }

    #[test]
    fn block_hash_is_deterministic() {
        let ledger = initialize_genesis(genesis()).unwrap();
        let block = block(&ledger, vec![tx(account(1), account(2), 0)]);

        assert_eq!(block.calculate_id(), block.calculate_id());
        assert_eq!(block.calculate_id(), block.header.block_id);
    }

    #[test]
    fn block_with_wrong_previous_id_is_rejected() {
        let mut ledger = initialize_genesis(genesis()).unwrap();
        let mut block = block(&ledger, vec![]);
        block.header.previous_block_id = [9; 32];

        assert_eq!(
            BlockExecutor::execute_with_authenticator(
                &mut ledger,
                &block,
                &AcceptTestSignatures,
                5,
            ),
            Err(ContractError::InvalidPreviousBlock)
        );

        assert_eq!(ledger.height(), 0);
    }
}
