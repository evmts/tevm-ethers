//! PORT-4019 sweep engine: evaluates one call over a grid of parameters against a pinned snapshot.
//!
//! State is pulled in lazily. A cell that reads something the snapshot does not hold yet records the
//! missing key, continues with a placeholder only to discover further keys, and is marked pending.
//! Its result is discarded and the cell runs again once the host has supplied the state, so no
//! placeholder can reach a reported result.
use revm::{
    Context, ExecuteEvm, MainBuilder, MainContext,
    bytecode::Bytecode,
    context::{BlockEnv, TxEnv},
    context_interface::{block::BlobExcessGasAndPrice, result::ExecutionResult},
    database_interface::Database,
    primitives::{Address, B256, Bytes, KECCAK_EMPTY, TxKind, U256, hardfork::SpecId, keccak256},
    state::AccountInfo,
};
use std::{
    cell::UnsafeCell,
    collections::{HashMap, HashSet},
    convert::Infallible,
};

const PENDING: u8 = 0;
const SUCCESS: u8 = 1;
const REVERT: u8 = 2;
const HALT: u8 = 3;
const UNSUPPORTED: u8 = 4;
const INVALID: u8 = 5;
/// Consecutive pending cells that reveal nothing new before a discovery wave stops early.
const DRY_CELLS: u32 = 32;

#[derive(Default)]
struct Snapshot {
    accounts: HashMap<Address, Option<AccountInfo>>,
    storage: HashMap<(Address, U256), U256>,
    forbidden: HashSet<Address>,
    overrides: Vec<(Address, U256, U256)>,
    missing: HashSet<(Address, Option<U256>)>,
    missing_order: Vec<(Address, Option<U256>)>,
    pending: bool,
    unsupported: bool,
}

impl Snapshot {
    fn miss(&mut self, key: (Address, Option<U256>)) {
        self.pending = true;
        if self.missing.insert(key) {
            self.missing_order.push(key);
        }
    }
}

impl Database for Snapshot {
    type Error = Infallible;
    fn basic(&mut self, address: Address) -> Result<Option<AccountInfo>, Infallible> {
        if self.forbidden.contains(&address) {
            self.unsupported = true;
        }
        if let Some(found) = self.accounts.get(&address) {
            return Ok(found.clone());
        }
        self.miss((address, None));
        Ok(None)
    }
    fn code_by_hash(&mut self, _: B256) -> Result<Bytecode, Infallible> {
        // Accounts always carry their code, so revm never needs this lookup.
        self.unsupported = true;
        Ok(Bytecode::default())
    }
    fn storage(&mut self, address: Address, slot: U256) -> Result<U256, Infallible> {
        if let Some(o) = self
            .overrides
            .iter()
            .find(|o| o.0 == address && o.1 == slot)
        {
            return Ok(o.2);
        }
        if let Some(value) = self.storage.get(&(address, slot)) {
            return Ok(*value);
        }
        self.miss((address, Some(slot)));
        Ok(U256::ZERO)
    }
    fn block_hash(&mut self, _: u64) -> Result<B256, Infallible> {
        self.unsupported = true;
        Ok(B256::ZERO)
    }
}

enum Target {
    Calldata(usize),
    Slot(Address, U256),
}

#[derive(Default)]
struct Job {
    tx: TxEnv,
    data: Vec<u8>,
    axes: Vec<(Target, Vec<[u8; 32]>)>,
    status: Vec<u8>,
    gas: Vec<u32>,
    /// (offset, length) into `output` for each cell.
    spans: Vec<u32>,
    output: Vec<u8>,
}

#[derive(Default)]
struct Engine {
    snapshot: Snapshot,
    block: BlockEnv,
    spec: SpecId,
    chain_id: u64,
    job: Job,
    input: Vec<u8>,
    missing: Vec<u8>,
}

struct Global(UnsafeCell<Option<Engine>>);
// SAFETY: wasm32-unknown-unknown without the threads feature is single-threaded, and no export
// calls back into the host, so exports never overlap.
unsafe impl Sync for Global {}
static ENGINE: Global = Global(UnsafeCell::new(None));

fn engine() -> &'static mut Engine {
    // SAFETY: see `Global`; each export takes this reference once and drops it before returning.
    unsafe { (*ENGINE.0.get()).get_or_insert_with(Engine::default) }
}

/// Big-endian reader over the host's input buffer. The JavaScript host is the only writer; a
/// malformed buffer panics, which traps the instance instead of producing a result.
struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> &'a [u8] {
        let (head, tail) = self.0.split_at(n);
        self.0 = tail;
        head
    }
    fn u8(&mut self) -> u8 {
        self.take(1)[0]
    }
    fn u32(&mut self) -> usize {
        u32::from_be_bytes(self.take(4).try_into().unwrap()) as usize
    }
    fn u64(&mut self) -> u64 {
        u64::from_be_bytes(self.take(8).try_into().unwrap())
    }
    fn word(&mut self) -> U256 {
        U256::from_be_slice(self.take(32))
    }
    fn address(&mut self) -> Address {
        Address::from_slice(self.take(20))
    }
}

/// Reserves the input buffer and returns its address for the host to fill.
#[unsafe(no_mangle)]
pub extern "C" fn input(len: usize) -> *mut u8 {
    let e = engine();
    e.input.clear();
    e.input.resize(len, 0);
    e.input.as_mut_ptr()
}

/// Starts a new snapshot: spec id, chain id, block environment, forbidden addresses.
/// Returns 0 when the spec id is unknown.
#[unsafe(no_mangle)]
pub extern "C" fn open() -> u32 {
    let e = engine();
    let buffer = std::mem::take(&mut e.input);
    let mut r = Reader(&buffer);
    let Some(spec) = SpecId::try_from_u8(r.u8()) else {
        return 0;
    };
    *e = Engine {
        spec,
        chain_id: r.u64(),
        ..Default::default()
    };
    e.block.number = r.word();
    e.block.timestamp = r.word();
    e.block.gas_limit = r.u64();
    e.block.basefee = r.u64();
    e.block.beneficiary = r.address();
    e.block.prevrandao = Some(B256::from_slice(r.take(32)));
    e.block.blob_excess_gas_and_price = Some(BlobExcessGasAndPrice {
        excess_blob_gas: r.u64(),
        blob_gasprice: r.u64() as u128,
    });
    for _ in 0..r.u32() {
        let address = r.address();
        e.snapshot.forbidden.insert(address);
    }
    1
}

/// Supplies state: a sequence of tagged account (0 absent, 1 present) and storage (2) records.
#[unsafe(no_mangle)]
pub extern "C" fn supply() {
    let e = engine();
    let buffer = std::mem::take(&mut e.input);
    let mut r = Reader(&buffer);
    while !r.0.is_empty() {
        let tag = r.u8();
        let address = r.address();
        if tag == 2 {
            let slot = r.word();
            e.snapshot.storage.insert((address, slot), r.word());
            continue;
        }
        let info = (tag == 1).then(|| {
            let nonce = r.u64();
            let balance = r.word();
            let len = r.u32();
            let code = r.take(len);
            let code_hash = if len == 0 {
                KECCAK_EMPTY
            } else {
                keccak256(code)
            };
            AccountInfo {
                nonce,
                balance,
                code_hash,
                code: Some(Bytecode::new_raw(Bytes::copy_from_slice(code))),
                ..Default::default()
            }
        });
        e.snapshot.accounts.insert(address, info);
    }
    e.snapshot.missing.clear();
    e.snapshot.missing_order.clear();
}

/// Defines the grid. Returns the number of cells.
#[unsafe(no_mangle)]
pub extern "C" fn prepare() -> usize {
    let e = engine();
    let buffer = std::mem::take(&mut e.input);
    let mut r = Reader(&buffer);
    let mut job = Job::default();
    job.tx.caller = r.address();
    job.tx.kind = TxKind::Call(r.address());
    job.tx.value = r.word();
    job.tx.gas_limit = r.u64();
    job.tx.gas_price = r.u64() as u128;
    job.tx.chain_id = None;
    let len = r.u32();
    job.data = r.take(len).to_vec();
    for _ in 0..r.u32() {
        let target = match r.u8() {
            0 => Target::Calldata(r.u32()),
            _ => Target::Slot(r.address(), r.word()),
        };
        let count = r.u32();
        let values = (0..count).map(|_| r.take(32).try_into().unwrap()).collect();
        job.axes.push((target, values));
    }
    let cells = job.axes.iter().map(|a| a.1.len()).product();
    job.status = vec![PENDING; cells];
    job.gas = vec![0; cells];
    job.spans = vec![0; cells * 2];
    e.job = job;
    cells
}

/// Runs every pending cell; the last axis varies fastest. Returns the byte length of the list of
/// missing keys: zero means that every cell is final.
#[unsafe(no_mangle)]
pub extern "C" fn run() -> usize {
    let Engine {
        snapshot,
        block,
        spec,
        chain_id,
        job,
        missing,
        ..
    } = engine();
    let mut evm = Context::mainnet()
        .with_db(snapshot)
        .with_block(block.clone())
        .modify_cfg_chained(|cfg| {
            cfg.set_spec_and_mainnet_gas_params(*spec);
            cfg.chain_id = *chain_id;
            cfg.tx_chain_id_check = false;
            cfg.disable_nonce_check = true;
            cfg.disable_balance_check = true;
            cfg.disable_block_gas_limit = true;
        })
        .build_mainnet();
    let mut dry = 0;
    for cell in 0..job.status.len() {
        if job.status[cell] != PENDING {
            continue;
        }
        let db = &mut evm.ctx.journaled_state.database;
        db.overrides.clear();
        db.pending = false;
        db.unsupported = false;
        let known = db.missing_order.len();
        let mut rest = cell;
        for (target, values) in job.axes.iter().rev() {
            let value = &values[rest % values.len()];
            rest /= values.len();
            match target {
                Target::Calldata(at) => job.data[*at..*at + 32].copy_from_slice(value),
                Target::Slot(a, s) => db.overrides.push((*a, *s, U256::from_be_bytes(*value))),
            }
        }
        let tx = TxEnv {
            data: Bytes::copy_from_slice(&job.data),
            ..job.tx.clone()
        };
        let outcome = evm.transact(tx);
        let db = &evm.ctx.journaled_state.database;
        if db.unsupported {
            job.status[cell] = UNSUPPORTED;
            continue;
        }
        if db.pending {
            dry = if db.missing_order.len() == known {
                dry + 1
            } else {
                0
            };
            if dry == DRY_CELLS {
                break;
            }
            continue;
        }
        let Ok(outcome) = outcome else {
            job.status[cell] = INVALID;
            continue;
        };
        let result = outcome.result;
        job.status[cell] = match &result {
            ExecutionResult::Success { .. } => SUCCESS,
            ExecutionResult::Revert { .. } => REVERT,
            ExecutionResult::Halt { .. } => HALT,
        };
        job.gas[cell] = result.gas().total_gas_spent() as u32;
        let bytes = result.output().map(|b| b.as_ref()).unwrap_or(&[]);
        job.spans[cell * 2] = job.output.len() as u32;
        job.spans[cell * 2 + 1] = bytes.len() as u32;
        job.output.extend_from_slice(bytes);
    }
    missing.clear();
    for (address, slot) in &evm.ctx.journaled_state.database.missing_order {
        missing.push(slot.is_some() as u8);
        missing.extend_from_slice(address.as_slice());
        missing.extend_from_slice(&slot.unwrap_or_default().to_be_bytes::<32>());
    }
    missing.len()
}

macro_rules! view {
    ($name:ident, $($field:ident).+, $kind:ty) => {
        #[unsafe(no_mangle)]
        pub extern "C" fn $name() -> *const $kind {
            engine().$($field).+.as_ptr()
        }
    };
}
view!(missing_ptr, missing, u8);
view!(status_ptr, job.status, u8);
view!(gas_ptr, job.gas, u32);
view!(spans_ptr, job.spans, u32);
view!(output_ptr, job.output, u8);

#[unsafe(no_mangle)]
pub extern "C" fn output_len() -> usize {
    engine().job.output.len()
}
