use ring::rand::{SecureRandom, SystemRandom};
use ring::signature::{ED25519, Ed25519KeyPair, KeyPair, UnparsedPublicKey};
use sha2::{Digest, Sha256};

use std::collections::{BTreeMap, BTreeSet};
use std::io::{self, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs};
use std::time::Duration;

const MAGIC: &[u8; 8] = b"DRISNET1";
pub const NETWORK_PROTOCOL_VERSION: u16 = 1;
pub const MAX_FRAME_SIZE: usize = 1024 * 1024;
const HEADER_SIZE: usize = 47;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum MessageKind {
    Hello = 1,
    Ping = 2,
    Pong = 3,
    Transaction = 4,
    Block = 5,
    GetStatus = 6,
    Status = 7,
    GetBlocks = 8,
    Blocks = 9,
}

impl TryFrom<u8> for MessageKind {
    type Error = io::Error;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            1 => Ok(Self::Hello),
            2 => Ok(Self::Ping),
            3 => Ok(Self::Pong),
            4 => Ok(Self::Transaction),
            5 => Ok(Self::Block),
            6 => Ok(Self::GetStatus),
            7 => Ok(Self::Status),
            8 => Ok(Self::GetBlocks),
            9 => Ok(Self::Blocks),
            _ => Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unknown network message kind",
            )),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct NetworkFrame {
    pub kind: MessageKind,
    pub payload: Vec<u8>,
}

impl NetworkFrame {
    pub fn new(kind: MessageKind, payload: Vec<u8>) -> io::Result<Self> {
        if payload.len() > MAX_FRAME_SIZE {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "network frame exceeds maximum size",
            ));
        }

        Ok(Self { kind, payload })
    }
}

/// Write one versioned, bounded network frame.
///
/// The checksum detects accidental corruption. It does not authenticate peers.
pub fn write_frame<W: Write>(writer: &mut W, frame: &NetworkFrame) -> io::Result<()> {
    if frame.payload.len() > MAX_FRAME_SIZE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "network frame exceeds maximum size",
        ));
    }

    let length = u32::try_from(frame.payload.len()).map_err(|_| {
        io::Error::new(io::ErrorKind::InvalidInput, "network frame length overflow")
    })?;

    let checksum: [u8; 32] = Sha256::digest(&frame.payload).into();

    writer.write_all(MAGIC)?;
    writer.write_all(&NETWORK_PROTOCOL_VERSION.to_le_bytes())?;
    writer.write_all(&[frame.kind as u8])?;
    writer.write_all(&length.to_le_bytes())?;
    writer.write_all(&checksum)?;
    writer.write_all(&frame.payload)?;

    Ok(())
}

/// Read and validate one network frame before returning its payload.
pub fn read_frame<R: Read>(reader: &mut R) -> io::Result<NetworkFrame> {
    let mut header = [0u8; HEADER_SIZE];
    reader.read_exact(&mut header)?;

    if &header[0..8] != MAGIC {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid network frame magic",
        ));
    }

    let version = u16::from_le_bytes([header[8], header[9]]);
    if version != NETWORK_PROTOCOL_VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "unsupported network protocol version",
        ));
    }

    let kind = MessageKind::try_from(header[10])?;
    let length = u32::from_le_bytes([header[11], header[12], header[13], header[14]]) as usize;

    if length > MAX_FRAME_SIZE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "incoming network frame exceeds maximum size",
        ));
    }

    let expected_checksum = &header[15..47];
    let mut payload = vec![0u8; length];
    reader.read_exact(&mut payload)?;

    let actual_checksum = Sha256::digest(&payload);
    if actual_checksum.as_slice() != expected_checksum {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "network frame checksum mismatch",
        ));
    }

    Ok(NetworkFrame { kind, payload })
}

/// A TCP listener for incoming DrissChain peer connections.
///
/// The caller controls the bind address. Use an explicit address rather
/// than exposing the node on every network interface unintentionally.
pub struct TcpPeerListener {
    listener: TcpListener,
    io_timeout: Duration,
}

impl TcpPeerListener {
    pub fn bind<A: ToSocketAddrs>(address: A, io_timeout: Duration) -> io::Result<Self> {
        if io_timeout.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "peer I/O timeout must be greater than zero",
            ));
        }

        let listener = TcpListener::bind(address)?;

        Ok(Self {
            listener,
            io_timeout,
        })
    }

    pub fn local_addr(&self) -> io::Result<SocketAddr> {
        self.listener.local_addr()
    }

    /// Accept one TCP connection and apply bounded read/write timeouts.
    fn accept(&self) -> io::Result<PeerConnection> {
        let (stream, _) = self.listener.accept()?;
        PeerConnection::configure(stream, self.io_timeout)
    }

    /// Accept a connection and complete mutual peer authentication.
    pub fn accept_authenticated(
        &self,
        keypair: &Ed25519KeyPair,
        chain_id: [u8; 32],
        expected_peer: Option<[u8; 32]>,
    ) -> io::Result<AuthenticatedConnection> {
        let mut connection = self.accept()?;
        let peer = connection.authenticate_responder(keypair, chain_id, expected_peer)?;

        Ok(AuthenticatedConnection { connection, peer })
    }
}

/// One TCP peer connection carrying framed DrissChain messages.
struct PeerConnection {
    stream: TcpStream,
}

impl PeerConnection {
    fn configure(stream: TcpStream, timeout: Duration) -> io::Result<Self> {
        stream.set_nodelay(true)?;
        stream.set_read_timeout(Some(timeout))?;
        stream.set_write_timeout(Some(timeout))?;

        Ok(Self { stream })
    }

    /// Establish an outbound peer connection with a finite connect timeout.
    fn connect(address: SocketAddr, timeout: Duration) -> io::Result<Self> {
        if timeout.is_zero() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "peer connection timeout must be greater than zero",
            ));
        }

        let stream = TcpStream::connect_timeout(&address, timeout)?;
        Self::configure(stream, timeout)
    }

    fn peer_addr(&self) -> io::Result<SocketAddr> {
        self.stream.peer_addr()
    }

    fn send(&mut self, frame: &NetworkFrame) -> io::Result<()> {
        write_frame(&mut self.stream, frame)
    }

    fn receive(&mut self) -> io::Result<NetworkFrame> {
        read_frame(&mut self.stream)
    }

    /// Authenticate this connection as the initiator.
    fn authenticate_initiator(
        &mut self,
        keypair: &Ed25519KeyPair,
        chain_id: [u8; 32],
        expected_peer: Option<[u8; 32]>,
    ) -> io::Result<AuthenticatedPeer> {
        let local_id: [u8; 32] = keypair
            .public_key()
            .as_ref()
            .try_into()
            .map_err(|_| auth_error("invalid local Ed25519 public key"))?;

        let nonce_i = fresh_auth_nonce()?;
        let zero_id = [0u8; 32];
        let zero_nonce = [0u8; 32];

        let init_message = auth_message(
            b"INIT",
            &chain_id,
            &local_id,
            &zero_id,
            &nonce_i,
            &zero_nonce,
        );
        let init_signature = sign_auth_message(keypair, &init_message);

        let mut payload = Vec::with_capacity(161);
        payload.push(1);
        payload.extend_from_slice(&chain_id);
        payload.extend_from_slice(&local_id);
        payload.extend_from_slice(&nonce_i);
        payload.extend_from_slice(&init_signature);
        send_auth_payload(self, payload)?;

        let response = receive_auth_payload(self, 2, 129)?;
        let remote_id: [u8; 32] = response[1..33]
            .try_into()
            .map_err(|_| auth_error("invalid responder identity"))?;
        let nonce_r: [u8; 32] = response[33..65]
            .try_into()
            .map_err(|_| auth_error("invalid responder challenge"))?;

        check_expected_peer(expected_peer.as_ref(), &remote_id)?;

        let response_message = auth_message(
            b"RESPONDER",
            &chain_id,
            &local_id,
            &remote_id,
            &nonce_i,
            &nonce_r,
        );
        verify_auth_signature(&remote_id, &response_message, &response[65..129])?;

        let finish_message = auth_message(
            b"INITIATOR_FINISH",
            &chain_id,
            &local_id,
            &remote_id,
            &nonce_i,
            &nonce_r,
        );
        let finish_signature = sign_auth_message(keypair, &finish_message);

        let mut finish_payload = Vec::with_capacity(65);
        finish_payload.push(3);
        finish_payload.extend_from_slice(&finish_signature);
        send_auth_payload(self, finish_payload)?;

        let acknowledgement = receive_auth_payload(self, 4, 65)?;
        let acknowledgement_message = auth_message(
            b"RESPONDER_FINISH",
            &chain_id,
            &local_id,
            &remote_id,
            &nonce_i,
            &nonce_r,
        );
        verify_auth_signature(
            &remote_id,
            &acknowledgement_message,
            &acknowledgement[1..65],
        )?;

        Ok(AuthenticatedPeer {
            public_key: remote_id,
        })
    }

    /// Authenticate this connection as the responder.
    fn authenticate_responder(
        &mut self,
        keypair: &Ed25519KeyPair,
        chain_id: [u8; 32],
        expected_peer: Option<[u8; 32]>,
    ) -> io::Result<AuthenticatedPeer> {
        let local_id: [u8; 32] = keypair
            .public_key()
            .as_ref()
            .try_into()
            .map_err(|_| auth_error("invalid local Ed25519 public key"))?;

        let init = receive_auth_payload(self, 1, 161)?;
        let received_chain: [u8; 32] = init[1..33]
            .try_into()
            .map_err(|_| auth_error("invalid chain identity"))?;

        if received_chain != chain_id {
            return Err(auth_error("peer belongs to a different chain"));
        }

        let remote_id: [u8; 32] = init[33..65]
            .try_into()
            .map_err(|_| auth_error("invalid initiator identity"))?;
        let nonce_i: [u8; 32] = init[65..97]
            .try_into()
            .map_err(|_| auth_error("invalid initiator challenge"))?;

        check_expected_peer(expected_peer.as_ref(), &remote_id)?;

        let zero_id = [0u8; 32];
        let zero_nonce = [0u8; 32];
        let init_message = auth_message(
            b"INIT",
            &chain_id,
            &remote_id,
            &zero_id,
            &nonce_i,
            &zero_nonce,
        );
        verify_auth_signature(&remote_id, &init_message, &init[97..161])?;

        let nonce_r = fresh_auth_nonce()?;
        let response_message = auth_message(
            b"RESPONDER",
            &chain_id,
            &remote_id,
            &local_id,
            &nonce_i,
            &nonce_r,
        );
        let response_signature = sign_auth_message(keypair, &response_message);

        let mut response_payload = Vec::with_capacity(129);
        response_payload.push(2);
        response_payload.extend_from_slice(&local_id);
        response_payload.extend_from_slice(&nonce_r);
        response_payload.extend_from_slice(&response_signature);
        send_auth_payload(self, response_payload)?;

        let finish = receive_auth_payload(self, 3, 65)?;
        let finish_message = auth_message(
            b"INITIATOR_FINISH",
            &chain_id,
            &remote_id,
            &local_id,
            &nonce_i,
            &nonce_r,
        );
        verify_auth_signature(&remote_id, &finish_message, &finish[1..65])?;

        let acknowledgement_message = auth_message(
            b"RESPONDER_FINISH",
            &chain_id,
            &remote_id,
            &local_id,
            &nonce_i,
            &nonce_r,
        );
        let acknowledgement_signature = sign_auth_message(keypair, &acknowledgement_message);

        let mut acknowledgement_payload = Vec::with_capacity(65);
        acknowledgement_payload.push(4);
        acknowledgement_payload.extend_from_slice(&acknowledgement_signature);
        send_auth_payload(self, acknowledgement_payload)?;

        Ok(AuthenticatedPeer {
            public_key: remote_id,
        })
    }

    fn shutdown(&self) -> io::Result<()> {
        self.stream.shutdown(std::net::Shutdown::Both)
    }
}

/// A peer connection that can only be created after mutual authentication.
///
/// Handshake frames are reserved for authentication and cannot be sent or
/// received through this application-level interface.

/// Tracks authenticated peers admitted by an explicit trust allowlist.
///
/// This registry stores peer identities, not sockets. The node runtime
/// remains responsible for owning and managing the corresponding connections.
pub struct PeerRegistry {
    trusted: BTreeSet<[u8; 32]>,
    connected: BTreeMap<[u8; 32], AuthenticatedPeer>,
    max_peers: usize,
}

impl PeerRegistry {
    /// Create a registry with a non-empty allowlist and positive capacity.
    pub fn new<I>(max_peers: usize, trusted_peers: I) -> io::Result<Self>
    where
        I: IntoIterator<Item = [u8; 32]>,
    {
        if max_peers == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "maximum peer count must be greater than zero",
            ));
        }

        let trusted: BTreeSet<[u8; 32]> = trusted_peers.into_iter().collect();

        if trusted.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "trusted peer allowlist must not be empty",
            ));
        }

        Ok(Self {
            trusted,
            connected: BTreeMap::new(),
            max_peers,
        })
    }

    /// Admit an authenticated peer only if it is trusted and capacity remains.
    pub fn register(&mut self, peer: AuthenticatedPeer) -> io::Result<()> {
        let identity = peer.public_key;

        if !self.trusted.contains(&identity) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "peer identity is not in the trusted allowlist",
            ));
        }

        if self.connected.contains_key(&identity) {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "peer is already registered",
            ));
        }

        if self.connected.len() >= self.max_peers {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "maximum connected peer count reached",
            ));
        }

        self.connected.insert(identity, peer);
        Ok(())
    }

    /// Remove a peer from the connected registry.
    pub fn unregister(&mut self, identity: &[u8; 32]) -> bool {
        self.connected.remove(identity).is_some()
    }

    pub fn contains(&self, identity: &[u8; 32]) -> bool {
        self.connected.contains_key(identity)
    }

    pub fn get(&self, identity: &[u8; 32]) -> Option<&AuthenticatedPeer> {
        self.connected.get(identity)
    }

    pub fn len(&self) -> usize {
        self.connected.len()
    }

    pub fn is_empty(&self) -> bool {
        self.connected.is_empty()
    }

    pub fn capacity(&self) -> usize {
        self.max_peers
    }

    pub fn is_trusted(&self, identity: &[u8; 32]) -> bool {
        self.trusted.contains(identity)
    }
}

/// Owns authenticated peer connections and routes application messages.
///
/// Admission is controlled by the trusted identity allowlist and capacity
/// enforced by PeerRegistry.
pub struct PeerManager {
    registry: PeerRegistry,
    connections: BTreeMap<[u8; 32], AuthenticatedConnection>,
}

impl PeerManager {
    pub fn new<I>(max_peers: usize, trusted_peers: I) -> io::Result<Self>
    where
        I: IntoIterator<Item = [u8; 32]>,
    {
        Ok(Self {
            registry: PeerRegistry::new(max_peers, trusted_peers)?,
            connections: BTreeMap::new(),
        })
    }

    /// Add an already authenticated connection to the live peer set.
    pub fn add_connection(&mut self, connection: AuthenticatedConnection) -> io::Result<()> {
        let peer = connection.peer();
        self.registry.register(peer)?;
        self.connections.insert(peer.public_key, connection);
        Ok(())
    }

    /// Remove and close a peer connection.
    pub fn remove_peer(&mut self, identity: &[u8; 32]) -> bool {
        let removed = self.connections.remove(identity).is_some();
        if removed {
            self.registry.unregister(identity);
        }
        removed
    }

    pub fn contains(&self, identity: &[u8; 32]) -> bool {
        self.connections.contains_key(identity)
    }

    pub fn len(&self) -> usize {
        self.connections.len()
    }

    pub fn is_empty(&self) -> bool {
        self.connections.is_empty()
    }

    pub fn peer_ids(&self) -> impl Iterator<Item = &[u8; 32]> {
        self.connections.keys()
    }

    /// Send one application frame to a specific authenticated peer.
    /// Automatically unregister the peer if the socket operation fails.
    pub fn send_to(&mut self, identity: &[u8; 32], frame: &NetworkFrame) -> io::Result<()> {
        let result = match self.connections.get_mut(identity) {
            Some(connection) => connection.send(frame),
            None => {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    "peer is not connected",
                ));
            }
        };

        if result.is_err() {
            self.remove_peer(identity);
        }

        result
    }

    /// Receive one application frame from a specific authenticated peer.
    /// EOF, invalid frames, and timeouts remove the failed peer.
    pub fn receive_from(&mut self, identity: &[u8; 32]) -> io::Result<NetworkFrame> {
        let result = match self.connections.get_mut(identity) {
            Some(connection) => connection.receive(),
            None => {
                return Err(io::Error::new(
                    io::ErrorKind::NotFound,
                    "peer is not connected",
                ));
            }
        };

        if result.is_err() {
            self.remove_peer(identity);
        }

        result
    }

    /// Broadcast to connected peers and remove connections whose sends fail.
    ///
    /// Returns the first send error after attempting every peer. Peers that
    /// received the frame before or during the failure may already have it.
    pub fn broadcast(&mut self, frame: &NetworkFrame) -> io::Result<usize> {
        if frame.kind == MessageKind::Hello {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Hello frames are reserved for peer authentication",
            ));
        }

        let mut sent = 0;
        let mut failed = Vec::new();
        let mut first_error = None;

        for (identity, connection) in &mut self.connections {
            match connection.send(frame) {
                Ok(()) => sent += 1,
                Err(error) => {
                    failed.push(*identity);
                    if first_error.is_none() {
                        first_error = Some(error);
                    }
                }
            }
        }

        for identity in failed {
            self.remove_peer(&identity);
        }

        match first_error {
            Some(error) => Err(error),
            None => Ok(sent),
        }
    }
}

pub struct AuthenticatedConnection {
    connection: PeerConnection,
    peer: AuthenticatedPeer,
}

impl AuthenticatedConnection {
    /// Connect to a peer and complete mutual Ed25519 authentication.
    pub fn connect(
        address: SocketAddr,
        timeout: Duration,
        keypair: &Ed25519KeyPair,
        chain_id: [u8; 32],
        expected_peer: Option<[u8; 32]>,
    ) -> io::Result<Self> {
        let mut connection = PeerConnection::connect(address, timeout)?;
        let peer = connection.authenticate_initiator(keypair, chain_id, expected_peer)?;

        Ok(Self { connection, peer })
    }

    /// Return the authenticated remote public-key identity.
    pub fn peer(&self) -> AuthenticatedPeer {
        self.peer
    }

    pub fn peer_addr(&self) -> io::Result<SocketAddr> {
        self.connection.peer_addr()
    }

    /// Send an application message. Hello is reserved for the handshake.
    pub fn send(&mut self, frame: &NetworkFrame) -> io::Result<()> {
        if frame.kind == MessageKind::Hello {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Hello frames are reserved for peer authentication",
            ));
        }

        self.connection.send(frame)
    }

    /// Receive an application message. Reject post-handshake Hello frames.
    pub fn receive(&mut self) -> io::Result<NetworkFrame> {
        let frame = self.connection.receive()?;

        if frame.kind == MessageKind::Hello {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "unexpected Hello frame after peer authentication",
            ));
        }

        Ok(frame)
    }

    pub fn shutdown(&self) -> io::Result<()> {
        self.connection.shutdown()
    }
}

/// Identity whose private-key possession was verified by the handshake.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AuthenticatedPeer {
    pub public_key: [u8; 32],
}

fn auth_error(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::PermissionDenied, message)
}

fn fresh_auth_nonce() -> io::Result<[u8; 32]> {
    let mut nonce = [0u8; 32];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| io::Error::new(io::ErrorKind::Other, "secure random generation failed"))?;
    Ok(nonce)
}

fn auth_message(
    phase: &[u8],
    chain_id: &[u8; 32],
    initiator: &[u8; 32],
    responder: &[u8; 32],
    nonce_i: &[u8; 32],
    nonce_r: &[u8; 32],
) -> Vec<u8> {
    let mut message = Vec::with_capacity(160 + phase.len());
    message.extend_from_slice(b"DRISSCHAIN_PEER_AUTH_V1");
    message.extend_from_slice(&(phase.len() as u16).to_le_bytes());
    message.extend_from_slice(phase);
    message.extend_from_slice(&NETWORK_PROTOCOL_VERSION.to_le_bytes());
    message.extend_from_slice(chain_id);
    message.extend_from_slice(initiator);
    message.extend_from_slice(responder);
    message.extend_from_slice(nonce_i);
    message.extend_from_slice(nonce_r);
    message
}

fn sign_auth_message(keypair: &Ed25519KeyPair, message: &[u8]) -> [u8; 64] {
    let signature = keypair.sign(message);
    let mut output = [0u8; 64];
    output.copy_from_slice(signature.as_ref());
    output
}

fn verify_auth_signature(
    public_key: &[u8; 32],
    message: &[u8],
    signature: &[u8],
) -> io::Result<()> {
    UnparsedPublicKey::new(&ED25519, public_key)
        .verify(message, signature)
        .map_err(|_| auth_error("peer Ed25519 signature verification failed"))
}

fn check_expected_peer(expected: Option<&[u8; 32]>, actual: &[u8; 32]) -> io::Result<()> {
    if expected.is_some_and(|key| key != actual) {
        return Err(auth_error("peer identity does not match expected identity"));
    }
    Ok(())
}

fn send_auth_payload(connection: &mut PeerConnection, payload: Vec<u8>) -> io::Result<()> {
    connection.send(&NetworkFrame::new(MessageKind::Hello, payload)?)
}

fn receive_auth_payload(
    connection: &mut PeerConnection,
    expected_subtype: u8,
    expected_length: usize,
) -> io::Result<Vec<u8>> {
    let frame = connection.receive()?;
    if frame.kind != MessageKind::Hello
        || frame.payload.len() != expected_length
        || frame.payload.first() != Some(&expected_subtype)
    {
        return Err(auth_error("malformed peer authentication message"));
    }
    Ok(frame.payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn peer_registry_accepts_trusted_authenticated_identity() {
        let identity = [21u8; 32];
        let peer = AuthenticatedPeer {
            public_key: identity,
        };

        let mut registry = PeerRegistry::new(3, [identity]).unwrap();

        assert!(registry.is_trusted(&identity));
        assert!(registry.is_empty());
        assert_eq!(registry.capacity(), 3);

        registry.register(peer).unwrap();

        assert_eq!(registry.len(), 1);
        assert!(registry.contains(&identity));
        assert_eq!(registry.get(&identity), Some(&peer));
    }

    #[test]
    fn peer_registry_rejects_untrusted_identity() {
        let trusted = [22u8; 32];
        let untrusted = [23u8; 32];

        let mut registry = PeerRegistry::new(3, [trusted]).unwrap();

        let result = registry.register(AuthenticatedPeer {
            public_key: untrusted,
        });

        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
        assert!(!registry.contains(&untrusted));
        assert_eq!(registry.len(), 0);
    }

    #[test]
    fn peer_registry_rejects_duplicate_identity() {
        let identity = [24u8; 32];
        let peer = AuthenticatedPeer {
            public_key: identity,
        };

        let mut registry = PeerRegistry::new(3, [identity]).unwrap();

        registry.register(peer).unwrap();

        assert_eq!(
            registry.register(peer).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(registry.len(), 1);
    }

    #[test]
    fn peer_registry_enforces_capacity() {
        let first = [25u8; 32];
        let second = [26u8; 32];

        let mut registry = PeerRegistry::new(1, [first, second]).unwrap();

        registry
            .register(AuthenticatedPeer { public_key: first })
            .unwrap();

        assert_eq!(
            registry
                .register(AuthenticatedPeer { public_key: second })
                .unwrap_err()
                .kind(),
            io::ErrorKind::WouldBlock
        );

        assert_eq!(registry.len(), 1);
        assert!(!registry.contains(&second));
    }

    #[test]
    fn peer_registry_removes_disconnected_identity() {
        let identity = [27u8; 32];
        let mut registry = PeerRegistry::new(2, [identity]).unwrap();

        registry
            .register(AuthenticatedPeer {
                public_key: identity,
            })
            .unwrap();

        assert!(registry.unregister(&identity));
        assert!(!registry.unregister(&identity));
        assert!(!registry.contains(&identity));
        assert!(registry.is_empty());
    }

    #[test]
    fn peer_registry_rejects_empty_allowlist_and_zero_capacity() {
        assert!(PeerRegistry::new(5, []).is_err());
        assert!(PeerRegistry::new(0, [[28u8; 32]]).is_err());
    }

    #[test]
    fn peer_manager_routes_and_broadcasts_authenticated_messages() {
        use ring::signature::{Ed25519KeyPair, KeyPair};
        use std::thread;

        let chain_id = [61u8; 32];
        let client_key = Ed25519KeyPair::from_seed_unchecked(&[31u8; 32]).unwrap();
        let server_key = Ed25519KeyPair::from_seed_unchecked(&[32u8; 32]).unwrap();

        let client_id: [u8; 32] = client_key.public_key().as_ref().try_into().unwrap();
        let server_id: [u8; 32] = server_key.public_key().as_ref().try_into().unwrap();

        let listener = TcpPeerListener::bind("127.0.0.1:0", Duration::from_secs(3)).unwrap();
        let address = listener.local_addr().unwrap();

        let server = thread::spawn(move || {
            let mut manager = PeerManager::new(2, [client_id]).unwrap();

            let connection = listener
                .accept_authenticated(&server_key, chain_id, Some(client_id))
                .unwrap();

            manager.add_connection(connection).unwrap();
            assert_eq!(manager.len(), 1);
            assert!(manager.contains(&client_id));

            let first = manager.receive_from(&client_id).unwrap();
            assert_eq!(first.kind, MessageKind::Ping);
            assert_eq!(first.payload, b"direct message");

            let second = manager.receive_from(&client_id).unwrap();
            assert_eq!(second.kind, MessageKind::Ping);
            assert_eq!(second.payload, b"broadcast message");

            manager
                .send_to(
                    &client_id,
                    &NetworkFrame::new(MessageKind::Pong, b"reply".to_vec()).unwrap(),
                )
                .unwrap();

            assert!(manager.remove_peer(&client_id));
            assert!(manager.is_empty());
            assert!(!manager.remove_peer(&client_id));
        });

        let mut manager = PeerManager::new(2, [server_id]).unwrap();
        let connection = AuthenticatedConnection::connect(
            address,
            Duration::from_secs(3),
            &client_key,
            chain_id,
            Some(server_id),
        )
        .unwrap();

        manager.add_connection(connection).unwrap();
        assert_eq!(manager.peer_ids().count(), 1);

        manager
            .send_to(
                &server_id,
                &NetworkFrame::new(MessageKind::Ping, b"direct message".to_vec()).unwrap(),
            )
            .unwrap();

        let broadcast =
            NetworkFrame::new(MessageKind::Ping, b"broadcast message".to_vec()).unwrap();

        assert_eq!(manager.broadcast(&broadcast).unwrap(), 1);

        let response = manager.receive_from(&server_id).unwrap();
        assert_eq!(response.kind, MessageKind::Pong);
        assert_eq!(response.payload, b"reply");

        assert!(manager.remove_peer(&server_id));
        assert!(manager.send_to(&server_id, &broadcast).is_err());

        server.join().unwrap();
    }

    #[test]
    fn peer_manager_rejects_authenticated_but_untrusted_connection() {
        use ring::signature::Ed25519KeyPair;
        use std::thread;

        let chain_id = [71u8; 32];
        let client_key = Ed25519KeyPair::from_seed_unchecked(&[41u8; 32]).unwrap();
        let server_key = Ed25519KeyPair::from_seed_unchecked(&[42u8; 32]).unwrap();

        let listener = TcpPeerListener::bind("127.0.0.1:0", Duration::from_secs(3)).unwrap();
        let address = listener.local_addr().unwrap();

        let server = thread::spawn(move || {
            let mut manager = PeerManager::new(2, [[99u8; 32]]).unwrap();

            let connection = listener
                .accept_authenticated(&server_key, chain_id, None)
                .unwrap();

            let result = manager.add_connection(connection);
            assert_eq!(result.unwrap_err().kind(), io::ErrorKind::PermissionDenied);
            assert!(manager.is_empty());
        });

        let _client = AuthenticatedConnection::connect(
            address,
            Duration::from_secs(3),
            &client_key,
            chain_id,
            None,
        )
        .unwrap();

        server.join().unwrap();
    }

    #[test]
    fn peer_manager_removes_peer_after_remote_disconnect() {
        use ring::signature::{Ed25519KeyPair, KeyPair};
        use std::thread;

        let chain_id = [91u8; 32];
        let client_key = Ed25519KeyPair::from_seed_unchecked(&[51u8; 32]).unwrap();
        let server_key = Ed25519KeyPair::from_seed_unchecked(&[52u8; 32]).unwrap();

        let client_id: [u8; 32] = client_key.public_key().as_ref().try_into().unwrap();
        let server_id: [u8; 32] = server_key.public_key().as_ref().try_into().unwrap();

        let listener = TcpPeerListener::bind("127.0.0.1:0", Duration::from_secs(3)).unwrap();
        let address = listener.local_addr().unwrap();

        let server = thread::spawn(move || {
            let peer = listener
                .accept_authenticated(&server_key, chain_id, Some(client_id))
                .unwrap();

            peer.shutdown().unwrap();
        });

        let connection = AuthenticatedConnection::connect(
            address,
            Duration::from_secs(3),
            &client_key,
            chain_id,
            Some(server_id),
        )
        .unwrap();

        let mut manager = PeerManager::new(1, [server_id]).unwrap();
        manager.add_connection(connection).unwrap();

        assert!(manager.contains(&server_id));
        let result = manager.receive_from(&server_id);

        assert!(result.is_err());
        assert!(!manager.contains(&server_id));
        assert!(manager.is_empty());

        server.join().unwrap();
    }

    #[test]
    fn peer_manager_rejects_hello_broadcast() {
        let mut manager = PeerManager::new(1, [[81u8; 32]]).unwrap();
        let hello = NetworkFrame::new(MessageKind::Hello, vec![1]).unwrap();

        assert_eq!(
            manager.broadcast(&hello).unwrap_err().kind(),
            io::ErrorKind::PermissionDenied
        );
    }

    #[test]
    fn authenticated_connections_exchange_only_application_frames() {
        use ring::signature::{Ed25519KeyPair, KeyPair};
        use std::thread;

        let chain_id = [51u8; 32];
        let client_key = Ed25519KeyPair::from_seed_unchecked(&[11u8; 32]).unwrap();
        let server_key = Ed25519KeyPair::from_seed_unchecked(&[12u8; 32]).unwrap();

        let client_id: [u8; 32] = client_key.public_key().as_ref().try_into().unwrap();
        let server_id: [u8; 32] = server_key.public_key().as_ref().try_into().unwrap();

        let listener = TcpPeerListener::bind("127.0.0.1:0", Duration::from_secs(3)).unwrap();
        let address = listener.local_addr().unwrap();

        let server = thread::spawn(move || {
            let mut peer = listener
                .accept_authenticated(&server_key, chain_id, Some(client_id))
                .unwrap();

            assert_eq!(peer.peer().public_key, client_id);

            let received = peer.receive().unwrap();
            assert_eq!(received.kind, MessageKind::Ping);
            assert_eq!(received.payload, b"authenticated ping");

            peer.send(
                &NetworkFrame::new(MessageKind::Pong, b"authenticated pong".to_vec()).unwrap(),
            )
            .unwrap();
        });

        let mut client = AuthenticatedConnection::connect(
            address,
            Duration::from_secs(3),
            &client_key,
            chain_id,
            Some(server_id),
        )
        .unwrap();

        assert_eq!(client.peer().public_key, server_id);

        let hello = NetworkFrame::new(MessageKind::Hello, vec![1]).unwrap();
        assert!(client.send(&hello).is_err());

        client
            .send(&NetworkFrame::new(MessageKind::Ping, b"authenticated ping".to_vec()).unwrap())
            .unwrap();

        let response = client.receive().unwrap();
        assert_eq!(response.kind, MessageKind::Pong);
        assert_eq!(response.payload, b"authenticated pong");

        server.join().unwrap();
    }

    #[test]
    fn peers_complete_mutual_ed25519_authentication() {
        use ring::signature::{Ed25519KeyPair, KeyPair};
        use std::thread;

        let chain_id = [42u8; 32];
        let client_key = Ed25519KeyPair::from_seed_unchecked(&[1u8; 32]).unwrap();
        let server_key = Ed25519KeyPair::from_seed_unchecked(&[2u8; 32]).unwrap();

        let client_id: [u8; 32] = client_key.public_key().as_ref().try_into().unwrap();
        let server_id: [u8; 32] = server_key.public_key().as_ref().try_into().unwrap();

        let listener = TcpPeerListener::bind("127.0.0.1:0", Duration::from_secs(3)).unwrap();
        let address = listener.local_addr().unwrap();

        let server = thread::spawn(move || {
            let mut connection = listener.accept().unwrap();
            connection
                .authenticate_responder(&server_key, chain_id, Some(client_id))
                .unwrap()
        });

        let mut client = PeerConnection::connect(address, Duration::from_secs(3)).unwrap();
        let authenticated = client
            .authenticate_initiator(&client_key, chain_id, Some(server_id))
            .unwrap();

        assert_eq!(authenticated.public_key, server_id);
        assert_eq!(server.join().unwrap().public_key, client_id);
    }

    #[test]
    fn peer_authentication_rejects_wrong_chain_identity() {
        use ring::signature::Ed25519KeyPair;
        use std::thread;

        let server_key = Ed25519KeyPair::from_seed_unchecked(&[3u8; 32]).unwrap();
        let client_key = Ed25519KeyPair::from_seed_unchecked(&[4u8; 32]).unwrap();

        let listener = TcpPeerListener::bind("127.0.0.1:0", Duration::from_secs(3)).unwrap();
        let address = listener.local_addr().unwrap();

        let server = thread::spawn(move || {
            let mut connection = listener.accept().unwrap();
            connection
                .authenticate_responder(&server_key, [9u8; 32], None)
                .is_err()
        });

        let mut client = PeerConnection::connect(address, Duration::from_secs(3)).unwrap();
        assert!(
            client
                .authenticate_initiator(&client_key, [8u8; 32], None)
                .is_err()
        );
        assert!(server.join().unwrap());
    }

    #[test]
    fn peer_auth_signature_binds_chain_and_both_challenges() {
        use ring::signature::{Ed25519KeyPair, KeyPair};

        let key = Ed25519KeyPair::from_seed_unchecked(&[5u8; 32]).unwrap();
        let public_key: [u8; 32] = key.public_key().as_ref().try_into().unwrap();

        let chain = [1u8; 32];
        let initiator = [2u8; 32];
        let responder = [3u8; 32];
        let nonce_i = [4u8; 32];
        let nonce_r = [5u8; 32];

        let message = auth_message(
            b"RESPONDER",
            &chain,
            &initiator,
            &responder,
            &nonce_i,
            &nonce_r,
        );
        let signature = sign_auth_message(&key, &message);
        assert!(verify_auth_signature(&public_key, &message, &signature).is_ok());

        let altered_nonce = [6u8; 32];
        let altered = auth_message(
            b"RESPONDER",
            &chain,
            &initiator,
            &responder,
            &nonce_i,
            &altered_nonce,
        );
        assert!(verify_auth_signature(&public_key, &altered, &signature).is_err());

        let altered_chain = [7u8; 32];
        let altered = auth_message(
            b"RESPONDER",
            &altered_chain,
            &initiator,
            &responder,
            &nonce_i,
            &nonce_r,
        );
        assert!(verify_auth_signature(&public_key, &altered, &signature).is_err());
    }

    #[test]
    fn tcp_peer_connections_exchange_framed_messages() {
        use std::thread;

        let timeout = Duration::from_secs(3);
        let listener = TcpPeerListener::bind("127.0.0.1:0", timeout).unwrap();
        let address = listener.local_addr().unwrap();

        let server = thread::spawn(move || {
            let mut peer = listener.accept().unwrap();

            let received = peer.receive().unwrap();
            assert_eq!(received.kind, MessageKind::Ping);
            assert_eq!(received.payload, b"hello node");

            peer.send(&NetworkFrame::new(MessageKind::Pong, b"hello back".to_vec()).unwrap())
                .unwrap();
        });

        let mut client = PeerConnection::connect(address, timeout).unwrap();

        client
            .send(&NetworkFrame::new(MessageKind::Ping, b"hello node".to_vec()).unwrap())
            .unwrap();

        let response = client.receive().unwrap();
        assert_eq!(response.kind, MessageKind::Pong);
        assert_eq!(response.payload, b"hello back");

        server.join().unwrap();
    }

    #[test]
    fn zero_peer_timeout_is_rejected() {
        assert!(TcpPeerListener::bind("127.0.0.1:0", Duration::ZERO).is_err());
        assert!(PeerConnection::connect("127.0.0.1:1".parse().unwrap(), Duration::ZERO,).is_err());
    }

    #[test]
    fn frame_round_trip_preserves_kind_and_payload() {
        let frame = NetworkFrame::new(
            MessageKind::Transaction,
            b"example transaction bytes".to_vec(),
        )
        .unwrap();

        let mut encoded = Vec::new();
        write_frame(&mut encoded, &frame).unwrap();

        let decoded = read_frame(&mut encoded.as_slice()).unwrap();
        assert_eq!(decoded, frame);
    }

    #[test]
    fn empty_payload_round_trip_works() {
        let frame = NetworkFrame::new(MessageKind::Ping, Vec::new()).unwrap();

        let mut encoded = Vec::new();
        write_frame(&mut encoded, &frame).unwrap();

        assert_eq!(read_frame(&mut encoded.as_slice()).unwrap(), frame);
    }

    #[test]
    fn oversized_outgoing_frame_is_rejected() {
        let payload = vec![0u8; MAX_FRAME_SIZE + 1];
        assert!(NetworkFrame::new(MessageKind::Block, payload).is_err());
    }

    #[test]
    fn oversized_incoming_frame_is_rejected_before_payload_read() {
        let mut encoded = Vec::new();
        encoded.extend_from_slice(MAGIC);
        encoded.extend_from_slice(&NETWORK_PROTOCOL_VERSION.to_le_bytes());
        encoded.push(MessageKind::Block as u8);
        encoded.extend_from_slice(&((MAX_FRAME_SIZE as u32) + 1).to_le_bytes());
        encoded.extend_from_slice(&[0u8; 32]);

        let error = read_frame(&mut encoded.as_slice()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn corrupted_payload_is_rejected() {
        let frame = NetworkFrame::new(MessageKind::Ping, b"ping".to_vec()).unwrap();

        let mut encoded = Vec::new();
        write_frame(&mut encoded, &frame).unwrap();

        let last = encoded.len() - 1;
        encoded[last] ^= 0x01;

        let error = read_frame(&mut encoded.as_slice()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn invalid_magic_is_rejected() {
        let encoded = vec![0u8; HEADER_SIZE];

        let error = read_frame(&mut encoded.as_slice()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn unsupported_version_is_rejected() {
        let mut encoded = Vec::new();
        encoded.extend_from_slice(MAGIC);
        encoded.extend_from_slice(&99u16.to_le_bytes());
        encoded.push(MessageKind::Ping as u8);
        encoded.extend_from_slice(&0u32.to_le_bytes());
        encoded.extend_from_slice(&Sha256::digest([]));

        let error = read_frame(&mut encoded.as_slice()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn unknown_message_kind_is_rejected() {
        let mut encoded = Vec::new();
        encoded.extend_from_slice(MAGIC);
        encoded.extend_from_slice(&NETWORK_PROTOCOL_VERSION.to_le_bytes());
        encoded.push(255);
        encoded.extend_from_slice(&0u32.to_le_bytes());
        encoded.extend_from_slice(&Sha256::digest([]));

        let error = read_frame(&mut encoded.as_slice()).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }
}
