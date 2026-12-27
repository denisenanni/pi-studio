//! UDP OSC link to scsynth: sending messages/bundles and receiving replies.

use std::net::{SocketAddr, UdpSocket};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use rosc::{OscBundle, OscMessage, OscPacket, OscTime, OscType};
use serde::{Deserialize, Serialize};

/// Seconds between 1900-01-01 (NTP epoch) and 1970-01-01 (Unix epoch).
const NTP_UNIX_OFFSET: u64 = 2_208_988_800;

/// A message as exchanged with the frontend: address + plain JSON args.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JsonMsg {
    pub address: String,
    #[serde(default)]
    pub args: Vec<serde_json::Value>,
}

type Subscriber = Sender<OscMessage>;

pub struct OscLink {
    socket: UdpSocket,
    server: SocketAddr,
    subscribers: Arc<Mutex<Vec<Subscriber>>>,
}

impl OscLink {
    /// Bind a local socket and start the receive thread. Every incoming
    /// message is passed to `on_message` and to any active `wait_for` callers.
    pub fn connect<F>(port: u16, on_message: F) -> Result<Self, String>
    where
        F: Fn(&OscMessage) + Send + 'static,
    {
        let socket = UdpSocket::bind("127.0.0.1:0").map_err(|e| format!("bind failed: {e}"))?;
        let server: SocketAddr = ([127, 0, 0, 1], port).into();
        let subscribers: Arc<Mutex<Vec<Subscriber>>> = Arc::default();

        let rx_sock = socket.try_clone().map_err(|e| e.to_string())?;
        let subs = subscribers.clone();
        thread::spawn(move || {
            let mut buf = vec![0u8; 65_536]; // replies like /b_info can exceed the 1536-byte MTU default
            while let Ok((n, _)) = rx_sock.recv_from(&mut buf) {
                let Ok((_, packet)) = rosc::decoder::decode_udp(&buf[..n]) else { continue };
                let mut msgs = Vec::new();
                flatten(packet, &mut msgs);
                for m in msgs {
                    on_message(&m);
                    subs.lock().unwrap().retain(|s| s.send(m.clone()).is_ok());
                }
            }
        });

        Ok(Self { socket, server, subscribers })
    }

    pub fn send(&self, msg: OscMessage) -> Result<(), String> {
        self.send_packet(&OscPacket::Message(msg))
    }

    /// Send messages as one bundle. `at_unix_ms = None` means "immediately".
    pub fn send_bundle(&self, msgs: Vec<OscMessage>, at_unix_ms: Option<f64>) -> Result<(), String> {
        let timetag = at_unix_ms.map(unix_ms_to_osc_time).unwrap_or(OscTime { seconds: 0, fractional: 1 });
        let bundle = OscBundle { timetag, content: msgs.into_iter().map(OscPacket::Message).collect() };
        self.send_packet(&OscPacket::Bundle(bundle))
    }

    fn send_packet(&self, packet: &OscPacket) -> Result<(), String> {
        let bytes = rosc::encoder::encode(packet).map_err(|e| format!("encode failed: {e}"))?;
        self.socket.send_to(&bytes, self.server).map_err(|e| format!("send failed: {e}"))?;
        Ok(())
    }

    /// A send-only handle on a cloned socket, for threads that schedule on their own (sequencer).
    pub fn sender(&self) -> Result<OscSender, String> {
        Ok(OscSender { socket: self.socket.try_clone().map_err(|e| e.to_string())?, server: self.server })
    }

    /// Subscribe to incoming messages (dropped automatically when the receiver is dropped).
    pub fn subscribe(&self) -> Receiver<OscMessage> {
        let (tx, rx) = mpsc::channel();
        self.subscribers.lock().unwrap().push(tx);
        rx
    }

    /// Send `msg` repeatedly every `retry` until a reply matching `pred` arrives.
    pub fn request<P>(&self, msg: OscMessage, pred: P, retry: Duration, timeout: Duration) -> Result<OscMessage, String>
    where
        P: Fn(&OscMessage) -> bool,
    {
        let rx = self.subscribe();
        let deadline = Instant::now() + timeout;
        loop {
            self.send(msg.clone())?;
            let next_retry = Instant::now() + retry;
            while Instant::now() < next_retry.min(deadline) {
                let left = next_retry.min(deadline) - Instant::now();
                match rx.recv_timeout(left) {
                    Ok(m) if pred(&m) => return Ok(m),
                    Ok(m) if m.addr == "/fail" => return Err(format!("scsynth /fail: {:?}", m.args)),
                    _ => {}
                }
            }
            if Instant::now() >= deadline {
                return Err(format!("timeout waiting for reply to {}", msg.addr));
            }
        }
    }
}

fn flatten(packet: OscPacket, out: &mut Vec<OscMessage>) {
    match packet {
        OscPacket::Message(m) => out.push(m),
        OscPacket::Bundle(b) => b.content.into_iter().for_each(|p| flatten(p, out)),
    }
}

fn unix_ms_to_osc_time(ms: f64) -> OscTime {
    let secs = (ms / 1000.0).floor();
    let frac = (ms / 1000.0) - secs;
    OscTime {
        seconds: (secs as u64 + NTP_UNIX_OFFSET) as u32,
        fractional: (frac * u32::MAX as f64) as u32,
    }
}

// ── JSON <-> OSC conversion ──────────────────────────────────────────────────

pub fn json_to_osc(m: JsonMsg) -> Result<OscMessage, String> {
    let args = m
        .args
        .into_iter()
        .map(|v| match v {
            serde_json::Value::String(s) => Ok(OscType::String(s)),
            serde_json::Value::Bool(b) => Ok(OscType::Int(b as i32)),
            serde_json::Value::Number(n) => {
                if let Some(i) = n.as_i64().filter(|i| i32::try_from(*i).is_ok()) {
                    Ok(OscType::Int(i as i32))
                } else {
                    Ok(OscType::Float(n.as_f64().unwrap_or(0.0) as f32))
                }
            }
            other => Err(format!("unsupported OSC arg: {other}")),
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(OscMessage { addr: m.address, args })
}

pub fn osc_to_json(m: &OscMessage) -> JsonMsg {
    let args = m
        .args
        .iter()
        .map(|a| match a {
            OscType::Int(i) => serde_json::json!(i),
            OscType::Float(f) => serde_json::json!(f),
            OscType::Double(d) => serde_json::json!(d),
            OscType::Long(l) => serde_json::json!(l),
            OscType::String(s) => serde_json::json!(s),
            OscType::Bool(b) => serde_json::json!(b),
            other => serde_json::json!(format!("{other:?}")),
        })
        .collect();
    JsonMsg { address: m.addr.clone(), args }
}

pub fn msg(addr: &str, args: Vec<OscType>) -> OscMessage {
    OscMessage { addr: addr.to_string(), args }
}

/// Send-only OSC handle (cloned socket) — no locking shared with the main link.
pub struct OscSender {
    socket: UdpSocket,
    server: SocketAddr,
}

impl OscSender {
    /// Send one message now.
    pub fn send(&self, msg: OscMessage) -> Result<(), String> {
        let bytes = rosc::encoder::encode(&OscPacket::Message(msg)).map_err(|e| format!("encode failed: {e}"))?;
        self.socket.send_to(&bytes, self.server).map_err(|e| format!("send failed: {e}"))?;
        Ok(())
    }

    /// Send messages as one bundle, scheduled at `at_unix_ms` (None = immediately).
    pub fn send_bundle(&self, msgs: Vec<OscMessage>, at_unix_ms: Option<f64>) -> Result<(), String> {
        if msgs.is_empty() {
            return Ok(());
        }
        let timetag = at_unix_ms.map(unix_ms_to_osc_time).unwrap_or(OscTime { seconds: 0, fractional: 1 });
        let bundle = OscBundle { timetag, content: msgs.into_iter().map(OscPacket::Message).collect() };
        let bytes = rosc::encoder::encode(&OscPacket::Bundle(bundle)).map_err(|e| format!("encode failed: {e}"))?;
        self.socket.send_to(&bytes, self.server).map_err(|e| format!("send failed: {e}"))?;
        Ok(())
    }
}
