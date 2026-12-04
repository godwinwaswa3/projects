use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use std::env;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::net::SocketAddr;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;
use std::time::Duration;

use drisschain_core::network::{
    AuthenticatedConnection, MessageKind, NetworkFrame, PeerManager, TcpPeerListener,
};

const PING: &[u8] = b"DRISSCHAIN_NODE_PING_V1";
const PONG: &[u8] = b"DRISSCHAIN_NODE_PONG_V1";

fn decode_hex_32(value: &str, label: &str) -> io::Result<[u8; 32]> {
    if value.len() != 64 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{label} must contain exactly 64 hexadecimal characters"),
        ));
    }

    let mut result = [0u8; 32];
    for (index, byte) in result.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&value[index * 2..index * 2 + 2], 16).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("{label} contains invalid hexadecimal"),
            )
        })?;
    }

    Ok(result)
}

fn encode_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn load_key(path: &Path) -> io::Result<Ed25519KeyPair> {
    let bytes = fs::read(path)?;
    Ed25519KeyPair::from_pkcs8(&bytes).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid Ed25519 PKCS#8 key file",
        )
    })
}

fn public_id(key: &Ed25519KeyPair) -> io::Result<[u8; 32]> {
    key.public_key().as_ref().try_into().map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "unexpected Ed25519 public key length",
        )
    })
}

fn keygen(path: &Path) -> io::Result<()> {
    if path.exists() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "key file already exists; refusing to overwrite it",
        ));
    }

    let document = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new())
        .map_err(|_| io::Error::other("secure Ed25519 key generation failed"))?;

    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;

    file.write_all(document.as_ref())?;
    file.sync_all()?;

    let key = Ed25519KeyPair::from_pkcs8(document.as_ref())
        .map_err(|_| io::Error::other("generated key could not be loaded"))?;

    println!("KEY_FILE={}", path.display());
    println!("PUBLIC_KEY={}", encode_hex(key.public_key().as_ref()));
    println!("Keep the private key file secret.");

    Ok(())
}

fn listen(
    address: SocketAddr,
    key_path: &Path,
    chain_id: [u8; 32],
    expected_peer: [u8; 32],
) -> io::Result<()> {
    let key = load_key(key_path)?;
    let own_id = public_id(&key)?;

    let listener = TcpPeerListener::bind(address, Duration::from_secs(15))?;
    println!("NODE_LISTENING={}", listener.local_addr()?);
    println!("NODE_PUBLIC_KEY={}", encode_hex(&own_id));
    println!("Waiting for authenticated peer...");

    let connection = listener.accept_authenticated(&key, chain_id, Some(expected_peer))?;

    let remote_id = connection.peer().public_key;
    println!("AUTHENTICATED_PEER={}", encode_hex(&remote_id));

    let mut manager = PeerManager::new(1, [expected_peer])?;
    manager.add_connection(connection)?;

    let frame = manager.receive_from(&remote_id)?;
    if frame.kind != MessageKind::Ping || frame.payload != PING {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unexpected message; expected the node Ping",
        ));
    }

    println!("RECEIVED_VALID_PING");

    manager.send_to(
        &remote_id,
        &NetworkFrame::new(MessageKind::Pong, PONG.to_vec())?,
    )?;

    println!("SENT_VALID_PONG");
    manager.remove_peer(&remote_id);
    println!("NODE_TEST_COMPLETE");

    Ok(())
}

fn connect(
    address: SocketAddr,
    key_path: &Path,
    chain_id: [u8; 32],
    expected_peer: [u8; 32],
) -> io::Result<()> {
    let key = load_key(key_path)?;
    let own_id = public_id(&key)?;

    println!("NODE_PUBLIC_KEY={}", encode_hex(&own_id));
    println!("CONNECTING_TO={address}");

    let connection = AuthenticatedConnection::connect(
        address,
        Duration::from_secs(5),
        &key,
        chain_id,
        Some(expected_peer),
    )?;

    let remote_id = connection.peer().public_key;
    println!("AUTHENTICATED_PEER={}", encode_hex(&remote_id));

    let mut manager = PeerManager::new(1, [expected_peer])?;
    manager.add_connection(connection)?;

    manager.send_to(
        &remote_id,
        &NetworkFrame::new(MessageKind::Ping, PING.to_vec())?,
    )?;

    println!("SENT_VALID_PING");

    let response = manager.receive_from(&remote_id)?;
    if response.kind != MessageKind::Pong || response.payload != PONG {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unexpected response; expected the node Pong",
        ));
    }

    println!("RECEIVED_VALID_PONG");
    manager.remove_peer(&remote_id);
    println!("NODE_TEST_SUCCESS");

    Ok(())
}

fn show_id(path: &Path) -> io::Result<()> {
    let key = load_key(path)?;
    println!("PUBLIC_KEY={}", encode_hex(key.public_key().as_ref()));
    Ok(())
}

fn usage() {
    eprintln!("Usage:");
    eprintln!("  drissnode keygen <private-key-file>");
    eprintln!("  drissnode show-id <private-key-file>");
    eprintln!(
        "  drissnode listen <bind-address> <private-key-file> <chain-id-hex> <trusted-peer-public-key-hex>"
    );
    eprintln!(
        "  drissnode connect <peer-address> <private-key-file> <chain-id-hex> <trusted-peer-public-key-hex>"
    );
}

fn run() -> io::Result<()> {
    let args: Vec<String> = env::args().collect();

    match args.get(1).map(String::as_str) {
        Some("keygen") if args.len() == 3 => keygen(Path::new(&args[2])),

        Some("show-id") if args.len() == 3 => show_id(Path::new(&args[2])),

        Some("listen") if args.len() == 6 => {
            let address = args[2]
                .parse::<SocketAddr>()
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid bind address"))?;
            let chain_id = decode_hex_32(&args[4], "chain ID")?;
            let peer = decode_hex_32(&args[5], "trusted peer key")?;
            listen(address, Path::new(&args[3]), chain_id, peer)
        }

        Some("connect") if args.len() == 6 => {
            let address = args[2]
                .parse::<SocketAddr>()
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid peer address"))?;
            let chain_id = decode_hex_32(&args[4], "chain ID")?;
            let peer = decode_hex_32(&args[5], "trusted peer key")?;
            connect(address, Path::new(&args[3]), chain_id, peer)
        }

        _ => {
            usage();
            Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid command",
            ))
        }
    }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("NODE_ERROR: {error}");
        std::process::exit(1);
    }
}
