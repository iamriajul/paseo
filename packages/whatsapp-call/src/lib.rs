//! Places WhatsApp voice calls for the Paseo daemon. The daemon writes JSON commands to stdin and
//! reads JSON events from stdout, one per line. See README.md.

pub mod app;
pub mod call;
pub mod engine;
pub mod logging;
pub mod output;
pub mod phone;
pub mod playout;
pub mod protocol;
pub mod whatsapp;
