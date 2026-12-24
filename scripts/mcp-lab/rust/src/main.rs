//! Lab only. The default executable remains offline. Only the isolated
//! transport build receives a test identity over a separate Unix socket.
#[cfg(feature = "transport")]
mod channel;
#[cfg(feature = "transport")]
mod identity;
#[cfg(feature = "transport")]
mod transport;
#[cfg(feature = "transport")]
use transport::Backend;
#[cfg(not(feature = "transport"))]
mod mock;
#[cfg(not(feature = "transport"))]
use mock::Backend;
mod rpc;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    std::panic::set_hook(Box::new(|_| {}));
    let Some(backend) = Backend::load() else {
        std::process::exit(1);
    };
    rpc::serve(backend).await;
}
