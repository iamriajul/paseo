//! Keeps the library's connections on the public internet. WhatsApp's server names the addresses it
//! should use, and the library takes them as they come. Nothing here may reach this computer's own
//! services or its local network.

use std::io::{Error, ErrorKind};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;

use tokio::net::UdpSocket;
use whatsapp_rust::async_trait;
use whatsapp_rust::http::{HttpClient, HttpError, HttpRequest, HttpResponse};
use whatsapp_rust::voip::transport::{BoxedDatagram, DatagramDialer};
use whatsapp_rust::voip::{RelayResult, RelayTransportError};
use whatsapp_rust_ureq_http_client::UreqHttpClient;

/// Dials the relays that carry a call's sound.
pub struct PublicRelays;

#[async_trait]
impl DatagramDialer for PublicRelays {
    async fn dial(&self, relay: SocketAddr) -> RelayResult<BoxedDatagram> {
        if !is_public(relay.ip()) {
            log::warn!("refused a call relay that is not on the public internet");
            return Err(RelayTransportError::adapter(refused()));
        }
        let socket = connect(relay).await.map_err(RelayTransportError::adapter)?;
        Ok(Box::new(socket))
    }
}

async fn connect(relay: SocketAddr) -> std::io::Result<UdpSocket> {
    let any: IpAddr = if relay.is_ipv4() {
        Ipv4Addr::UNSPECIFIED.into()
    } else {
        Ipv6Addr::UNSPECIFIED.into()
    };
    let socket = UdpSocket::bind((any, 0)).await?;
    socket.connect(relay).await?;
    Ok(socket)
}

fn refused() -> Error {
    Error::new(ErrorKind::PermissionDenied, "address not allowed")
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_public_v4(ip),
        IpAddr::V6(ip) => {
            let [first, second, ..] = ip.segments();
            // 2000::/3 is all of today's global unicast. It leaves out loopback, link-local,
            // private, multicast and IPv4-mapped addresses. 2001::/23 and 2002::/16 are tunnels
            // that can carry a private IPv4 address; 2001:db8::/32 is for documentation.
            (first & 0xe000) == 0x2000
                && first != 0x2002
                && !(first == 0x2001 && (second < 0x0200 || second == 0x0db8))
        }
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, ..] = ip.octets();
    let shared = a == 100 && (64..128).contains(&b);
    let benchmark = a == 198 && (b == 18 || b == 19);
    let protocol = ip.octets()[..3] == [192, 0, 0];
    !(a == 0
        || a >= 240
        || shared
        || benchmark
        || protocol
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_multicast()
        || ip.is_documentation())
}

/// Plain web requests, which the library makes to learn the current WhatsApp Web version and to
/// fetch account settings. Only WhatsApp's own hosts, no redirects, and never through a proxy named
/// in the environment.
pub struct WhatsAppWeb(UreqHttpClient);

impl WhatsAppWeb {
    pub fn new() -> Self {
        let agent = ureq::Agent::config_builder()
            .proxy(None)
            .https_only(true)
            .max_redirects(0)
            .timeout_connect(Some(Duration::from_secs(10)))
            .tls_config(UreqHttpClient::tls_config_builder().build())
            .build()
            .new_agent();
        Self(UreqHttpClient::with_agent(agent))
    }
}

#[async_trait]
impl HttpClient for WhatsAppWeb {
    async fn execute(&self, request: HttpRequest) -> Result<HttpResponse, HttpError> {
        if !is_whatsapp(&request.url) {
            log::warn!("refused a web request to a host that is not WhatsApp's");
            return Err(refused().into());
        }
        self.0.execute(request).await
    }
}

fn is_whatsapp(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let host = host.strip_suffix(":443").unwrap_or(host);
    let plain = host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'));
    plain && (host == "web.whatsapp.com" || host.ends_with(".whatsapp.net"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_addresses_pass() {
        for ip in ["157.240.0.133", "57.144.245.57", "2a03:2880:f20d::1"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "0.0.0.0",
            "10.1.2.3",
            "100.64.0.1",
            "127.0.0.1",
            "169.254.169.254",
            "172.16.0.1",
            "192.0.0.1",
            "192.168.1.1",
            "198.18.0.1",
            "224.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "64:ff9b::7f00:1",
            "2001::1",
            "2001:db8::1",
            "2002:7f00:1::",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "ff02::1",
        ] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[tokio::test]
    async fn the_dialer_refuses_this_computer() {
        let dialed = PublicRelays.dial("127.0.0.1:3478".parse().unwrap()).await;
        assert!(dialed.is_err());
    }

    #[test]
    fn only_whatsapps_hosts_pass() {
        for url in [
            "https://web.whatsapp.com/sw.js",
            "https://mmg.whatsapp.net/v/t62?x=1",
            "https://media-ams4-1.cdn.whatsapp.net:443/a",
        ] {
            assert!(is_whatsapp(url), "{url}");
        }
        for url in [
            "http://web.whatsapp.com/sw.js",
            "https://127.0.0.1/a",
            "https://localhost/a",
            "https://whatsapp.net.example.com/a",
            "https://evilwhatsapp.net/a",
            "https://mmg.whatsapp.net@127.0.0.1/a",
            "https://127.0.0.1#.whatsapp.net",
            "https://mmg.whatsapp.net:8443/a",
        ] {
            assert!(!is_whatsapp(url), "{url}");
        }
    }

    #[tokio::test]
    async fn the_web_client_refuses_other_hosts() {
        let request = HttpRequest::get("https://127.0.0.1/");
        let error = WhatsAppWeb::new().execute(request).await.err().unwrap();
        assert!(error.to_string().contains("not allowed"), "{error}");
    }
}
