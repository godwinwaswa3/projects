use crate::{
    AccountId, Amount, Block, BlockExecutor, BlockHeader, ContractError, Ed25519Authenticator,
    GenesisAllocation, GenesisConfig, GenesisValidator, LedgerState, Transaction,
    TransactionAuthenticator, TransferEvent, initialize_genesis,
};

use sha2::{Digest, Sha256};
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;

const MAGIC: &[u8] = b"DRISSCHAIN_STORE_V1";
const MAX_RECORD: usize = 16 * 1024 * 1024;
const MAX_STRING: usize = 4096;
const MAX_SIGNATURE: usize = 64 * 1024;
const MAX_GENESIS_ITEMS: usize = 100_000;

#[derive(Debug)]
pub enum StoreError {
    Io(io::Error),
    InvalidFormat,
    CorruptRecord,
    GenesisMismatch,
    RecordTooLarge,
    Contract(ContractError),
}

impl From<io::Error> for StoreError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<ContractError> for StoreError {
    fn from(error: ContractError) -> Self {
        Self::Contract(error)
    }
}

pub struct BlockStore {
    file: File,
    ledger: LedgerState,
    minimum_fee: Amount,
}

impl BlockStore {
    /// Create a new store. Existing files are never overwritten.
    pub fn create<P: AsRef<Path>>(
        path: P,
        genesis: GenesisConfig,
        minimum_fee: Amount,
    ) -> Result<Self, StoreError> {
        let payload = encode_genesis(&genesis)?;

        // Validate genesis before creating the persistent file.
        let ledger = initialize_genesis(genesis)?;

        let mut file = OpenOptions::new()
            .write(true)
            .read(true)
            .create_new(true)
            .open(path)?;

        file.write_all(MAGIC)?;
        write_record(&mut file, &payload)?;
        file.sync_all()?;

        Ok(Self {
            file,
            ledger,
            minimum_fee,
        })
    }

    /// Open a store and reconstruct its ledger by replaying every block.
    pub fn open<P: AsRef<Path>>(
        path: P,
        expected_genesis: &GenesisConfig,
        minimum_fee: Amount,
    ) -> Result<Self, StoreError> {
        Self::open_inner(path, expected_genesis, &Ed25519Authenticator, minimum_fee)
    }

    #[cfg(test)]
    pub(crate) fn open_with_authenticator<P: AsRef<Path>, A: TransactionAuthenticator>(
        path: P,
        expected_genesis: &GenesisConfig,
        authenticator: &A,
        minimum_fee: Amount,
    ) -> Result<Self, StoreError> {
        Self::open_inner(path, expected_genesis, authenticator, minimum_fee)
    }

    fn open_inner<P: AsRef<Path>, A: TransactionAuthenticator>(
        path: P,
        expected_genesis: &GenesisConfig,
        authenticator: &A,
        minimum_fee: Amount,
    ) -> Result<Self, StoreError> {
        let mut file = OpenOptions::new().read(true).write(true).open(path)?;

        let mut magic = vec![0; MAGIC.len()];
        file.read_exact(&mut magic)?;

        if magic != MAGIC {
            return Err(StoreError::InvalidFormat);
        }

        let genesis_record = read_record(&mut file)?.ok_or(StoreError::InvalidFormat)?;

        // Verify chain identity against independently trusted configuration.
        let expected_record = encode_genesis(expected_genesis)?;

        if genesis_record != expected_record {
            return Err(StoreError::GenesisMismatch);
        }

        let genesis = decode_genesis(&genesis_record)?;
        let mut ledger = initialize_genesis(genesis)?;

        while let Some(payload) = read_record(&mut file)? {
            let block = decode_block(&payload)?;

            BlockExecutor::execute_with_authenticator(
                &mut ledger,
                &block,
                authenticator,
                minimum_fee,
            )?;
        }

        file.seek(SeekFrom::End(0))?;

        Ok(Self {
            file,
            ledger,
            minimum_fee,
        })
    }

    pub fn ledger(&self) -> &LedgerState {
        &self.ledger
    }

    /// Validate on a cloned ledger, persist and sync, then commit in memory.
    pub fn append_block(&mut self, block: &Block) -> Result<Vec<TransferEvent>, StoreError> {
        self.append_inner(block, &Ed25519Authenticator)
    }

    #[cfg(test)]
    pub(crate) fn append_with_authenticator<A: TransactionAuthenticator>(
        &mut self,
        block: &Block,
        authenticator: &A,
    ) -> Result<Vec<TransferEvent>, StoreError> {
        self.append_inner(block, authenticator)
    }

    fn append_inner<A: TransactionAuthenticator>(
        &mut self,
        block: &Block,
        authenticator: &A,
    ) -> Result<Vec<TransferEvent>, StoreError> {
        let mut candidate = self.ledger.clone();

        let events = BlockExecutor::execute_with_authenticator(
            &mut candidate,
            block,
            authenticator,
            self.minimum_fee,
        )?;

        let payload = encode_block(block)?;
        let start = self.file.seek(SeekFrom::End(0))?;

        if let Err(error) =
            write_record(&mut self.file, &payload).and_then(|_| self.file.sync_data())
        {
            // Best-effort rollback of an incomplete append.
            let _ = self.file.set_len(start);
            let _ = self.file.seek(SeekFrom::Start(start));
            return Err(StoreError::Io(error));
        }

        self.ledger = candidate;
        Ok(events)
    }
}

fn write_record(file: &mut File, payload: &[u8]) -> io::Result<()> {
    let length = u32::try_from(payload.len())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "record too large"))?;

    let checksum: [u8; 32] = Sha256::digest(payload).into();

    file.write_all(&length.to_le_bytes())?;
    file.write_all(payload)?;
    file.write_all(&checksum)?;
    Ok(())
}

/// An incomplete trailing record is truncated to the last complete record.
/// A complete record with an invalid checksum is rejected.
fn read_record(file: &mut File) -> Result<Option<Vec<u8>>, StoreError> {
    let start = file.stream_position()?;
    let file_length = file.metadata()?.len();
    let remaining = file_length.saturating_sub(start);

    if remaining == 0 {
        return Ok(None);
    }

    if remaining < 4 {
        file.set_len(start)?;
        return Ok(None);
    }

    let mut length_bytes = [0u8; 4];
    file.read_exact(&mut length_bytes)?;

    let length = u32::from_le_bytes(length_bytes) as usize;

    if length == 0 || length > MAX_RECORD {
        return Err(StoreError::RecordTooLarge);
    }

    let remaining = file_length.saturating_sub(start + 4);

    if remaining < (length as u64) + 32 {
        file.set_len(start)?;
        return Ok(None);
    }

    let mut payload = vec![0; length];
    let mut checksum = [0u8; 32];

    file.read_exact(&mut payload)?;
    file.read_exact(&mut checksum)?;

    let expected: [u8; 32] = Sha256::digest(&payload).into();

    if checksum != expected {
        return Err(StoreError::CorruptRecord);
    }

    Ok(Some(payload))
}

fn put_u32(out: &mut Vec<u8>, value: usize) -> Result<(), StoreError> {
    let value = u32::try_from(value).map_err(|_| StoreError::RecordTooLarge)?;
    out.extend_from_slice(&value.to_le_bytes());
    Ok(())
}

fn put_string(out: &mut Vec<u8>, value: &str) -> Result<(), StoreError> {
    if value.len() > MAX_STRING {
        return Err(StoreError::RecordTooLarge);
    }

    put_u32(out, value.len())?;
    out.extend_from_slice(value.as_bytes());
    Ok(())
}

struct Decoder<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl<'a> Decoder<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, position: 0 }
    }

    fn take(&mut self, length: usize) -> Result<&'a [u8], StoreError> {
        let end = self
            .position
            .checked_add(length)
            .ok_or(StoreError::InvalidFormat)?;

        if end > self.bytes.len() {
            return Err(StoreError::InvalidFormat);
        }

        let result = &self.bytes[self.position..end];
        self.position = end;
        Ok(result)
    }

    fn u32(&mut self) -> Result<u32, StoreError> {
        Ok(u32::from_le_bytes(
            self.take(4)?
                .try_into()
                .map_err(|_| StoreError::InvalidFormat)?,
        ))
    }

    fn u64(&mut self) -> Result<u64, StoreError> {
        Ok(u64::from_le_bytes(
            self.take(8)?
                .try_into()
                .map_err(|_| StoreError::InvalidFormat)?,
        ))
    }

    fn u128(&mut self) -> Result<u128, StoreError> {
        Ok(u128::from_le_bytes(
            self.take(16)?
                .try_into()
                .map_err(|_| StoreError::InvalidFormat)?,
        ))
    }

    fn count(&mut self, maximum: usize) -> Result<usize, StoreError> {
        let count = self.u32()? as usize;
        if count > maximum {
            return Err(StoreError::RecordTooLarge);
        }
        Ok(count)
    }

    fn string(&mut self) -> Result<String, StoreError> {
        let length = self.count(MAX_STRING)?;
        let bytes = self.take(length)?;
        String::from_utf8(bytes.to_vec()).map_err(|_| StoreError::InvalidFormat)
    }

    fn account(&mut self) -> Result<AccountId, StoreError> {
        let mut id = [0u8; 32];
        id.copy_from_slice(self.take(32)?);
        Ok(AccountId(id))
    }

    fn finish(&self) -> Result<(), StoreError> {
        if self.position == self.bytes.len() {
            Ok(())
        } else {
            Err(StoreError::InvalidFormat)
        }
    }
}

/// Domain-separated SHA-256 identity of canonical genesis.
pub fn genesis_hash(genesis: &GenesisConfig) -> Result<[u8; 32], StoreError> {
    let payload = encode_genesis(genesis)?;
    let mut hasher = Sha256::new();
    hasher.update(b"DRISSCHAIN_GENESIS_V1");
    hasher.update((payload.len() as u64).to_le_bytes());
    hasher.update(&payload);
    Ok(hasher.finalize().into())
}

fn encode_genesis(genesis: &GenesisConfig) -> Result<Vec<u8>, StoreError> {
    if genesis.allocations.len() > MAX_GENESIS_ITEMS || genesis.validators.len() > MAX_GENESIS_ITEMS
    {
        return Err(StoreError::RecordTooLarge);
    }

    let mut out = vec![0];
    put_string(&mut out, &genesis.chain_id)?;
    out.extend_from_slice(&genesis.protocol_version.to_le_bytes());
    out.extend_from_slice(&genesis.initial_block_id);
    out.extend_from_slice(&genesis.total_supply.to_le_bytes());

    // Canonical ordering makes equivalent configurations hash identically.
    let mut allocations: Vec<_> = genesis.allocations.iter().collect();
    allocations.sort_by_key(|item| item.account);

    put_u32(&mut out, allocations.len())?;
    for item in allocations {
        out.extend_from_slice(&item.account.0);
        out.extend_from_slice(&item.amount.to_le_bytes());
    }

    let mut validators: Vec<_> = genesis.validators.iter().collect();
    validators.sort_by_key(|item| item.account);

    put_u32(&mut out, validators.len())?;
    for item in validators {
        out.extend_from_slice(&item.account.0);
        out.extend_from_slice(&item.voting_power.to_le_bytes());
    }

    if out.len() > MAX_RECORD {
        return Err(StoreError::RecordTooLarge);
    }

    Ok(out)
}

fn decode_genesis(bytes: &[u8]) -> Result<GenesisConfig, StoreError> {
    let mut input = Decoder::new(bytes);

    if input.take(1)? != [0] {
        return Err(StoreError::InvalidFormat);
    }

    let chain_id = input.string()?;
    let protocol_version = input.u32()?;

    let mut initial_block_id = [0u8; 32];
    initial_block_id.copy_from_slice(input.take(32)?);

    let total_supply = input.u128()?;

    let allocation_count = input.count(MAX_GENESIS_ITEMS)?;
    let mut allocations = Vec::with_capacity(allocation_count);

    for _ in 0..allocation_count {
        allocations.push(GenesisAllocation {
            account: input.account()?,
            amount: input.u128()?,
        });
    }

    let validator_count = input.count(MAX_GENESIS_ITEMS)?;
    let mut validators = Vec::with_capacity(validator_count);

    for _ in 0..validator_count {
        validators.push(GenesisValidator {
            account: input.account()?,
            voting_power: input.u64()?,
        });
    }

    input.finish()?;

    Ok(GenesisConfig {
        chain_id,
        protocol_version,
        initial_block_id,
        total_supply,
        allocations,
        validators,
    })
}

fn encode_block(block: &Block) -> Result<Vec<u8>, StoreError> {
    if block.transactions.len() > crate::MAX_TRANSACTIONS_PER_BLOCK {
        return Err(StoreError::RecordTooLarge);
    }

    let mut out = vec![1];
    put_string(&mut out, &block.header.chain_id)?;

    out.extend_from_slice(&block.header.protocol_version.to_le_bytes());
    out.extend_from_slice(&block.header.height.to_le_bytes());
    out.extend_from_slice(&block.header.previous_block_id);
    out.extend_from_slice(&block.header.block_id);
    out.extend_from_slice(&block.header.timestamp.to_le_bytes());

    put_u32(&mut out, block.transactions.len())?;

    for tx in &block.transactions {
        if tx.signature.len() > MAX_SIGNATURE {
            return Err(StoreError::RecordTooLarge);
        }

        out.extend_from_slice(&tx.sender.0);
        out.extend_from_slice(&tx.receiver.0);
        out.extend_from_slice(&tx.amount.to_le_bytes());
        out.extend_from_slice(&tx.fee.to_le_bytes());
        out.extend_from_slice(&tx.nonce.to_le_bytes());

        put_u32(&mut out, tx.signature.len())?;
        out.extend_from_slice(&tx.signature);
    }

    if out.len() > MAX_RECORD {
        return Err(StoreError::RecordTooLarge);
    }

    Ok(out)
}

fn decode_block(bytes: &[u8]) -> Result<Block, StoreError> {
    let mut input = Decoder::new(bytes);

    if input.take(1)? != [1] {
        return Err(StoreError::InvalidFormat);
    }

    let chain_id = input.string()?;
    let protocol_version = input.u32()?;
    let height = input.u64()?;

    let mut previous_block_id = [0u8; 32];
    previous_block_id.copy_from_slice(input.take(32)?);

    let mut block_id = [0u8; 32];
    block_id.copy_from_slice(input.take(32)?);

    let timestamp = input.u64()?;
    let count = input.count(crate::MAX_TRANSACTIONS_PER_BLOCK)?;

    let mut transactions = Vec::with_capacity(count);

    for _ in 0..count {
        let sender = input.account()?;
        let receiver = input.account()?;
        let amount = input.u128()?;
        let fee = input.u128()?;
        let nonce = input.u64()?;
        let signature_length = input.count(MAX_SIGNATURE)?;

        let signature = input.take(signature_length)?.to_vec();

        transactions.push(Transaction {
            sender,
            receiver,
            amount,
            fee,
            nonce,
            signature,
        });
    }

    input.finish()?;

    Ok(Block {
        header: BlockHeader {
            chain_id,
            protocol_version,
            height,
            previous_block_id,
            block_id,
            timestamp,
        },
        transactions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_ID: AtomicU64 = AtomicU64::new(0);

    struct TestAuthenticator;

    impl TransactionAuthenticator for TestAuthenticator {
        fn verify(&self, _signer: &AccountId, _message: &[u8], signature: &[u8]) -> bool {
            signature == b"valid-test-signature"
        }
    }

    fn account(id: u8) -> AccountId {
        AccountId([id; 32])
    }

    fn genesis() -> GenesisConfig {
        GenesisConfig {
            chain_id: "drisschain-storage-test".to_string(),
            protocol_version: crate::PROTOCOL_VERSION,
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
            validators: vec![GenesisValidator {
                account: account(1),
                voting_power: 1,
            }],
        }
    }

    fn transaction(signature: &[u8]) -> Transaction {
        Transaction {
            sender: account(1),
            receiver: account(2),
            amount: 100,
            fee: 5,
            nonce: 0,
            signature: signature.to_vec(),
        }
    }

    fn block(ledger: &LedgerState, signature: &[u8]) -> Block {
        let mut block = Block {
            header: BlockHeader {
                chain_id: ledger.chain_id().to_string(),
                protocol_version: ledger.protocol_version(),
                height: ledger.height() + 1,
                previous_block_id: ledger.tip_id(),
                block_id: [0; 32],
                timestamp: 1,
            },
            transactions: vec![transaction(signature)],
        };

        block.header.block_id = block.calculate_id();
        block
    }

    #[test]
    fn production_ed25519_append_and_replay_work() {
        use ring::signature::{Ed25519KeyPair, KeyPair};

        let signing_key = Ed25519KeyPair::from_seed_unchecked(&[42u8; 32]).unwrap();

        let sender = AccountId(signing_key.public_key().as_ref().try_into().unwrap());
        let receiver = account(2);

        let genesis = GenesisConfig {
            chain_id: "drisschain-ed25519-integration".to_string(),
            protocol_version: crate::PROTOCOL_VERSION,
            initial_block_id: [9; 32],
            total_supply: 10_000,
            allocations: vec![
                GenesisAllocation {
                    account: sender,
                    amount: 6_000,
                },
                GenesisAllocation {
                    account: receiver,
                    amount: 4_000,
                },
            ],
            validators: vec![GenesisValidator {
                account: sender,
                voting_power: 1,
            }],
        };

        let mut transaction = Transaction {
            sender,
            receiver,
            amount: 100,
            fee: 5,
            nonce: 0,
            signature: Vec::new(),
        };

        transaction.signature = signing_key
            .sign(&transaction.signing_bytes())
            .as_ref()
            .to_vec();

        let mut block = Block {
            header: BlockHeader {
                chain_id: genesis.chain_id.clone(),
                protocol_version: genesis.protocol_version,
                height: 1,
                previous_block_id: genesis.initial_block_id,
                block_id: [0; 32],
                timestamp: 1,
            },
            transactions: vec![transaction],
        };

        block.header.block_id = block.calculate_id();

        let path = test_path();

        {
            let mut store = BlockStore::create(&path, genesis.clone(), 5).unwrap();

            store.append_block(&block).unwrap();

            assert_eq!(store.ledger().height(), 1);
            assert_eq!(store.ledger().balance_of(&sender), Some(5_895));
            assert_eq!(store.ledger().balance_of(&receiver), Some(4_100));
            assert_eq!(store.ledger().nonce_of(&sender), Some(1));
            assert_eq!(store.ledger().collected_fees(), 5);
        }

        // Reopen through the production API: replay must verify Ed25519 too.
        let store = BlockStore::open(&path, &genesis, 5).unwrap();

        assert_eq!(store.ledger().height(), 1);
        assert_eq!(store.ledger().balance_of(&sender), Some(5_895));
        assert_eq!(store.ledger().balance_of(&receiver), Some(4_100));
        assert_eq!(store.ledger().nonce_of(&sender), Some(1));
        assert_eq!(store.ledger().collected_fees(), 5);

        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    fn test_path() -> std::path::PathBuf {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "drisschain-storage-{}-{id}.dat",
            std::process::id()
        ))
    }

    #[test]
    fn create_and_reopen_restores_genesis() {
        let path = test_path();

        {
            let store = BlockStore::create(&path, genesis(), 5).unwrap();

            assert_eq!(store.ledger().height(), 0);
            assert_eq!(store.ledger().balance_of(&account(1)), Some(6_000));
        }

        let store =
            BlockStore::open_with_authenticator(&path, &genesis(), &TestAuthenticator, 5).unwrap();

        assert_eq!(store.ledger().height(), 0);
        assert_eq!(store.ledger().total_supply(), 10_000);
        assert_eq!(store.ledger().balance_of(&account(2)), Some(4_000));

        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn appended_block_is_restored_by_replay() {
        let path = test_path();

        {
            let mut store = BlockStore::create(&path, genesis(), 5).unwrap();

            let next = block(store.ledger(), b"valid-test-signature");

            store
                .append_with_authenticator(&next, &TestAuthenticator)
                .unwrap();

            assert_eq!(store.ledger().height(), 1);
            assert_eq!(store.ledger().balance_of(&account(1)), Some(5_895));
            assert_eq!(store.ledger().balance_of(&account(2)), Some(4_100));
            assert_eq!(store.ledger().collected_fees(), 5);
        }

        let store =
            BlockStore::open_with_authenticator(&path, &genesis(), &TestAuthenticator, 5).unwrap();

        assert_eq!(store.ledger().height(), 1);
        assert_eq!(store.ledger().balance_of(&account(1)), Some(5_895));
        assert_eq!(store.ledger().balance_of(&account(2)), Some(4_100));
        assert_eq!(store.ledger().collected_fees(), 5);

        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn rejected_block_is_not_persisted() {
        let path = test_path();

        {
            let mut store = BlockStore::create(&path, genesis(), 5).unwrap();

            let invalid = block(store.ledger(), b"invalid-signature");

            assert!(matches!(
                store.append_with_authenticator(&invalid, &TestAuthenticator),
                Err(StoreError::Contract(ContractError::InvalidSignature))
            ));

            assert_eq!(store.ledger().height(), 0);
        }

        let store =
            BlockStore::open_with_authenticator(&path, &genesis(), &TestAuthenticator, 5).unwrap();

        assert_eq!(store.ledger().height(), 0);
        assert_eq!(store.ledger().balance_of(&account(1)), Some(6_000));

        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn truncated_final_record_is_discarded_during_recovery() {
        let path = test_path();

        {
            let mut store = BlockStore::create(&path, genesis(), 5).unwrap();

            let next = block(store.ledger(), b"valid-test-signature");

            store
                .append_with_authenticator(&next, &TestAuthenticator)
                .unwrap();
        }

        {
            let mut file = OpenOptions::new().append(true).open(&path).unwrap();

            // Simulate an interrupted write of a new record header.
            file.write_all(&[0x20, 0x00]).unwrap();
            file.sync_all().unwrap();
        }

        let store =
            BlockStore::open_with_authenticator(&path, &genesis(), &TestAuthenticator, 5).unwrap();

        assert_eq!(store.ledger().height(), 1);

        drop(store);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn different_expected_genesis_is_rejected() {
        let path = test_path();

        {
            let _store = BlockStore::create(&path, genesis(), 5).unwrap();
        }

        let mut different_genesis = genesis();
        different_genesis.chain_id = "different-chain".to_string();

        assert!(matches!(
            BlockStore::open_with_authenticator(&path, &different_genesis, &TestAuthenticator, 5),
            Err(StoreError::GenesisMismatch)
        ));

        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn complete_record_with_bad_checksum_is_rejected() {
        let path = test_path();

        {
            let mut store = BlockStore::create(&path, genesis(), 5).unwrap();

            let next = block(store.ledger(), b"valid-test-signature");

            store
                .append_with_authenticator(&next, &TestAuthenticator)
                .unwrap();
        }

        {
            let mut file = OpenOptions::new()
                .read(true)
                .write(true)
                .open(&path)
                .unwrap();

            let end = file.seek(SeekFrom::End(0)).unwrap();
            file.seek(SeekFrom::Start(end - 1)).unwrap();

            let mut byte = [0u8; 1];
            file.read_exact(&mut byte).unwrap();
            byte[0] ^= 0xFF;

            file.seek(SeekFrom::Start(end - 1)).unwrap();
            file.write_all(&byte).unwrap();
            file.sync_all().unwrap();
        }

        assert!(matches!(
            BlockStore::open_with_authenticator(&path, &genesis(), &TestAuthenticator, 5),
            Err(StoreError::CorruptRecord)
        ));

        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn genesis_hash_is_independent_of_allocation_and_validator_order() {
        let original = genesis();
        let mut reordered = genesis();
        reordered.allocations.reverse();
        reordered.validators.reverse();

        assert_eq!(
            genesis_hash(&original).unwrap(),
            genesis_hash(&reordered).unwrap()
        );
    }

    #[test]
    fn genesis_hash_changes_when_chain_identity_changes() {
        let original = genesis();
        let mut changed = genesis();
        changed.chain_id.push_str("-other");

        assert_ne!(
            genesis_hash(&original).unwrap(),
            genesis_hash(&changed).unwrap()
        );
    }
}
