//! Logs to stderr. Runs of digits long enough to be a phone number are blanked out, whoever wrote
//! them, and the WhatsApp library is never logged below `info`, where its messages can describe
//! traffic.

use std::io::Write;

use log::{LevelFilter, Log, Metadata, Record};

const OWN_TARGET: &str = "paseo_whatsapp_call";
const SHORTEST_NUMBER: usize = 7;

struct Logger {
    library: LevelFilter,
}

/// `RUST_LOG` may be one plain level. It sets how much the library says.
pub fn init() {
    let library = std::env::var("RUST_LOG")
        .ok()
        .and_then(|level| level.parse().ok())
        .unwrap_or(LevelFilter::Warn)
        .min(LevelFilter::Info);
    if log::set_boxed_logger(Box::new(Logger { library })).is_ok() {
        log::set_max_level(LevelFilter::Info);
    }
}

impl Log for Logger {
    fn enabled(&self, metadata: &Metadata) -> bool {
        let limit = if metadata.target().starts_with(OWN_TARGET) {
            LevelFilter::Info
        } else {
            self.library
        };
        metadata.level() <= limit
    }

    fn log(&self, record: &Record) {
        if self.enabled(record.metadata()) {
            let text = hide_numbers(&record.args().to_string());
            let _ = writeln!(
                std::io::stderr(),
                "{} {}: {text}",
                record.level(),
                record.target()
            );
        }
    }

    fn flush(&self) {}
}

pub fn hide_numbers(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut digits = String::new();
    for c in text.chars().map(Some).chain([None]) {
        if let Some(digit) = c.filter(char::is_ascii_digit) {
            digits.push(digit);
            continue;
        }
        if digits.len() >= SHORTEST_NUMBER {
            out.push_str("[number]");
        } else {
            out.push_str(&digits);
        }
        digits.clear();
        out.extend(c);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::hide_numbers;

    #[test]
    fn hides_anything_that_could_be_a_phone_number() {
        assert_eq!(
            hide_numbers("retry 3 for +15550100123:12@s.whatsapp.net after 45000 ms"),
            "retry 3 for +[number]:12@s.whatsapp.net after 45000 ms"
        );
        assert_eq!(hide_numbers("15550100123"), "[number]");
        assert_eq!(hide_numbers("nothing here"), "nothing here");
    }
}
